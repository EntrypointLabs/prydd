import type { ConfigService } from '@nestjs/config';
import { drizzle } from 'drizzle-orm/node-postgres';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';
import type { DbService } from '../../db/db.service';
import * as schema from '../../db/schema';
import {
  PajRequestError,
  type PajClient,
  type PajVirtualAccount,
  type PajVirtualAccountTransaction,
} from '../../settlement/providers/paj/paj.client';
import type { FiatVerificationService } from '../verification/verification.service';
import { NamedAccountsService } from './named-accounts.service';

const url = process.env.FIAT_PG_TEST_DATABASE_URL;
const describePg = url ? describe : describe.skip;

const ACCOUNT: PajVirtualAccount = {
  externalUserId: 'ext_ada',
  accountNumber: '9876543210',
  accountName: 'JIT/ADA OBI',
  bankName: 'Nombank MFB',
  currency: 'NGN',
  status: 'ENABLED',
  balance: 4950.5,
  availableBalance: 4950.5,
  withdrawalFee: 25,
  createdAt: '2026-12-15T09:12:44.000Z',
};

function credit(
  id: string,
  time: string,
  status: PajVirtualAccountTransaction['status'] = 'SUCCESSFUL',
): PajVirtualAccountTransaction {
  return {
    id,
    type: 'CREDIT',
    status,
    amount: 5000,
    fee: 50,
    currency: 'NGN',
    counterparty: { accountName: 'JOHN DOE', bankName: 'GTBank' },
    time,
  };
}

describePg('NamedAccountsService (Postgres)', () => {
  const name = `named_accounts_${process.pid}`;
  let pool: Pool;
  let enabled: boolean;
  let verified: Record<string, string>;
  let transactions: PajVirtualAccountTransaction[];
  const paj = {
    openVirtualAccount: jest.fn(),
    getVirtualAccount: jest.fn(),
    listVirtualAccountTransactions: jest.fn(),
  };
  let service: NamedAccountsService;
  let db: ReturnType<typeof drizzle<typeof schema>>;

  beforeAll(async () => {
    pool = new Pool({
      connectionString: url,
      options: `-c search_path=${name}`,
    });
    await pool.query(`CREATE SCHEMA ${name}`);
    await pool.query(`CREATE TABLE users (id text PRIMARY KEY)`);
    await pool.query(`INSERT INTO users VALUES ('ada'), ('obi')`);
    const migration = readFileSync(
      join(__dirname, '../../../drizzle/0085_named_accounts.sql'),
      'utf8',
    ).replaceAll('"public".', '');
    for (const statement of migration.split('--> statement-breakpoint'))
      await pool.query(statement);
    db = drizzle(pool, { schema });
    service = new NamedAccountsService(
      { client: db } as unknown as DbService,
      {
        get: (key: string) =>
          key === 'FIAT_NAMED_ACCOUNTS_ENABLED' ? enabled : undefined,
      } as unknown as ConfigService,
      paj as unknown as PajClient,
      {
        verifiedExternalUserId: (userId: string) =>
          Promise.resolve(verified[userId] ?? null),
      } as unknown as FiatVerificationService,
    );
  });

  afterAll(async () => {
    await pool.query(`DROP SCHEMA ${name} CASCADE`);
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query(
      'TRUNCATE fiat_named_account_entries, fiat_named_accounts CASCADE',
    );
    enabled = true;
    verified = { ada: 'ext_ada' };
    transactions = [];
    paj.openVirtualAccount.mockReset().mockResolvedValue(ACCOUNT);
    paj.getVirtualAccount.mockReset().mockResolvedValue(ACCOUNT);
    paj.listVirtualAccountTransactions
      .mockReset()
      .mockImplementation((_ext: string, page: number, size: number) =>
        Promise.resolve({
          data: transactions.slice((page - 1) * size, page * size),
          total: transactions.length,
          page,
          size,
        }),
      );
  });

  const entries = async () =>
    (
      await pool.query<{
        provider_transaction_id: string;
        status: string;
        amount_minor: string;
        fee_minor: string;
      }>(
        'SELECT provider_transaction_id, status, amount_minor, fee_minor FROM fiat_named_account_entries ORDER BY occurred_at DESC',
      )
    ).rows;

  async function accountRow() {
    const [row] = await db.select().from(schema.fiatNamedAccounts);
    return row;
  }

  it('opens nothing while named accounts are off', async () => {
    enabled = false;

    await expect(service.view('ada')).resolves.toEqual({
      available: false,
      verified: false,
      account: null,
    });
    await expect(service.open('ada')).rejects.toMatchObject({ status: 503 });
    expect(paj.openVirtualAccount).not.toHaveBeenCalled();
  });

  it('asks an unverified Consumer to verify first', async () => {
    await expect(service.open('obi')).rejects.toMatchObject({
      status: 403,
      response: { code: 'VERIFICATION_REQUIRED' },
    });
    await expect(service.view('obi')).resolves.toEqual({
      available: true,
      verified: false,
      account: null,
    });
  });

  it('opens once and keeps PAJ’s figures in kobo', async () => {
    const first = await service.open('ada');
    const second = await service.open('ada');

    expect(first.account).toMatchObject({
      status: 'enabled',
      accountNumber: '9876543210',
      accountName: 'JIT/ADA OBI',
      bankName: 'Nombank MFB',
      balanceMinor: '495050',
      availableMinor: '495050',
      withdrawalFeeMinor: '2500',
    });
    expect(second.account?.accountNumber).toBe('9876543210');
    expect(paj.openVirtualAccount).toHaveBeenCalledTimes(1);
    expect(paj.openVirtualAccount).toHaveBeenCalledWith('ext_ada');
  });

  it('leaves an account PAJ is still opening and finishes it on the next look', async () => {
    paj.openVirtualAccount.mockRejectedValueOnce(
      new PajRequestError(409, 'still opening'),
    );

    const opening = await service.open('ada');
    expect(opening.account).toMatchObject({
      status: 'opening',
      accountNumber: null,
    });

    const opened = await service.view('ada');
    expect(opened.account).toMatchObject({
      status: 'enabled',
      accountNumber: '9876543210',
    });
  });

  it('reports a failed open and lets the hourly pass finish it', async () => {
    paj.openVirtualAccount.mockRejectedValueOnce(new Error('timeout'));

    await expect(service.open('ada')).rejects.toMatchObject({
      status: 503,
      response: { code: 'NAMED_ACCOUNT_OPEN_FAILED' },
    });
    expect((await accountRow()).status).toBe('opening');

    await service.scheduledCatchUp();
    expect((await accountRow()).status).toBe('enabled');
  });

  it('records a payment once, whether a webhook or the hourly pass sees it', async () => {
    await service.open('ada');
    transactions = [credit('tx_1', '2026-12-14T11:02:31.000Z')];
    const hook = {
      event: 'virtual_account.credited',
      externalUserId: 'ext_ada',
    };

    await expect(service.applyHook(hook)).resolves.toBe(true);
    await expect(service.applyHook(hook)).resolves.toBe(true);
    await service.scheduledCatchUp();

    expect(await entries()).toEqual([
      {
        provider_transaction_id: 'tx_1',
        status: 'successful',
        amount_minor: '500000',
        fee_minor: '5000',
      },
    ]);
  });

  it('ignores a delivery that names no account of ours', async () => {
    await service.open('ada');

    await expect(
      service.applyHook({
        event: 'virtual_account.credited',
        externalUserId: 'ext_stranger',
      }),
    ).resolves.toBe(false);
    await expect(
      service.applyHook({ externalUserId: 'ext_ada', status: 'SUCCESSFUL' }),
    ).resolves.toBe(false);
    expect(paj.listVirtualAccountTransactions).not.toHaveBeenCalled();
  });

  it('moves a held payment on when PAJ changes its status', async () => {
    await service.open('ada');
    const row = await accountRow();
    transactions = [credit('tx_1', '2026-12-14T11:02:31.000Z', 'PENDING')];
    await service.catchUp(row);

    transactions = [credit('tx_1', '2026-12-14T11:02:31.000Z', 'SUCCESSFUL')];
    await expect(service.recordEntries(row)).resolves.toBe(1);
    await expect(service.recordEntries(row)).resolves.toBe(0);

    expect((await entries())[0].status).toBe('successful');
  });

  it('stops paging at a page with nothing new', async () => {
    await service.open('ada');
    const row = await accountRow();
    transactions = Array.from({ length: 90 }, (_, i) =>
      credit(
        `tx_${i}`,
        new Date(Date.UTC(2026, 11, 14, 12) - i * 60_000).toISOString(),
      ),
    );
    await service.recordEntries(row);
    expect((await entries()).length).toBe(90);
    paj.listVirtualAccountTransactions.mockClear();

    await service.recordEntries(row);

    expect(paj.listVirtualAccountTransactions).toHaveBeenCalledTimes(1);
  });

  it('pages back to an older payment still pending', async () => {
    await service.open('ada');
    const row = await accountRow();
    const times = Array.from({ length: 60 }, (_, i) =>
      new Date(Date.UTC(2026, 11, 14, 12) - i * 60_000).toISOString(),
    );
    transactions = times.map((time, i) =>
      credit(`tx_${i}`, time, i === 45 ? 'PENDING' : 'SUCCESSFUL'),
    );
    await service.recordEntries(row);

    transactions = times.map((time, i) => credit(`tx_${i}`, time));
    await expect(service.recordEntries(row)).resolves.toBe(1);

    const pending = await pool.query(
      `SELECT count(*)::int AS n FROM fiat_named_account_entries WHERE status = 'pending'`,
    );
    expect(pending.rows[0]).toEqual({ n: 0 });
  });

  it('marks an account closed when PAJ no longer has it', async () => {
    await service.open('ada');
    const row = await accountRow();
    paj.getVirtualAccount.mockResolvedValueOnce(null);

    await service.catchUp(row);

    expect((await accountRow()).status).toBe('closed');
    await expect(
      service.applyHook({
        event: 'virtual_account.credited',
        externalUserId: 'ext_ada',
      }),
    ).resolves.toBe(false);
  });
});
