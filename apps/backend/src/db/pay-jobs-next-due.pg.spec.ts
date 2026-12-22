/** Opt-in real PostgreSQL checks; only this test's random schema is touched. */
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';
import type { EventPublisher } from '../events/event-publisher.interface';
import type { NotificationsService } from '../notifications/notifications.service';
import { PaymentIntentService } from '../payment/payment-intent.service';
import { OfframpReconcilerService } from '../settlement/providers/blockradar/offramp-reconciler.service';
import { SettlementConfirmationService } from '../settlement/settlement-confirmation.service';
import type { SettlementProvisioningService } from '../settlement/settlement-provisioning.service';
import { SettlementRouter } from '../settlement/settlement-router';
import type { SolanaRpc } from '../solana/solana-rpc.interface';
import type { WebhookDeliveryService } from '../webhook/webhook-delivery.service';
import { WebhookRetryService } from '../webhook/webhook-retry.service';
import { DbService } from './db.service';
import { IdleJobGate } from './idle-job-gate';
import {
  merchants,
  paymentAttempts,
  paymentIntents,
  settlementOfframps,
  webhookDeliveries,
  webhookEndpoints,
} from './schema';

const DATABASE_URL = process.env.CONSUMER_PG_TEST_DATABASE_URL;
const describePg = DATABASE_URL ? describe : describe.skip;

const DRIZZLE = join(__dirname, '..', '..', 'drizzle');
const MINUTE = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms);
const fromNow = (ms: number) => new Date(Date.now() + ms);

/** Within two seconds: the database clock and this process's can drift apart. */
function expectNear(actual: Date | null, expected: Date) {
  expect(actual).not.toBeNull();
  expect(Math.abs(actual!.getTime() - expected.getTime())).toBeLessThan(2000);
}

describePg('When each Pay job next has work, on PostgreSQL', () => {
  const namespace = `pay_jobs_next_due_${randomBytes(6).toString('hex')}`;
  let admin: Pool;
  let db: DbService;
  let gate: IdleJobGate;
  const config = {
    get: () => undefined,
    getOrThrow: (key: string) => (key === 'SOLANA_CLUSTER' ? 'devnet' : 1000),
  } as unknown as ConfigService;
  const publisher = {
    publish: () => Promise.resolve(),
  } as unknown as EventPublisher;
  let nextIntent = 0;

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
    gate = new IdleJobGate(db);

    await db.client
      .insert(merchants)
      .values({ id: 'm_1', name: 'Shop', displayName: 'Shop' });
    await db.client.insert(webhookEndpoints).values({
      id: 'we_1',
      merchantId: 'm_1',
      url: 'https://shop.example/hooks',
      secretPrimary: 'whsec_test',
    });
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
    await db.client.execute(
      sql`TRUNCATE payment_attempts, settlement_offramps, webhook_deliveries, payment_intents CASCADE`,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  async function intent(
    over: Partial<typeof paymentIntents.$inferInsert> = {},
  ): Promise<string> {
    nextIntent += 1;
    const id = `pi_${nextIntent}`;
    await db.client.insert(paymentIntents).values({
      id,
      merchantId: 'm_1',
      usdcSettlementRaw: '1000000',
      displayCurrency: 'USD',
      displayAmountMinor: '100',
      executionCluster: 'devnet',
      expiresAt: fromNow(30 * MINUTE),
      ...over,
    });
    return id;
  }

  describe('intent expiry', () => {
    const service = () => new PaymentIntentService(db, config, publisher, gate);

    it('expires what is past due and is next due at the earliest open expiry', async () => {
      await intent({ expiresAt: ago(MINUTE) });
      const soonest = fromNow(20 * MINUTE);
      await intent({ expiresAt: soonest });
      await intent({ expiresAt: fromNow(40 * MINUTE) });
      await intent({ status: 'expired', expiresAt: fromNow(5 * MINUTE) });

      const pass = await service().expireStale();

      expect(pass.acted).toBe(true);
      expectNear(pass.nextDueAt, soonest);
    });

    it('has nothing due once no intent is open', async () => {
      await intent({ status: 'succeeded' });
      await expect(service().expireStale()).resolves.toEqual({
        acted: false,
        nextDueAt: null,
      });
    });
  });

  describe('merchant webhook retries', () => {
    const service = () =>
      new WebhookRetryService(
        db,
        { attempt: jest.fn() } as unknown as WebhookDeliveryService,
        config,
        gate,
      );

    async function delivery(
      id: string,
      over: Partial<typeof webhookDeliveries.$inferInsert>,
    ) {
      await db.client.insert(webhookDeliveries).values({
        id,
        endpointId: 'we_1',
        eventId: `evt_${id}`,
        eventType: 'payment.succeeded',
        payload: '{}',
        correlationId: 'pi_1',
        ...over,
      });
    }

    it('is next due at the earlier of a retry and a pending row going stale', async () => {
      await delivery('wd_retry', {
        status: 'failed',
        nextRetryAt: fromNow(5 * MINUTE),
      });
      await delivery('wd_pending', {
        status: 'pending',
        createdAt: ago(8 * MINUTE),
      });
      await delivery('wd_done', { status: 'exhausted', nextRetryAt: null });

      const pass = await service().tick();

      expect(pass.acted).toBe(false);
      expectNear(pass.nextDueAt, fromNow(2 * MINUTE));
    });

    it('has nothing due once every delivery has finished', async () => {
      await delivery('wd_ok', { status: 'succeeded' });
      await delivery('wd_gave_up', { status: 'exhausted' });
      await expect(service().tick()).resolves.toEqual({
        acted: false,
        nextDueAt: null,
      });
    });
  });

  describe('settlement sweep', () => {
    const service = () => {
      const sweep = new SettlementConfirmationService(
        db,
        config,
        {
          getSignatureStatuses: jest.fn().mockResolvedValue([null]),
        } as unknown as SolanaRpc,
        new PaymentIntentService(db, config, publisher, gate),
        {} as SettlementProvisioningService,
        new SettlementRouter([]),
        publisher,
        {} as NotificationsService,
        gate,
      );
      sweep.onModuleInit();
      return sweep;
    };

    async function attempt(
      status: 'authorized' | 'settling' | 'failed',
      updatedAt: Date,
      txSignature: string | null = null,
    ) {
      const intentId = await intent({
        status: status === 'failed' ? 'failed' : 'authorized',
      });
      await db.client.insert(paymentAttempts).values({
        id: `pa_${intentId}`,
        intentId,
        status,
        txSignature,
        updatedAt,
      });
    }

    it('is next due when a young authorized attempt can be reaped', async () => {
      await attempt('authorized', ago(30_000));
      await attempt('failed', ago(10 * MINUTE));

      const pass = await service().reconcileSettling();

      expect(pass.acted).toBe(false);
      expectNear(pass.nextDueAt, fromNow(90_000));
    });

    it('is due again at once while an attempt is settling', async () => {
      await attempt('authorized', ago(30_000));
      await attempt('settling', new Date(), 'sig-settling');

      const pass = await service().reconcileSettling();

      expectNear(pass.nextDueAt, new Date());
    });

    it('has nothing due once no attempt is outstanding', async () => {
      await attempt('failed', ago(10 * MINUTE));
      await expect(service().reconcileSettling()).resolves.toEqual({
        acted: false,
        nextDueAt: null,
      });
    });
  });

  describe('naira off-ramp timeouts', () => {
    const service = () =>
      new OfframpReconcilerService(
        db,
        { get: () => 120 } as unknown as ConfigService,
        publisher,
        gate,
      );

    it('is next due when the oldest open off-ramp passes the stuck window', async () => {
      await db.client.insert(settlementOfframps).values([
        {
          id: 'of_old',
          merchantId: 'm_1',
          provider: 'blockradar',
          direction: 'settlement',
          usdcAmountRaw: '1000000',
          status: 'converting',
          updatedAt: ago(100 * MINUTE),
        },
        {
          id: 'of_new',
          merchantId: 'm_1',
          provider: 'blockradar',
          direction: 'settlement',
          usdcAmountRaw: '1000000',
          status: 'pending',
          updatedAt: ago(10 * MINUTE),
        },
        {
          id: 'of_done',
          merchantId: 'm_1',
          provider: 'blockradar',
          direction: 'settlement',
          usdcAmountRaw: '1000000',
          status: 'paid',
          updatedAt: ago(500 * MINUTE),
        },
      ]);

      const pass = await service().tick();

      expect(pass.acted).toBe(false);
      expectNear(pass.nextDueAt, fromNow(20 * MINUTE));
    });
  });
});
