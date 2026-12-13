import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DbService } from '../db/db.service';
import * as schema from '../db/schema';
import { SEND_LIMITS, SendLimitsService } from './send-limits';

const url = process.env.FIAT_PG_TEST_DATABASE_URL;
const describePg = url ? describe : describe.skip;

describePg('SendLimitsService (Postgres)', () => {
  const name = `send_limits_${process.pid}`;
  let pool: Pool;
  let service: SendLimitsService;
  let n = 0;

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
    service = new SendLimitsService({
      client: drizzle(pool, { schema }),
    } as unknown as DbService);
  });

  afterAll(async () => {
    await pool.query(`DROP SCHEMA ${name} CASCADE`);
    await pool.end();
  });

  beforeEach(async () => {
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

  it('stops new recipients at the limit but not known ones', async () => {
    for (let i = 0; i < SEND_LIMITS.newRecipientsPerDay; i++) await send('ada');

    await expect(send('ada')).rejects.toMatchObject(
      code('NEW_RECIPIENT_LIMIT'),
    );
    await expect(send('ada', false)).resolves.toBeUndefined();
    await expect(send('obi')).resolves.toBeUndefined();
  });

  it('does not let concurrent submits pass the limit', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => send('ada')),
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(
      SEND_LIMITS.newRecipientsPerDay,
    );
  });

  it('refuses a second submit of an intent in flight', async () => {
    await send('ada', true, 'fresh', 'same');

    await expect(send('ada', true, 'fresh', 'same')).rejects.toMatchObject(
      code('SEND_IN_PROGRESS'),
    );
  });

  it('frees the allowance of a send that was never broadcast', async () => {
    for (let i = 0; i < SEND_LIMITS.newRecipientsPerDay; i++)
      await send('ada', true, 'fresh', `r${i}`);
    await service.release('r0');

    await expect(send('ada')).resolves.toBeUndefined();
  });

  it('gives a bank deposit address its own allowance', async () => {
    await pool.query(
      `INSERT INTO fiat_orders VALUES ('o', 'ada', '{"instructions":{"depositAddress":"bank"}}')`,
    );
    for (let i = 0; i < SEND_LIMITS.newRecipientsPerDay; i++) await send('ada');

    await expect(send('ada', true, 'bank')).resolves.toBeUndefined();
    await expect(send('obi', true, 'bank')).resolves.toBeUndefined();
  });

  it('caps every send, to anyone', async () => {
    for (let i = 0; i < SEND_LIMITS.sendsPerDay; i++) await send('ada', false);

    await expect(send('ada', false)).rejects.toMatchObject(
      code('DAILY_SEND_LIMIT'),
    );
  });

  it('refuses a blocked Account', async () => {
    await pool.query(
      `UPDATE users SET sends_blocked_at = now() WHERE id = 'ada'`,
    );

    await expect(send('ada', false)).rejects.toMatchObject(
      code('SENDS_BLOCKED'),
    );
  });
});
