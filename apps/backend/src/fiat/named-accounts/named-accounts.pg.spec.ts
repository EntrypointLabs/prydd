import type { ConfigService } from '@nestjs/config';
import { drizzle } from 'drizzle-orm/node-postgres';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';
import type { DbService } from '../../db/db.service';
import * as schema from '../../db/schema';
import {
  PajRequestError,
  usdcConversion,
  type PajClient,
  type PajVirtualAccount,
  type PajVirtualAccountTransaction,
} from '../../settlement/providers/paj/paj.client';
import type { FiatService } from '../fiat.service';
import type { FiatStore } from '../fiat.repository';
import type { PajPayoutBanksService } from '../providers/paj-payout-banks.service';
import type { FiatVerificationService } from '../verification/verification.service';
import { NamedAccountConversionsService } from './conversions.service';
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

function minutesAgo(n: number): string {
  return new Date(Date.now() - n * 60_000).toISOString();
}

/** Newest first, as PAJ lists them. */
function history(length: number): PajVirtualAccountTransaction[] {
  return Array.from({ length }, (_, i) => credit(`tx_${i}`, minutesAgo(i + 1)));
}

interface ListRange {
  page: number;
  size: number;
  from?: Date;
  to?: Date;
}

describePg('NamedAccountsService (Postgres)', () => {
  const name = `named_accounts_${process.pid}`;
  let pool: Pool;
  let testers: string;
  let verified: Record<string, string>;
  let vaults: Record<string, string>;
  let transactions: PajVirtualAccountTransaction[];
  const paj = {
    openVirtualAccount: jest.fn(),
    setVirtualAccountConversion: jest.fn(),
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
    for (const file of [
      '0058_consumer_fiat_orders',
      '0085_named_accounts',
      '0086_named_account_auto_convert',
      '0087_named_account_conversions',
    ]) {
      const migration = readFileSync(
        join(__dirname, `../../../drizzle/${file}.sql`),
        'utf8',
      ).replaceAll('"public".', '');
      for (const statement of migration.split('--> statement-breakpoint'))
        await pool.query(statement);
    }
    db = drizzle(pool, { schema });
    const dbService = { client: db } as unknown as DbService;
    service = new NamedAccountsService(
      dbService,
      {
        get: (key: string) =>
          key === 'FIAT_NAMED_ACCOUNTS_TESTERS' ? testers : undefined,
      } as unknown as ConfigService,
      paj as unknown as PajClient,
      {
        verifiedExternalUserId: (userId: string) =>
          Promise.resolve(verified[userId] ?? null),
      } as unknown as FiatVerificationService,
      new NamedAccountConversionsService(
        dbService,
        paj as unknown as PajClient,
        {
          limits: () =>
            Promise.resolve({
              limitMinor: '500000000',
              used: { receive: '0', send: '0' },
            }),
        } as unknown as FiatService,
        {} as PajPayoutBanksService,
      ),
      {
        vault: (userId: string) => Promise.resolve(vaults[userId] ?? null),
      } as unknown as FiatStore,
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
    testers = 'ada, obi';
    verified = { ada: 'ext_ada' };
    vaults = { ada: 'VaultAda', obi: 'VaultObi' };
    transactions = [];
    paj.setVirtualAccountConversion.mockReset().mockResolvedValue(undefined);
    paj.openVirtualAccount.mockReset().mockResolvedValue(ACCOUNT);
    paj.getVirtualAccount.mockReset().mockResolvedValue(ACCOUNT);
    paj.listVirtualAccountTransactions
      .mockReset()
      .mockImplementation((_ext: string, range: ListRange) => {
        const inRange = transactions.filter((tx) => {
          const at = Date.parse(tx.time);
          return (
            (!range.from || at >= range.from.getTime()) &&
            (!range.to || at < range.to.getTime())
          );
        });
        const { page, size } = range;
        return Promise.resolve({
          data: inRange.slice((page - 1) * size, page * size),
          total: inRange.length,
          page,
          size,
        });
      });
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

  async function entryStatus(id: string) {
    const { rows } = await pool.query<{ status: string }>(
      'SELECT status FROM fiat_named_account_entries WHERE provider_transaction_id = $1',
      [id],
    );
    return rows[0]?.status ?? null;
  }

  async function accountRow() {
    const [row] = await db.select().from(schema.fiatNamedAccounts);
    return row;
  }

  it.each([
    ['nobody is listed', ''],
    ['only someone else is listed', 'obi'],
  ])('offers nothing while %s', async (_case, listed) => {
    testers = listed;

    await expect(service.view('ada')).resolves.toEqual({
      available: false,
      convertAvailable: false,
      verified: false,
      account: null,
      entries: [],
    });
    const refused = {
      status: 503,
      response: { code: 'NAMED_ACCOUNTS_UNAVAILABLE' },
    };
    await expect(service.open('ada', true)).rejects.toMatchObject(refused);
    await expect(service.setAutoConvert('ada', true)).rejects.toMatchObject(
      refused,
    );
    await expect(service.convert('ada')).rejects.toMatchObject(refused);
    expect(paj.openVirtualAccount).not.toHaveBeenCalled();
  });

  it('offers it to everyone with a star', async () => {
    testers = '*';

    expect((await service.view('obi')).available).toBe(true);
    expect((await service.open('ada', false)).account?.status).toBe('enabled');
  });

  it('keeps recording for someone taken off the list, but opens nothing new', async () => {
    await service.open('ada', false);
    verified = { ada: 'ext_ada', obi: 'ext_obi' };
    paj.openVirtualAccount.mockRejectedValueOnce(new Error('timeout'));
    await service.open('obi', false).catch(() => undefined);
    paj.openVirtualAccount.mockClear();
    transactions = [credit('tx_1', minutesAgo(5))];
    testers = 'someone_else';

    await service.scheduledCatchUp();

    expect(await entries()).toHaveLength(1);
    expect(paj.openVirtualAccount).not.toHaveBeenCalled();
  });

  it('asks an unverified Consumer to verify first', async () => {
    await expect(service.open('obi', true)).rejects.toMatchObject({
      status: 403,
      response: { code: 'VERIFICATION_REQUIRED' },
    });
    await expect(service.view('obi')).resolves.toEqual({
      available: true,
      convertAvailable: true,
      verified: false,
      account: null,
      entries: [],
    });
  });

  it('opens once and keeps PAJ’s figures in kobo', async () => {
    const first = await service.open('ada', true);
    const second = await service.open('ada', true);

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
    expect(paj.openVirtualAccount).toHaveBeenCalledWith(
      'ext_ada',
      usdcConversion('VaultAda'),
    );
  });

  it('opens without a conversion when the Consumer wants to hold naira', async () => {
    await service.open('ada', false);

    expect(paj.openVirtualAccount).toHaveBeenCalledWith('ext_ada', undefined);
    expect(paj.setVirtualAccountConversion).not.toHaveBeenCalled();
  });

  it('promises no conversion until there is a vault for the dollars', async () => {
    vaults = {};

    await expect(service.open('ada', true)).rejects.toMatchObject({
      status: 409,
      response: { code: 'ACCOUNT_NOT_READY' },
    });
    expect(await accountRow()).toBeUndefined();
    expect(paj.openVirtualAccount).not.toHaveBeenCalled();
  });

  it('changes the choice only once PAJ has taken it', async () => {
    await service.open('ada', false);
    paj.setVirtualAccountConversion.mockRejectedValueOnce(new Error('timeout'));

    await expect(service.setAutoConvert('ada', true)).rejects.toMatchObject({
      status: 503,
      response: { code: 'NAMED_ACCOUNT_CHOICE_FAILED' },
    });
    expect((await accountRow()).autoConvert).toBe(false);

    await service.setAutoConvert('ada', true);
    expect((await accountRow()).autoConvert).toBe(true);
    expect(paj.setVirtualAccountConversion).toHaveBeenLastCalledWith(
      'ext_ada',
      usdcConversion('VaultAda'),
    );
  });

  it('puts PAJ right when its setting is not the Consumer’s choice', async () => {
    paj.openVirtualAccount.mockResolvedValue({
      ...ACCOUNT,
      conversion: usdcConversion('VaultAda'),
    });
    await service.open('ada', true);
    expect(paj.setVirtualAccountConversion).not.toHaveBeenCalled();

    paj.getVirtualAccount.mockResolvedValue({
      ...ACCOUNT,
      conversion: usdcConversion('AnOldVault'),
    });
    await service.catchUp(await accountRow());
    expect(paj.setVirtualAccountConversion).toHaveBeenCalledWith(
      'ext_ada',
      usdcConversion('VaultAda'),
    );
  });

  it('keeps the choice made at opening until the Consumer changes it', async () => {
    const opened = await service.open('ada', true);
    const again = await service.open('ada', false);
    const changed = await service.setAutoConvert('ada', false);

    expect(opened.account?.autoConvert).toBe(true);
    expect(again.account?.autoConvert).toBe(true);
    expect(changed.account?.autoConvert).toBe(false);
    expect((await accountRow()).autoConvert).toBe(false);
  });

  it('takes the latest choice while the account is still opening', async () => {
    paj.openVirtualAccount.mockRejectedValue(new PajRequestError(409, 'busy'));

    await service.open('ada', true);
    const again = await service.open('ada', false);

    expect(again.account).toMatchObject({
      status: 'opening',
      autoConvert: false,
    });
  });

  it('has no choice to change without an account', async () => {
    await expect(service.setAutoConvert('ada', true)).rejects.toMatchObject({
      status: 404,
      response: { code: 'NAMED_ACCOUNT_NOT_FOUND' },
    });
  });

  it('shows the latest payments of that account only, newest first', async () => {
    verified = { ada: 'ext_ada', obi: 'ext_obi' };
    await service.open('ada', true);
    const ada = await accountRow();
    transactions = history(25);
    await service.catchUp(ada);
    await service.open('obi', true);

    const { entries: shown } = await service.view('ada');

    expect(shown).toHaveLength(20);
    expect(shown[0]).toEqual({
      id: expect.any(String) as string,
      direction: 'credit',
      status: 'successful',
      conversion: false,
      amountMinor: '500000',
      feeMinor: '5000',
      counterpartyName: 'JOHN DOE',
      counterpartyBank: 'GTBank',
      logoKey: 'gtbank',
      usdcMinor: null,
      signature: null,
      occurredAt: transactions[0].time,
    });
    expect(shown.map((entry) => entry.occurredAt)).toEqual(
      transactions.slice(0, 20).map((tx) => tx.time),
    );
    expect((await service.view('obi')).entries).toEqual([]);
  });

  it('leaves an account PAJ is still opening and finishes it on the next look', async () => {
    paj.openVirtualAccount.mockRejectedValueOnce(
      new PajRequestError(409, 'still opening'),
    );

    const opening = await service.open('ada', true);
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

    await expect(service.open('ada', true)).rejects.toMatchObject({
      status: 503,
      response: { code: 'NAMED_ACCOUNT_OPEN_FAILED' },
    });
    expect((await accountRow()).status).toBe('opening');

    await service.scheduledCatchUp();
    expect((await accountRow()).status).toBe('enabled');
  });

  it('stops asking PAJ to open an account it refused', async () => {
    paj.openVirtualAccount.mockRejectedValue(
      new PajRequestError(400, 'This customer cannot hold an account'),
    );

    await expect(service.open('ada', true)).rejects.toMatchObject({
      status: 422,
      response: { code: 'NAMED_ACCOUNT_OPEN_REFUSED' },
    });
    expect(await accountRow()).toBeUndefined();
    await expect(service.view('ada')).resolves.toMatchObject({
      account: null,
    });
    await service.scheduledCatchUp();

    expect(paj.openVirtualAccount).toHaveBeenCalledTimes(1);
  });

  it('asks for verification when PAJ says the Consumer is not verified there', async () => {
    paj.openVirtualAccount.mockRejectedValueOnce(
      new PajRequestError(403, 'Customer is not verified'),
    );

    await expect(service.open('ada', true)).rejects.toMatchObject({
      status: 403,
      response: { code: 'VERIFICATION_REQUIRED' },
    });
    expect(await accountRow()).toBeUndefined();
  });

  it('drops an account the hourly pass was finishing once PAJ refuses it', async () => {
    paj.openVirtualAccount.mockRejectedValueOnce(new Error('timeout'));
    await expect(service.open('ada', true)).rejects.toMatchObject({
      status: 503,
    });
    paj.openVirtualAccount.mockRejectedValue(
      new PajRequestError(400, 'This customer cannot hold an account'),
    );

    await service.scheduledCatchUp();
    await service.scheduledCatchUp();

    expect(await accountRow()).toBeUndefined();
    expect(paj.openVirtualAccount).toHaveBeenCalledTimes(2);
  });

  it('records a payment once, whether a webhook or the hourly pass sees it', async () => {
    await service.open('ada', true);
    transactions = [credit('tx_1', minutesAgo(5))];
    const hook = {
      event: 'virtual_account.credited',
      externalUserId: 'ext_ada',
      transactionId: 'tx_1',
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
    await service.open('ada', true);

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
    await service.open('ada', true);
    transactions = [credit('tx_1', minutesAgo(5), 'PENDING')];
    await service.scheduledCatchUp();

    transactions = [credit('tx_1', minutesAgo(5), 'SUCCESSFUL')];
    await service.scheduledCatchUp();

    expect((await entries())[0].status).toBe('successful');
  });

  it('keeps re-reading a payment still pending after more than a week', async () => {
    await service.open('ada', true);
    const time = minutesAgo(8 * 24 * 60);
    transactions = [credit('tx_old', time, 'PENDING')];
    await service.scheduledCatchUp();

    transactions = [credit('tx_old', time, 'SUCCESSFUL')];
    await service.scheduledCatchUp();

    expect((await entries())[0].status).toBe('successful');
  });

  it('finds a reversal on an older page even when the newest page is unchanged', async () => {
    await service.open('ada', true);
    transactions = history(90);
    await service.scheduledCatchUp();

    transactions[70] = { ...transactions[70], status: 'REVERSED' };
    await service.scheduledCatchUp();

    const reversed = await pool.query<{ provider_transaction_id: string }>(
      `SELECT provider_transaction_id FROM fiat_named_account_entries WHERE status = 'reversed'`,
    );
    expect(reversed.rows).toEqual([{ provider_transaction_id: 'tx_70' }]);
  });

  it('finishes a history too long for one pass on the next hour', async () => {
    await service.open('ada', true);
    transactions = history(650);

    await service.scheduledCatchUp();
    expect((await entries()).length).toBe(600);
    expect((await accountRow()).entriesSyncNextPage).toBe(21);

    transactions = [
      credit('tx_new', new Date().toISOString()),
      ...transactions,
    ];
    await service.scheduledCatchUp();
    expect((await entries()).length).toBe(650);
    expect(await accountRow()).toMatchObject({
      entriesSyncUntil: null,
      entriesSyncNextPage: null,
    });

    await new Promise((resolve) => setTimeout(resolve, 5));
    await service.scheduledCatchUp();
    expect((await entries()).length).toBe(651);
  }, 30_000);

  it('finds a payment a webhook names however far down the list it is', async () => {
    await service.open('ada', true);
    transactions = history(700);
    await service.scheduledCatchUp();
    await service.scheduledCatchUp();
    expect((await entries()).length).toBe(700);
    transactions[650] = { ...transactions[650], status: 'REVERSED' };
    paj.listVirtualAccountTransactions.mockClear();

    await service.applyHook({
      event: 'virtual_account.withdrawal_updated',
      externalUserId: 'ext_ada',
      transactionId: 'tx_650',
    });

    expect(paj.listVirtualAccountTransactions).toHaveBeenCalledTimes(1);
    expect(await entryStatus('tx_650')).toBe('reversed');
  }, 30_000);

  it('looks where the webhook says for a payment not held yet', async () => {
    await service.open('ada', true);
    transactions = history(700);

    await service.applyHook({
      event: 'virtual_account.credited',
      externalUserId: 'ext_ada',
      transactionId: 'tx_650',
      time: transactions[650].time,
    });

    expect(paj.listVirtualAccountTransactions).toHaveBeenCalledTimes(1);
    expect(await entryStatus('tx_650')).toBe('successful');
  });

  it('reads newest first for a payment it has no time for', async () => {
    await service.open('ada', true);
    transactions = history(60);

    await service.applyHook({
      event: 'virtual_account.credited',
      externalUserId: 'ext_ada',
      transactionId: 'tx_45',
    });

    expect(paj.listVirtualAccountTransactions).toHaveBeenCalledTimes(2);
    expect(await entryStatus('tx_45')).toBe('successful');
  });

  it('reads one page for a webhook that names no payment', async () => {
    await service.open('ada', true);
    transactions = history(60);

    await service.applyHook({
      event: 'virtual_account.credited',
      externalUserId: 'ext_ada',
    });

    expect(paj.listVirtualAccountTransactions).toHaveBeenCalledTimes(1);
    expect((await entries()).length).toBe(30);
  });

  it('reaches every open account in the hourly pass, past the first batch', async () => {
    await pool.query(
      `INSERT INTO users SELECT 'bulk_' || n FROM generate_series(1, 501) n ON CONFLICT DO NOTHING`,
    );
    await pool.query(
      `INSERT INTO fiat_named_accounts (id, user_id, provider, external_user_id, status)
       SELECT 'acct_' || lpad(n::text, 4, '0'), 'bulk_' || n, 'paj', 'ext_bulk_' || n, 'enabled'
       FROM generate_series(1, 501) n`,
    );

    await service.scheduledCatchUp();

    const read = new Set(
      paj.listVirtualAccountTransactions.mock.calls.map(
        ([externalUserId]) => externalUserId as string,
      ),
    );
    expect(read.size).toBe(501);
  }, 30_000);

  it('marks an account closed when PAJ no longer has it', async () => {
    await service.open('ada', true);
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
