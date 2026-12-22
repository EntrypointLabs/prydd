/** Opt-in real PostgreSQL checks; only this test's random schema is touched. */
import 'reflect-metadata';
import { type INestApplication, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthGuard } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { and, eq } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { Pool } from 'pg';
import request from 'supertest';
import {
  authenticatePasskeySession,
  consumerSessionProviders,
  fullSession,
} from '../auth/consumer-session.test-fixtures';
import { RATE_COUNTER } from '../counters/rate-counter.interface';
import { DbService } from '../db/db.service';
import { merchants, sessions, users } from '../db/schema';
import {
  EVENT_PUBLISHER,
  type PlatformEvent,
} from '../events/event-publisher.interface';
import { SESSION_STORE, type SessionStore } from './session-store.interface';
import { SessionController } from './session.controller';
import { SessionService } from './session.service';

const DATABASE_URL = process.env.CONSUMER_PG_TEST_DATABASE_URL;
const describePg = DATABASE_URL ? describe : describe.skip;

const DRIZZLE = join(__dirname, '..', '..', 'drizzle');
const DAY = 24 * 60 * 60 * 1000;

const CONFIG: Record<string, string | number> = {
  SESSION_ABSOLUTE_TTL_DAYS: 90,
  SESSION_SLIDING_WINDOW_DAYS: 30,
  SESSION_VELOCITY_MAX_PAYMENTS_PER_DAY: 5,
  SESSION_VELOCITY_MAX_AMOUNT_RAW_PER_DAY: '100000000',
  CAPACITY_TIERS:
    '{"tier0":{"perPaymentMaxRaw":"50000000","dailyCapRaw":"200000000","monthlyCapRaw":"1000000000"}}',
};

class MemorySessionStore implements SessionStore {
  readonly active = new Set<string>();
  touch(sessionId: string): Promise<void> {
    this.active.add(sessionId);
    return Promise.resolve();
  }
  isActive(sessionId: string): Promise<boolean> {
    return Promise.resolve(this.active.has(sessionId));
  }
  clear(sessionId: string): Promise<void> {
    this.active.delete(sessionId);
    return Promise.resolve();
  }
}

describePg('Connected Merchants, on PostgreSQL', () => {
  const namespace = `sessions_test_${randomBytes(6).toString('hex')}`;
  let admin: Pool;
  let db: DbService;
  let app: INestApplication;
  let service: SessionService;
  let store: MemorySessionStore;
  let events: PlatformEvent[];
  let nextRow = 0;

  beforeAll(async () => {
    admin = new Pool({ connectionString: DATABASE_URL });
    await admin.query(`CREATE SCHEMA "${namespace}"`);

    const scoped = new URL(DATABASE_URL!);
    scoped.searchParams.set('options', `-c search_path=${namespace}`);
    const migrate = new Pool({ connectionString: scoped.toString(), max: 1 });
    const journal = JSON.parse(
      readFileSync(join(DRIZZLE, 'meta', '_journal.json'), 'utf8'),
    ) as { entries: { tag: string }[] };
    for (const { tag } of journal.entries) {
      const migration = readFileSync(join(DRIZZLE, `${tag}.sql`), 'utf8');
      for (const statement of migration
        .replaceAll('"public".', `"${namespace}".`)
        .split('--> statement-breakpoint')) {
        if (statement.trim() !== '') await migrate.query(statement);
      }
    }
    await migrate.end();

    db = new DbService({
      getOrThrow: () => scoped.toString(),
      get: () => undefined,
    } as unknown as ConfigService);
    await db.onModuleInit();
  }, 60_000);

  afterAll(async () => {
    await db?.onModuleDestroy();
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS "${namespace}" CASCADE`);
      await admin.end();
    }
  });

  beforeEach(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest
      .spyOn(AuthGuard('jwt').prototype, 'canActivate')
      .mockImplementation(authenticatePasskeySession);

    store = new MemorySessionStore();
    events = [];
    const module = await Test.createTestingModule({
      controllers: [SessionController],
      providers: [
        SessionService,
        // Only the query surface: the app's lifecycle must not close the pool
        // the next test shares.
        { provide: DbService, useValue: { client: db.client } },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) => CONFIG[key],
            getOrThrow: (key: string) => {
              if (!(key in CONFIG)) throw new Error(`missing config ${key}`);
              return CONFIG[key];
            },
          },
        },
        { provide: SESSION_STORE, useValue: store },
        {
          provide: RATE_COUNTER,
          useValue: { peek: jest.fn(), increment: jest.fn(), clear: jest.fn() },
        },
        {
          provide: EVENT_PUBLISHER,
          useValue: {
            publish: (event: PlatformEvent) => {
              events.push(event);
              return Promise.resolve();
            },
          },
        },
        ...consumerSessionProviders(),
      ],
    }).compile();
    app = module.createNestApplication();
    await app.listen(0, '127.0.0.1');
    service = app.get(SessionService);
  });

  afterEach(async () => {
    await app?.close();
    jest.restoreAllMocks();
  });

  async function consumer(): Promise<string> {
    nextRow += 1;
    const [row] = await db.client
      .insert(users)
      .values({ email: `sessions-${nextRow}@example.com` })
      .returning({ id: users.id });
    return row.id;
  }

  async function merchant(displayName: string): Promise<string> {
    const [row] = await db.client
      .insert(merchants)
      .values({ name: displayName.toLowerCase(), displayName })
      .returning({ id: merchants.id });
    return row.id;
  }

  /** A Session written the way earlier checkouts left it, one per browser. */
  async function storedSession(
    consumerId: string,
    merchantId: string,
    over: Partial<typeof sessions.$inferInsert> = {},
  ): Promise<string> {
    nextRow += 1;
    const [row] = await db.client
      .insert(sessions)
      .values({
        tokenHash: `stored-${nextRow}-${randomBytes(4).toString('hex')}`,
        consumerId,
        merchantId,
        expiresAt: new Date(Date.now() + 60 * DAY),
        ...over,
      })
      .returning({ id: sessions.id });
    return row.id;
  }

  const server = () => app.getHttpServer() as Server;

  async function list(consumerId: string) {
    const res = await request(server())
      .get('/consumers/me/sessions')
      .set('Authorization', fullSession(consumerId))
      .expect(200);
    return (res.body as { sessions: { id: string; [k: string]: unknown }[] })
      .sessions;
  }

  async function liveRows(consumerId: string, merchantId: string) {
    const rows = await db.client
      .select({ id: sessions.id, revokedAt: sessions.revokedAt })
      .from(sessions)
      .where(
        and(
          eq(sessions.consumerId, consumerId),
          eq(sessions.merchantId, merchantId),
        ),
      );
    return rows.filter((r) => r.revokedAt === null).map((r) => r.id);
  }

  it('lists Prydd Shop once however many browsers connected to it', async () => {
    const founder = await consumer();
    const shop = await merchant('Prydd Shop');
    const cafe = await merchant('Corner Cafe');
    // Times are written explicitly: a local server's TimeZone shifts
    // defaultNow() against the UTC instants the app writes.
    const now = Date.now();
    const ago = (days: number) => new Date(now - days * DAY);

    await storedSession(founder, shop, {
      uaHint: 'Safari on Mac',
      createdAt: ago(20),
      lastUsedAt: ago(10),
      expiresAt: ago(-70),
    });
    await storedSession(founder, cafe, { createdAt: ago(15) });
    const chrome = await storedSession(founder, shop, {
      uaHint: 'Chrome on Windows',
      createdAt: ago(5),
      lastUsedAt: ago(1),
      expiresAt: ago(-85),
    });
    await storedSession(founder, shop, {
      createdAt: ago(3),
      lastUsedAt: ago(2),
      expiresAt: ago(-87),
    });

    const connected = await list(founder);

    expect(connected.map((m) => m.merchantDisplayName)).toEqual([
      'Prydd Shop',
      'Corner Cafe',
    ]);
    expect(connected[0]).toMatchObject({
      id: chrome,
      createdAt: ago(20).toISOString(),
      lastUsedAt: ago(1).toISOString(),
      expiresAt: ago(-87).toISOString(),
    });
    expect(await liveRows(founder, shop)).toHaveLength(3);
  });

  it('revokes every Session with the Merchant, and nothing outside it', async () => {
    const founder = await consumer();
    const friend = await consumer();
    const shop = await merchant('Prydd Shop');
    const cafe = await merchant('Corner Cafe');

    const laptop = await service.issue({
      consumerId: founder,
      merchantId: shop,
    });
    const phone = await service.issue({
      consumerId: founder,
      merchantId: shop,
    });
    const idle = await storedSession(founder, shop, {
      lastUsedAt: new Date(Date.now() - 45 * DAY),
    });
    const expired = await storedSession(founder, shop, {
      expiresAt: new Date(Date.now() - DAY),
    });
    const alreadyRevoked = await storedSession(founder, shop, {
      revokedAt: new Date(Date.now() - 2 * DAY),
    });
    const cafeSession = await service.issue({
      consumerId: founder,
      merchantId: cafe,
    });
    const friendsShop = await service.issue({
      consumerId: friend,
      merchantId: shop,
    });
    events.length = 0;

    const [row] = (await list(founder)).filter(
      (m) => m.merchantDisplayName === 'Prydd Shop',
    );
    await request(server())
      .delete(`/consumers/me/sessions/${row.id}`)
      .set('Authorization', fullSession(founder))
      .expect(200, { revoked: true });

    expect(await liveRows(founder, shop)).toEqual([]);
    const revoked = [laptop.sessionId, phone.sessionId, idle, expired];
    expect(events.map((e) => e.key).sort()).toEqual([...revoked].sort());
    expect(events.every((e) => e.topic === 'session.revoked')).toBe(true);
    expect(events.map((e) => e.payload.merchantId)).toEqual(
      revoked.map(() => shop),
    );
    for (const id of revoked) expect(store.active.has(id)).toBe(false);

    const [untouched] = await db.client
      .select({ revokedAt: sessions.revokedAt })
      .from(sessions)
      .where(eq(sessions.id, alreadyRevoked));
    expect(untouched.revokedAt!.getTime()).toBeLessThan(Date.now() - DAY);

    for (const token of [laptop.token, phone.token]) {
      await expect(service.validate(token, shop)).rejects.toMatchObject({
        code: 'SESSION_INVALID',
      });
      await expect(service.peek(token, shop)).resolves.toBe(false);
    }
    await expect(service.rotate(laptop.sessionId)).rejects.toMatchObject({
      code: 'SESSION_INVALID',
    });

    await expect(
      service.validate(cafeSession.token, cafe),
    ).resolves.toMatchObject({ id: cafeSession.sessionId });
    await expect(
      service.validate(friendsShop.token, shop),
    ).resolves.toMatchObject({ id: friendsShop.sessionId });
    expect((await list(founder)).map((m) => m.merchantDisplayName)).toEqual([
      'Corner Cafe',
    ]);
  });

  it('accepts a revoke sent from a list that is already out of date', async () => {
    const founder = await consumer();
    const shop = await merchant('Prydd Shop');
    const first = await service.issue({
      consumerId: founder,
      merchantId: shop,
    });
    await service.revoke(founder, first.sessionId);
    events.length = 0;

    await request(server())
      .delete(`/consumers/me/sessions/${first.sessionId}`)
      .set('Authorization', fullSession(founder))
      .expect(200, { revoked: true });

    expect(events).toEqual([]);
  });

  it("refuses another Consumer's Session and revokes nothing", async () => {
    const founder = await consumer();
    const stranger = await consumer();
    const shop = await merchant('Prydd Shop');
    const theirs = await service.issue({
      consumerId: founder,
      merchantId: shop,
    });

    const res = await request(server())
      .delete(`/consumers/me/sessions/${theirs.sessionId}`)
      .set('Authorization', fullSession(stranger))
      .expect(404);

    expect(res.body).toMatchObject({ code: 'SESSION_NOT_FOUND' });
    expect(await liveRows(founder, shop)).toEqual([theirs.sessionId]);
  });
});
