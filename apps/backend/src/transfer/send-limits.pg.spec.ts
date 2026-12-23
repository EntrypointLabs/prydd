import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AccountService } from '../account/account.service';
import type { DbService } from '../db/db.service';
import * as schema from '../db/schema';
import type { PlusService } from '../plus/plus.service';
import type { NotificationsService } from '../notifications/notifications.service';
import { SEND_LIMITS, SendLimitsService } from './send-limits';
import { TimeLockService } from './time-lock';

const url = process.env.FIAT_PG_TEST_DATABASE_URL;
const describePg = url ? describe : describe.skip;

describePg('SendLimitsService (Postgres)', () => {
  const name = `send_limits_${process.pid}`;
  let pool: Pool;
  let service: SendLimitsService;
  let n = 0;
  const members = new Set<string>();
  let client: DbService['client'];
  let carried: unknown[];
  const membershipReaders: unknown[] = [];

  beforeAll(async () => {
    pool = new Pool({
      connectionString: url,
      options: `-c search_path=${name}`,
    });
    await pool.query(`CREATE SCHEMA ${name}`);
    await pool.query(`CREATE TABLE users (id text PRIMARY KEY)`);
    await pool.query(
      `CREATE TABLE fiat_orders (id text PRIMARY KEY, user_id text, payload jsonb)`,
    );
    const migration = readFileSync(
      join(__dirname, '../../drizzle/0081_sponsored_sends.sql'),
      'utf8',
    ).replaceAll('"public".', '');
    for (const statement of migration.split('--> statement-breakpoint'))
      await pool.query(statement);
    const nonces = readFileSync(
      join(__dirname, '../../drizzle/0087_scheduled_transfers.sql'),
      'utf8',
    )
      .split('--> statement-breakpoint')
      .find((statement) => statement.includes('"sponsored_sends"'))!;
    await pool.query(nonces);
    await pool.query(`CREATE TABLE scheduled_transfers (id text)`);
    await pool.query(`CREATE TABLE scheduled_transfer_runs (id text)`);
    await pool.query(
      `CREATE TABLE transfers (intent_id text, usd_value numeric(24, 6))`,
    );
    await pool.query(`INSERT INTO users (id) VALUES ('early')`);
    await pool.query(
      `INSERT INTO sponsored_sends (intent_id, user_id, opens_account, bank_deposit, created_at) VALUES
        ('recent', 'early', false, false, localtimestamp - interval '2 hours'),
        ('old', 'early', false, false, localtimestamp - interval '2 days')`,
    );
    await pool.query(
      `INSERT INTO transfers VALUES ('recent', 400), ('old', 900)`,
    );
    const locks = readFileSync(
      join(__dirname, '../../drizzle/0088_time_locks.sql'),
      'utf8',
    ).replaceAll('"public".', '');
    for (const statement of locks.split('--> statement-breakpoint'))
      await pool.query(statement);
    carried = (
      await pool.query<{ intent_id: string; usd_value: string | null }>(
        `SELECT intent_id, usd_value FROM sponsored_sends ORDER BY intent_id`,
      )
    ).rows;
    client = drizzle(pool, { schema }) as DbService['client'];
    service = new SendLimitsService(
      { client } as unknown as DbService,
      {
        isMember: (userId: string, reader: unknown) => {
          membershipReaders.push(reader);
          return Promise.resolve(members.has(userId));
        },
      } as unknown as PlusService,
    );
  });

  afterAll(async () => {
    await pool.query(`DROP SCHEMA ${name} CASCADE`);
    await pool.end();
  });

  beforeEach(async () => {
    members.clear();
    membershipReaders.length = 0;
    await pool.query(
      `TRUNCATE users, sponsored_sends, fiat_orders, send_time_locks CASCADE`,
    );
    await pool.query(`INSERT INTO users (id) VALUES ('ada'), ('obi')`);
  });

  const send = (
    userId: string,
    opensAccount = true,
    destination = 'fresh',
    intentId = `intent-${++n}`,
  ) => service.reserve(userId, { intentId, destination, opensAccount });
  const code = (value: string) => ({ code: value });
  /** Moves what was sent out of the per-minute window. */
  const aMomentLater = () =>
    pool.query(
      `UPDATE sponsored_sends SET created_at = created_at - interval '2 minutes'`,
    );

  it('stops new recipients at the limit but not known ones', async () => {
    for (let i = 0; i < SEND_LIMITS.newRecipientsPerDay; i++) await send('ada');
    await aMomentLater();

    await expect(send('ada')).rejects.toMatchObject(
      code('NEW_RECIPIENT_LIMIT'),
    );
    await expect(send('ada', false)).resolves.toBeUndefined();
    await expect(send('obi')).resolves.toBeUndefined();
  });

  it('bounds the accounts opened for fees without counting them as sends', async () => {
    const open = (userId: string, mint: string) =>
      service.reserveFeeAccount(userId, mint);
    for (let i = 0; i < SEND_LIMITS.feeAccountsPerDay; i++)
      await open('ada', `mint-${i}`);
    await expect(open('ada', 'one-more')).rejects.toMatchObject(
      code('NEW_RECIPIENT_LIMIT'),
    );
    await expect(open('obi', 'one-more')).resolves.toBeUndefined();

    await pool.query(
      `INSERT INTO sponsored_sends (intent_id, user_id, opens_account, bank_deposit)
       SELECT 'fee-account:other-' || i, 'ada', false, false
       FROM generate_series(1, $1::int) i`,
      [SEND_LIMITS.allFeeAccountsPerDay],
    );
    await expect(open('obi', 'another')).rejects.toMatchObject(
      code('NEW_RECIPIENT_LIMIT'),
    );
    await pool.query(
      `DELETE FROM sponsored_sends WHERE intent_id LIKE 'fee-account:other-%'`,
    );
    await expect(send('ada')).resolves.toBeUndefined();
  });

  it('lets a new recipient through once its fee is paid', async () => {
    for (let i = 0; i < SEND_LIMITS.newRecipientsPerDay; i++) await send('ada');
    await aMomentLater();
    await expect(service.newRecipientFeeDue('ada', 'fresh')).resolves.toBe(
      true,
    );
    await expect(service.newRecipientFeeDue('obi', 'fresh')).resolves.toBe(
      false,
    );

    await expect(
      service.reserve('ada', {
        intentId: 'paid',
        destination: 'fresh',
        opensAccount: true,
        feePaid: true,
      }),
    ).resolves.toBeUndefined();
  });

  it('lets a Plus member reach more new recipients free before the fee', async () => {
    members.add('ada');
    for (let i = 0; i < SEND_LIMITS.plusNewRecipientsPerDay; i++) {
      await expect(service.newRecipientFeeDue('ada', 'fresh')).resolves.toBe(
        false,
      );
      await send('ada');
      await aMomentLater();
    }

    await expect(service.newRecipientFeeDue('ada', 'fresh')).resolves.toBe(
      true,
    );
    await expect(send('ada')).rejects.toMatchObject(
      code('NEW_RECIPIENT_LIMIT'),
    );
  });

  it('asks about Plus on the connection that holds the send lock', async () => {
    members.add('ada');
    for (let i = 0; i <= SEND_LIMITS.newRecipientsPerDay; i++) {
      await send('ada');
      await aMomentLater();
    }

    expect(membershipReaders.length).toBeGreaterThan(0);
    expect(membershipReaders).not.toContain(client);
    expect(membershipReaders).not.toContain(undefined);
  });

  it('never charges a bank deposit', async () => {
    await pool.query(
      `INSERT INTO fiat_orders VALUES ('o', 'ada', '{"instructions":{"depositAddress":"bank"}}')`,
    );
    for (let i = 0; i < SEND_LIMITS.newRecipientsPerDay; i++) await send('ada');

    await expect(service.newRecipientFeeDue('ada', 'bank')).resolves.toBe(
      false,
    );
  });

  it('does not let concurrent submits pass the limit', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => send('ada')),
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(
      SEND_LIMITS.newRecipientsPerDay,
    );
  });

  it('counts a retried intent once', async () => {
    for (let i = 0; i < 10; i++) await send('ada', true, 'fresh', 'same');
    await aMomentLater();

    for (let i = 1; i < SEND_LIMITS.newRecipientsPerDay; i++) await send('ada');
    await expect(send('ada')).rejects.toMatchObject(
      code('NEW_RECIPIENT_LIMIT'),
    );
  });

  it('frees the allowance of a send that was never broadcast', async () => {
    for (let i = 0; i < SEND_LIMITS.newRecipientsPerDay; i++)
      await send('ada', true, 'fresh', `r${i}`);
    await service.release('r0');

    await expect(send('ada')).resolves.toBeUndefined();
  });

  const open = (setupIntentId: string) =>
    service.reserveOpening('ada', {
      intentId: `opening-${++n}`,
      destination: 'fresh',
      setupIntentId,
    });

  it('counts every account a schedule opens, the setup standing for one', async () => {
    await send('ada', true, 'fresh', 'setup');
    for (let i = 0; i < SEND_LIMITS.newRecipientsPerDay; i++)
      await open('setup');
    await expect(open('setup')).rejects.toMatchObject(
      code('NEW_RECIPIENT_LIMIT'),
    );
    await aMomentLater();
    await expect(send('ada')).rejects.toMatchObject(
      code('NEW_RECIPIENT_LIMIT'),
    );
  });

  it('gives no opening to a setup that did not count one', async () => {
    for (let i = 0; i < SEND_LIMITS.newRecipientsPerDay; i++) await send('ada');
    await aMomentLater();
    await send('ada', false, 'fresh', 'setup');
    await expect(open('setup')).rejects.toMatchObject(
      code('NEW_RECIPIENT_LIMIT'),
    );
  });

  it('stops one person opening more nonces than a day allows', async () => {
    const schedule = (nonces: number, userId = 'ada') =>
      service.reserve(userId, {
        intentId: `intent-${++n}`,
        destination: 'known',
        opensAccount: false,
        nonces,
      });
    await schedule(SEND_LIMITS.noncesPerDay - 1);
    await expect(schedule(2)).rejects.toMatchObject(code('SCHEDULE_LIMIT'));
    await schedule(1);
    await expect(schedule(1)).rejects.toMatchObject(code('SCHEDULE_LIMIT'));
    await schedule(30, 'obi');
    await aMomentLater();
    await send('ada', false);
  });

  it('stops everyone together at the daily nonce total', async () => {
    await pool.query(
      `INSERT INTO sponsored_sends (intent_id, user_id, opens_account, bank_deposit, nonces)
       VALUES ('others', 'obi', false, false, $1)`,
      [SEND_LIMITS.allNoncesPerDay - 1],
    );
    const schedule = () =>
      service.reserve('ada', {
        intentId: `intent-${++n}`,
        destination: 'known',
        opensAccount: false,
        nonces: 1,
      });
    await schedule();
    await expect(schedule()).rejects.toMatchObject(code('SCHEDULE_LIMIT'));
  });

  it('gives a bank deposit address its own allowance', async () => {
    await pool.query(
      `INSERT INTO fiat_orders VALUES ('o', 'ada', '{"instructions":{"depositAddress":"bank"}}')`,
    );
    for (let i = 0; i < SEND_LIMITS.newRecipientsPerDay; i++) await send('ada');
    await aMomentLater();

    await expect(send('ada', true, 'bank')).resolves.toBeUndefined();
    await expect(send('obi', true, 'bank')).resolves.toBeUndefined();
  });

  const sentAgo = (minutes: number, times: number) =>
    pool.query(
      `INSERT INTO sponsored_sends
       SELECT 'old-' || n, 'ada', false, false,
              localtimestamp - make_interval(mins => $1::int)
       FROM generate_series(1, $2) n`,
      [minutes, times],
    );

  it.each([
    [0, SEND_LIMITS.sendsPerMinute, 'SEND_RATE_LIMIT'],
    [30, SEND_LIMITS.sendsPerHour, 'SEND_RATE_LIMIT'],
    [120, SEND_LIMITS.sendsPerDay, 'DAILY_SEND_LIMIT'],
  ])('caps sends made %i minutes ago', async (minutes, times, refusal) => {
    await sentAgo(minutes, times);

    await expect(send('ada', false)).rejects.toMatchObject(code(refusal));
    await expect(send('obi', false)).resolves.toBeUndefined();
  });

  it('refuses a blocked Account anything new, but lets a retry recover', async () => {
    await send('ada', false, 'fresh', 'earlier');
    await pool.query(
      `UPDATE users SET sends_blocked_at = now() WHERE id = 'ada'`,
    );

    await expect(send('ada', false)).rejects.toMatchObject(
      code('SENDS_BLOCKED'),
    );
    await expect(
      service.reserveFeeAccount('ada', 'mint'),
    ).rejects.toMatchObject(code('SENDS_BLOCKED'));
    await expect(
      send('ada', false, 'fresh', 'earlier'),
    ).resolves.toBeUndefined();
  });

  describe('a time lock', () => {
    const HOUR = 3_600_000;
    const alerts: string[] = [];
    let locks: TimeLockService;

    let hasAccount = true;

    beforeEach(() => {
      alerts.length = 0;
      hasAccount = true;
      locks = new TimeLockService(
        { client } as unknown as DbService,
        {
          notifySecurityAlert: (_: string, alert: { title: string }) => {
            alerts.push(alert.title);
            return Promise.resolve();
          },
        } as unknown as NotificationsService,
        {
          findByUserId: () => Promise.resolve(hasAccount ? {} : null),
        } as unknown as AccountService,
      );
    });

    const pay = (
      usdValue: string | null,
      waitMs?: number,
      destination = 'friend',
    ) =>
      service.reserve('ada', {
        intentId: `intent-${++n}`,
        destination,
        opensAccount: false,
        leaving: { usdValue, waitMs },
      });
    const lockAt = (fromUsd: number, delaySeconds = 21_600) =>
      locks.set('ada', { fromUsd, delaySeconds });

    it('counts what was sent in the day before locks existed', () => {
      expect(carried).toEqual([
        { intent_id: 'old', usd_value: null },
        { intent_id: 'recent', usd_value: '400.000000' },
      ]);
    });

    it('needs an Account, because nothing else can hold a send', async () => {
      hasAccount = false;
      await expect(lockAt(500)).rejects.toMatchObject({
        response: { code: 'ACCOUNT_REQUIRED' },
      });
      await expect(service.timeLockAllowance('ada')).resolves.toBeNull();
    });

    it('leaves sends alone until one is set', async () => {
      await expect(pay('50000')).resolves.toBeUndefined();
      await expect(service.timeLockAllowance('ada')).resolves.toBeNull();
    });

    it('makes a send of its amount wait, and only for its owner', async () => {
      await lockAt(500);

      await expect(pay('500')).rejects.toMatchObject(code('TIME_LOCKED'));
      await expect(pay('499.99')).resolves.toBeUndefined();
      await expect(
        service.reserve('obi', {
          intentId: 'obi',
          destination: 'friend',
          opensAccount: false,
          leaving: { usdValue: '9000' },
        }),
      ).resolves.toBeUndefined();
    });

    it('adds up small sends, so a large one cannot be split past it', async () => {
      await lockAt(500);
      await pay('300');

      await expect(service.timeLockAllowance('ada')).resolves.toEqual({
        delaySeconds: 21_600,
        leftUsd: 200,
      });
      await expect(pay('200')).rejects.toMatchObject(code('TIME_LOCKED'));
      await pool.query(
        `UPDATE sponsored_sends SET created_at = created_at - interval '25 hours'`,
      );
      await expect(pay('200')).resolves.toBeUndefined();
    });

    it('holds a scheduled payment approved too close to its date, counting one that need not wait once', async () => {
      const HELD = 21_600;
      const approve = (fresh: number | null, committed = 0) =>
        client.transaction((tx) =>
          service.waitFromApproval(tx, 'ada', 'scheduled:s1', (ms) => {
            expect(ms).toBe(6 * HOUR);
            return fresh === null ? null : { fresh, committed };
          }),
        );
      const left = async () =>
        (await service.timeLockAllowance('ada'))?.leftUsd;
      await service.reserve('ada', {
        intentId: 'scheduled:s1',
        destination: 'landlord',
        opensAccount: false,
        leaving: { usdValue: '300', waitMs: 0 },
      });
      await expect(
        client.transaction((tx) =>
          service.waitFromApproval(tx, 'ada', 'scheduled:s1', () => ({
            fresh: 9_000,
            committed: 0,
          })),
        ),
      ).resolves.toBeNull();

      await lockAt(500);
      await expect(approve(0)).resolves.toBeNull();
      expect(await left()).toBe(200);
      await expect(approve(300)).resolves.toBeNull();
      expect(await left()).toBe(200);
      await expect(approve(null)).resolves.toBe(HELD);
      expect(await left()).toBe(200);
      await expect(approve(500)).resolves.toBe(HELD);
      expect(await left()).toBe(500);
      // One already sent stays counted when the next has to wait.
      await expect(approve(300, 300)).resolves.toBe(HELD);
      expect(await left()).toBe(200);
      await expect(pay('300')).rejects.toMatchObject(code('TIME_LOCKED'));

      await pool.query(
        `UPDATE sponsored_sends SET created_at = created_at - interval '25 hours'`,
      );
      await expect(approve(300)).resolves.toBeNull();
      expect(await left()).toBe(200);
    });

    it('lets through what already waits long enough, without counting it', async () => {
      await lockAt(500);

      await expect(pay('900', 5 * HOUR)).rejects.toMatchObject(
        code('TIME_LOCKED'),
      );
      await expect(pay('900', 6 * HOUR)).resolves.toBeUndefined();
      await expect(service.timeLockAllowance('ada')).resolves.toMatchObject({
        leftUsd: 500,
      });
    });

    it('makes a send nobody can price wait', async () => {
      await lockAt(500);
      await expect(pay(null)).rejects.toMatchObject(code('TIME_LOCKED'));
    });

    it('blocks a large bank send, which cannot wait', async () => {
      await lockAt(500);
      await pool.query(
        `INSERT INTO fiat_orders VALUES ('o', 'ada', '{"instructions":{"depositAddress":"bank"}}')`,
      );

      await expect(pay('600', undefined, 'bank')).rejects.toMatchObject({
        code: 'TIME_LOCKED',
        message: expect.stringContaining('bank sends') as string,
      });
      await expect(pay('20', undefined, 'bank')).resolves.toBeUndefined();
    });

    it('tightens at once and loosens a day later, with a warning', async () => {
      await lockAt(500);
      await expect(lockAt(100, 86_400)).resolves.toEqual({
        lock: { fromUsd: 100, delaySeconds: 86_400 },
        pending: null,
      });
      expect(alerts).toEqual([]);

      const off = await locks.set('ada', null);
      expect(off.lock).toEqual({ fromUsd: 100, delaySeconds: 86_400 });
      expect(off.pending?.lock).toBeNull();
      expect(alerts).toEqual(['Your time lock turns off in 24 hours']);
      await expect(pay('100')).rejects.toMatchObject(code('TIME_LOCKED'));

      await expect(locks.set('ada', null)).resolves.toEqual(off);
      expect(alerts).toHaveLength(1);

      await pool.query(
        `UPDATE send_time_locks SET pending_at = now() - interval '1 second'`,
      );
      await expect(locks.get('ada')).resolves.toEqual({
        lock: null,
        pending: null,
      });
      await expect(pay('100')).resolves.toBeUndefined();
    });

    it('treats a trade of one protection for another as loosening', async () => {
      await lockAt(500, 86_400);
      const state = await lockAt(100, 3_600);
      expect(state.lock).toEqual({ fromUsd: 500, delaySeconds: 86_400 });
      expect(state.pending?.lock).toEqual({
        fromUsd: 100,
        delaySeconds: 3_600,
      });
    });

    it('keeps the lock when its owner changes their mind', async () => {
      await lockAt(500);
      await locks.set('ada', null);
      await expect(locks.keep('ada')).resolves.toEqual({
        lock: { fromUsd: 500, delaySeconds: 21_600 },
        pending: null,
      });
    });
  });
});
