import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DbService } from '../db/db.service';
import * as schema from '../db/schema';
import { BeneficiariesService } from './beneficiaries.service';

const url = process.env.FIAT_PG_TEST_DATABASE_URL;
const describePg = url ? describe : describe.skip;

describePg('BeneficiariesService (Postgres)', () => {
  const name = `beneficiaries_${process.pid}`;
  let pool: Pool;
  let service: BeneficiariesService;

  beforeAll(async () => {
    pool = new Pool({
      connectionString: url,
      options: `-c search_path=${name}`,
    });
    await pool.query(`CREATE SCHEMA ${name}`);
    await pool.query(`CREATE TABLE users (id text PRIMARY KEY)`);
    await pool.query(`INSERT INTO users VALUES ('ada'), ('obi')`);
    const migration = readFileSync(
      join(__dirname, '../../drizzle/0080_bank_beneficiaries.sql'),
      'utf8',
    ).replaceAll('"public".', '');
    for (const statement of migration.split('--> statement-breakpoint'))
      await pool.query(statement);
    service = new BeneficiariesService({
      client: drizzle(pool, { schema }),
    } as unknown as DbService);
  });

  afterAll(async () => {
    await pool.query(`DROP SCHEMA ${name} CASCADE`);
    await pool.end();
  });

  const account = {
    bankCode: '999992',
    accountNumber: '0123456789',
    accountName: 'ADA OKAFOR',
  };

  it('saves once, renames on a second save, and removes only its owner’s', async () => {
    await service.save('ada', account);
    await service.save('obi', account);
    await service.save('ada', { ...account, accountName: 'ADA N OKAFOR' });

    expect(await service.list('ada')).toEqual({
      beneficiaries: [{ ...account, accountName: 'ADA N OKAFOR' }],
    });

    await service.remove('ada', account);

    expect(await service.list('ada')).toEqual({ beneficiaries: [] });
    expect(await service.list('obi')).toEqual({ beneficiaries: [account] });
  });
});
