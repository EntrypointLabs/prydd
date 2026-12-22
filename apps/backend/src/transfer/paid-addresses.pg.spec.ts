import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from '../db/schema';
import { paidAddresses } from './paid-addresses';

const url = process.env.FIAT_PG_TEST_DATABASE_URL;
const describePg = url ? describe : describe.skip;

describePg('paidAddresses (Postgres)', () => {
  const name = `paid_addresses_${process.pid}`;
  let pool: Pool;

  beforeAll(async () => {
    pool = new Pool({
      connectionString: url,
      options: `-c search_path=${name}`,
    });
    await pool.query(`CREATE SCHEMA ${name}`);
    await pool.query(`CREATE TABLE transfers (
      smart_account_id text, intent_id text, direction text, kind text,
      status text, to_address text)`);
  });

  afterAll(async () => {
    await pool.query(`DROP SCHEMA ${name} CASCADE`);
    await pool.end();
  });

  it('counts only sends this Account made from Prydd', async () => {
    const row = (
      to: string,
      {
        account = 'mine',
        intent = to as string | null,
        direction = 'SEND',
        kind = 'transfer',
        status = 'CONFIRMED',
      } = {},
    ) =>
      pool.query('INSERT INTO transfers VALUES ($1, $2, $3, $4, $5, $6)', [
        account,
        intent,
        direction,
        kind,
        status,
        to,
      ]);
    await row('friend', { intent: 'first' });
    await row('friend', { intent: 'second' });
    await row('on-its-way', { status: 'PENDING' });
    await row('never-arrived', { status: 'FAILED' });
    await row('someone-elses', { account: 'theirs' });
    await row('sent-to-me', { direction: 'RECEIVE' });
    await row('merchant', { kind: 'payment' });
    await row('swap-venue', { intent: null });

    const paid = await paidAddresses(drizzle(pool, { schema }), 'mine');
    expect(paid.sort()).toEqual(['friend', 'on-its-way']);
  });
});
