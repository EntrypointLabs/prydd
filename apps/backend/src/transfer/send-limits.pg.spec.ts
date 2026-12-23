import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DbService } from '../db/db.service';
import * as schema from '../db/schema';
import type { PlusService } from '../plus/plus.service';
import { SEND_LIMITS, SendLimitsService } from './send-limits';

const url = process.env.FIAT_PG_TEST_DATABASE_URL;
const describePg = url ? describe : describe.skip;

describePg('SendLimitsService (Postgres)', () => {
  const name = `send_limits_${process.pid}`;
  let pool: Pool;
  let service: SendLimitsService;
  let n = 0;
  const members = new Set<string>();
  let client: unknown;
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
    client = drizzle(pool, { schema });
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
    await pool.query(`TRUNCATE users, sponsored_sends, fiat_orders CASCADE`);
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

  it('counts each account a schedule opens again, and the first only once', async () => {
    const open = (intentId: string, coveredBy?: string) =>
      service.reserveOpening('ada', {
        intentId,
        destination: 'fresh',
        coveredBy,
      });
    await send('ada', true, 'fresh', 'setup');
    await open('run-0', 'setup');
    for (let i = 1; i < SEND_LIMITS.newRecipientsPerDay; i++) {
      await open(`run-${i}`);
      await open(`run-${i}`);
    }
    await expect(open('run-late')).rejects.toMatchObject(
      code('NEW_RECIPIENT_LIMIT'),
    );
    await expect(open('run-0', 'setup')).resolves.toBeUndefined();
  });

  it('does not let a setup that opened nothing cover an opening', async () => {
    await send('ada', false, 'fresh', 'setup');
    await service.reserveOpening('ada', {
      intentId: 'run-0',
      destination: 'fresh',
      coveredBy: 'setup',
    });
    const { rows } = await pool.query(
      `SELECT intent_id FROM sponsored_sends WHERE opens_account`,
    );
    expect(rows).toEqual([{ intent_id: 'run-0' }]);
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
      send('ada', false, 'fresh', 'earlier'),
    ).resolves.toBeUndefined();
  });
});
