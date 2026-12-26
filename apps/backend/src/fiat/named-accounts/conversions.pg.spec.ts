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
  type PajConversion,
  type PajTransaction,
  type PajVirtualAccount,
  type PajVirtualAccountTransaction,
} from '../../settlement/providers/paj/paj.client';
import { FiatProviderRegistry } from '../fiat-provider.registry';
import { PgFiatStore } from '../fiat.repository';
import { FiatService } from '../fiat.service';
import { PajFiatProvider } from '../providers/paj-fiat.provider';
import { PajPayoutBanksService } from '../providers/paj-payout-banks.service';
import { RampActivityService } from '../ramp-activity';
import { SOLANA_USDC_MINT } from '../receive-tokens';
import type { FiatVerificationService } from '../verification/verification.service';
import { NamedAccountConversionsService } from './conversions.service';
import { NamedAccountsService } from './named-accounts.service';

const url = process.env.FIAT_PG_TEST_DATABASE_URL;
const describePg = url ? describe : describe.skip;

const VAULT = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
const RATE = 1500;
const FEE = 25;

type Answer = 'ok' | 'lost' | 'unreached' | PajRequestError;

/** PAJ as its API documents it: one naira account, and orders it can pay. */
class StandInPaj {
  balance = 0;
  bank = 'Wema Bank';
  transactions: PajVirtualAccountTransaction[] = [];
  orders = new Map<string, PajTransaction & { recipient: string }>();
  withdrawals = new Map<string, PajVirtualAccountTransaction>();
  /** How each withdrawal request goes, in turn; then every one works. */
  answers: Answer[] = [];
  withdrawalStatus: PajVirtualAccountTransaction['status'] = 'SUCCESSFUL';
  conversion: PajConversion | undefined;
  asked: { amount: number; bankCode: string; accountNumber: string }[] = [];

  private account(): PajVirtualAccount {
    return {
      externalUserId: 'ext_ada',
      accountNumber: '9876543210',
      accountName: 'JIT/ADA OBI',
      bankName: 'Nombank MFB',
      currency: 'NGN',
      status: 'ENABLED',
      balance: this.balance,
      availableBalance: this.balance,
      withdrawalFee: FEE,
      conversion: this.conversion,
      createdAt: '2026-12-15T09:12:44.000Z',
    };
  }

  openVirtualAccount = (_ext: string, conversion?: PajConversion) => {
    this.conversion = conversion;
    return Promise.resolve(this.account());
  };
  setVirtualAccountConversion = (_ext: string, conversion: PajConversion) => {
    this.conversion = conversion;
    return Promise.resolve();
  };
  getVirtualAccount = () => Promise.resolve(this.account());
  listVirtualAccountTransactions = () =>
    Promise.resolve({
      data: [...this.transactions].reverse(),
      total: this.transactions.length,
      page: 1,
      size: 30,
    });
  getBanks = () =>
    Promise.resolve([
      { code: '000017', name: 'WEMA BANK PLC' },
      { code: '000013', name: 'Guaranty Trust Bank' },
    ]);
  getRates = () =>
    Promise.resolve({
      onRampRate: { rate: RATE, createdAt: '2026-12-25T00:00:00.000Z' },
      offRampRate: { rate: RATE, createdAt: '2026-12-25T00:00:00.000Z' },
    });
  getTransaction = (id: string) => Promise.resolve(this.orders.get(id) ?? null);

  createOnramp = (input: { fiatAmount: number; recipient: string }) => {
    const id = `onramp_${this.orders.size + 1}`;
    this.orders.set(id, {
      id,
      status: 'INIT',
      recipient: input.recipient,
      fiatAmount: input.fiatAmount,
    } as PajTransaction & { recipient: string });
    return Promise.resolve({
      id,
      accountNumber: '0123456789',
      accountName: 'PAJ/ADA OBI',
      bank: this.bank,
      fiatAmount: input.fiatAmount,
      rate: RATE,
    });
  };

  withdrawFromVirtualAccount = (
    _ext: string,
    input: {
      amount: number;
      bankCode: string;
      accountNumber: string;
      idempotencyKey: string;
    },
  ) => {
    this.asked.push({
      amount: input.amount,
      bankCode: input.bankCode,
      accountNumber: input.accountNumber,
    });
    const answer = this.answers.shift() ?? 'ok';
    if (answer instanceof PajRequestError) return Promise.reject(answer);
    if (answer === 'unreached') return Promise.reject(new Error('timeout'));
    let sent = this.withdrawals.get(input.idempotencyKey);
    if (!sent) {
      sent = {
        id: `tx_out_${this.withdrawals.size + 1}`,
        type: 'DEBIT',
        status: this.withdrawalStatus,
        amount: input.amount,
        fee: FEE,
        currency: 'NGN',
        counterparty: { accountName: 'PAJ/ADA OBI', bankName: this.bank },
        time: new Date().toISOString(),
      };
      this.withdrawals.set(input.idempotencyKey, sent);
      this.transactions.push(sent);
      this.balance -= input.amount + FEE;
    }
    return answer === 'lost'
      ? Promise.reject(new Error('timeout'))
      : Promise.resolve(sent);
  };

  /** The dollars leave for the vault. */
  deliver(id: string) {
    const order = this.orders.get(id)!;
    this.orders.set(id, {
      ...order,
      status: 'COMPLETED',
      usdcAmount: Math.floor((order.fiatAmount! / RATE) * 1e6) / 1e6,
      signature: `sig_${id}`,
    });
  }

  setWithdrawal(status: PajVirtualAccountTransaction['status']) {
    const last = this.transactions.length - 1;
    const sent = this.transactions[last];
    this.transactions[last] = { ...sent, status };
    this.balance += sent.amount + FEE;
  }
}

function arrival(
  id: string,
  amount: number,
  conversionStatus?: PajVirtualAccountTransaction['conversionStatus'],
  minutesAgo = 5,
): PajVirtualAccountTransaction {
  return {
    id,
    type: 'CREDIT',
    status: 'SUCCESSFUL',
    amount,
    fee: 0,
    currency: 'NGN',
    conversionStatus,
    time: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
  };
}

describePg('Moving held naira to dollars (Postgres)', () => {
  const name = `named_conversions_${process.pid}`;
  let pool: Pool;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let paj: StandInPaj;
  let fiat: FiatService;
  let service: NamedAccountsService;
  let ramps: RampActivityService;

  beforeAll(async () => {
    pool = new Pool({
      connectionString: url,
      options: `-c search_path=${name}`,
    });
    await pool.query(`CREATE SCHEMA ${name}`);
    await pool.query(`CREATE TABLE users (id text PRIMARY KEY)`);
    await pool.query(
      `CREATE TABLE squads_accounts (user_id text, vault_address text)`,
    );
    await pool.query(`INSERT INTO users VALUES ('ada')`);
    await pool.query(`INSERT INTO squads_accounts VALUES ('ada', '${VAULT}')`);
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
  });

  afterAll(async () => {
    await pool.query(`DROP SCHEMA ${name} CASCADE`);
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query(
      'TRUNCATE fiat_named_account_conversions, fiat_named_account_entries, fiat_named_accounts, fiat_order_events, fiat_orders, fiat_quotes CASCADE',
    );
    paj = new StandInPaj();
    const client = paj as unknown as PajClient;
    const dbService = { client: db } as unknown as DbService;
    const values: Record<string, unknown> = {
      FIAT_NAMED_ACCOUNTS_TESTERS: 'ada',
      FIAT_ENABLED_PROVIDERS: 'paj',
      PAJ_API_KEY: 'key_test',
      SOLANA_NETWORK: 'mainnet-beta',
      EXPO_PUBLIC_USDC_MINT_ADDRESS: SOLANA_USDC_MINT,
    };
    const config = {
      get: (key: string) => values[key],
    } as unknown as ConfigService;
    const verification = {
      verifiedExternalUserId: () => Promise.resolve('ext_ada'),
    } as unknown as FiatVerificationService;
    const store = new PgFiatStore(dbService);
    fiat = new FiatService(
      new FiatProviderRegistry([new PajFiatProvider(client, config)], config),
      store,
      verification,
      config,
    );
    service = new NamedAccountsService(
      dbService,
      config,
      client,
      verification,
      new NamedAccountConversionsService(
        dbService,
        client,
        fiat,
        new PajPayoutBanksService(client),
      ),
      store,
    );
    ramps = new RampActivityService(dbService, config);
  });

  async function hold(naira: number, autoConvert = false) {
    paj.balance = naira;
    await service.open('ada', autoConvert);
  }

  /** The app looking again, later than PAJ's last figures are kept for. */
  async function lookLater() {
    await pool.query(
      `UPDATE fiat_named_accounts SET observed_at = now() - interval '1 minute'`,
    );
    return service.view('ada');
  }

  async function endOrderWindow() {
    await pool.query(
      `UPDATE fiat_orders SET payload = jsonb_set(payload, '{instructions,expiresAt}', '"2026-01-01T00:00:00.000Z"')`,
    );
  }

  const orderStatuses = async () =>
    (
      await pool.query<{ status: string }>(
        `SELECT payload->>'status' AS status FROM fiat_orders ORDER BY created_at`,
      )
    ).rows.map((row) => row.status);

  const statuses = async () =>
    (
      await pool.query<{ status: string }>(
        'SELECT status FROM fiat_named_account_conversions ORDER BY created_at',
      )
    ).rows.map((row) => row.status);

  it('pays an order for the Consumer’s vault with everything but the fee', async () => {
    await hold(4950.5);
    expect((await service.view('ada')).account).toMatchObject({
      convertibleMinor: '492500',
      movingMinor: null,
    });

    const moved = await service.convert('ada');

    expect(paj.asked).toEqual([
      { amount: 4925, bankCode: '000017', accountNumber: '0123456789' },
    ]);
    expect(paj.orders.get('onramp_1')).toMatchObject({
      recipient: VAULT,
      fiatAmount: 4925,
    });
    expect(moved.account).toMatchObject({
      availableMinor: '50',
      convertibleMinor: null,
      movingMinor: '492500',
    });
    expect(moved.entries).toMatchObject([
      {
        direction: 'debit',
        status: 'pending',
        conversion: true,
        amountMinor: '492500',
        usdcMinor: null,
      },
    ]);

    paj.deliver('onramp_1');
    const landed = await lookLater();

    expect(landed.account?.movingMinor).toBeNull();
    expect(landed.entries).toMatchObject([
      {
        status: 'successful',
        conversion: true,
        usdcMinor: '3283333',
        signature: 'sig_onramp_1',
      },
    ]);
  });

  it('never asks the Consumer to pay for it themselves', async () => {
    await hold(5000);
    await service.convert('ada');

    expect(await orderStatuses()).toEqual(['awaiting_payment']);
    expect((await fiat.list('ada')).orders).toEqual([]);
  });

  it('pays once however many times it is tapped', async () => {
    await hold(20_000);

    const taps = await Promise.allSettled(
      Array.from({ length: 5 }, () => service.convert('ada')),
    );

    expect(paj.withdrawals.size).toBe(1);
    expect(taps.filter((tap) => tap.status === 'fulfilled')).toHaveLength(1);
    for (const tap of taps) {
      if (tap.status === 'rejected')
        expect(tap.reason).toMatchObject({
          response: {
            code: expect.stringMatching(
              /CONVERT_IN_PROGRESS|BALANCE_TOO_SMALL/,
            ) as string,
          },
        });
    }
  });

  it.each(['lost', 'unreached'] as const)(
    'finishes under the same key when the answer was %s',
    async (answer) => {
      await hold(5000);
      paj.answers = [answer];

      const unsure = await service.convert('ada');
      expect(unsure.account).toMatchObject({
        convertibleMinor: null,
        movingMinor: '497500',
      });
      expect(await statuses()).toEqual(['paying']);

      const sure = await lookLater();
      expect(paj.withdrawals.size).toBe(1);
      expect(await statuses()).toEqual(['paid']);
      expect(sure.entries).toMatchObject([{ conversion: true }]);
      expect(sure.account?.availableMinor).toBe('0');
    },
  );

  it.each([400, 403, 503])(
    'gives the naira back at once when PAJ answers %i',
    async (status) => {
      await hold(5000);
      paj.answers = [new PajRequestError(status, 'no')];

      await expect(service.convert('ada')).rejects.toMatchObject({
        status: 503,
        response: { code: 'NAMED_ACCOUNT_CONVERT_FAILED' },
      });
      expect(await statuses()).toEqual(['failed']);
      expect(await orderStatuses()).toEqual(['expired']);
      expect((await fiat.limits('ada')).used.receive).toBe('0');

      await service.convert('ada');
      expect(paj.withdrawals.size).toBe(1);
      expect(await statuses()).toEqual(['failed', 'paid']);
    },
  );

  it('never pays an order whose window has ended', async () => {
    await hold(5000);
    paj.answers = ['unreached'];
    await service.convert('ada');
    await endOrderWindow();

    const later = await lookLater();

    expect(paj.asked).toHaveLength(1);
    expect(await statuses()).toEqual(['failed']);
    expect(later.account).toMatchObject({
      convertibleMinor: '497500',
      movingMinor: null,
    });
  });

  it('finds a payment it was never told about once the window has ended', async () => {
    await hold(5000);
    paj.answers = ['lost'];
    await service.convert('ada');
    await endOrderWindow();
    paj.deliver('onramp_1');

    const later = await lookLater();

    expect(paj.asked).toHaveLength(1);
    expect(await statuses()).toEqual(['paid']);
    expect(later.entries).toMatchObject([
      { conversion: true, status: 'successful', signature: 'sig_onramp_1' },
    ]);
  });

  it.each(['FAILED', 'REVERSED'] as const)(
    'lets the naira be moved again after a %s withdrawal',
    async (status) => {
      await hold(5000);
      paj.withdrawalStatus = 'PENDING';
      await service.convert('ada');
      paj.setWithdrawal(status);

      await service.scheduledCatchUp();

      const after = await service.view('ada');
      expect(await statuses()).toEqual(['failed']);
      expect(await orderStatuses()).toEqual(['expired']);
      expect(after.account).toMatchObject({
        convertibleMinor: '497500',
        movingMinor: null,
      });
      expect(after.entries).toMatchObject([
        { conversion: true, status: status.toLowerCase() },
      ]);
    },
  );

  it('says so when the bank turns the withdrawal down on the spot', async () => {
    await hold(5000);
    paj.withdrawalStatus = 'FAILED';

    await expect(service.convert('ada')).rejects.toMatchObject({
      response: { code: 'NAMED_ACCOUNT_CONVERT_FAILED' },
    });
    expect(await statuses()).toEqual(['failed']);
    expect(await orderStatuses()).toEqual(['expired']);
  });

  it('sends nothing when it cannot tell which bank the order is at', async () => {
    await hold(5000);
    paj.bank = 'Some New Bank';

    await expect(service.convert('ada')).rejects.toMatchObject({
      response: { code: 'NAMED_ACCOUNT_CONVERT_FAILED' },
    });
    expect(paj.asked).toEqual([]);
    expect(await statuses()).toEqual(['failed']);
    expect(await orderStatuses()).toEqual(['expired']);
  });

  it('leaves naira too small to convert where it is', async () => {
    await hold(124.99);

    expect((await service.view('ada')).account?.convertibleMinor).toBeNull();
    await expect(service.convert('ada')).rejects.toMatchObject({
      response: { code: 'NAMED_ACCOUNT_BALANCE_TOO_SMALL' },
    });
    expect(paj.orders.size).toBe(0);
  });

  it('moves what is left of the daily allowance, then says to wait', async () => {
    await hold(6_000_000);
    await service.convert('ada');
    expect(paj.asked).toMatchObject([{ amount: 5_000_000 }]);

    await expect(service.convert('ada')).rejects.toMatchObject({
      status: 403,
      response: { code: 'LIMIT_REACHED' },
    });
    expect(paj.withdrawals.size).toBe(1);
  });

  it('counts what PAJ converted on arrival towards the daily allowance', async () => {
    await hold(6_000_000, true);
    paj.transactions = [
      arrival('tx_yesterday', 900_000, 'COMPLETED', 25 * 60),
      arrival('tx_done', 1_500_000, 'COMPLETED'),
      arrival('tx_going', 500_000, 'PROCESSING', 90),
      arrival('tx_not_converted', 700_000, 'FAILED'),
      arrival('tx_held', 800_000),
    ];
    await service.scheduledCatchUp();

    expect((await fiat.limits('ada')).used).toEqual({
      receive: '200000000',
      send: '0',
    });
    await service.convert('ada');
    expect(paj.asked).toMatchObject([{ amount: 3_000_000 }]);
  });

  it('stops PAJ converting while the daily allowance is used up', async () => {
    await hold(0, true);
    expect(paj.conversion).toEqual(usdcConversion(VAULT));

    paj.transactions = [arrival('tx_all', 5_000_000, 'COMPLETED')];
    await service.scheduledCatchUp();
    expect(paj.conversion).toEqual({ enabled: false });
    expect((await service.view('ada')).account?.autoConvert).toBe(true);

    await pool.query(
      `UPDATE fiat_named_account_entries SET occurred_at = now() - interval '25 hours'`,
    );
    await service.scheduledCatchUp();
    expect(paj.conversion).toEqual(usdcConversion(VAULT));
  });

  it('starts again after one that was cut off before it sent anything', async () => {
    await hold(5000);
    await pool.query(
      `INSERT INTO fiat_named_account_conversions (id, account_id, status, amount_minor, created_at)
       SELECT 'cut_off', id, 'opening', 497500, now() - interval '10 minutes' FROM fiat_named_accounts`,
    );
    expect((await service.view('ada')).account?.convertibleMinor).toBe(
      '497500',
    );

    await service.convert('ada');

    expect(await statuses()).toEqual(['failed', 'paid']);
  });

  it('still offers held naira while PAJ converts a new deposit', async () => {
    await hold(5000);
    await service.setAutoConvert('ada', true);
    paj.balance = 7000;
    paj.transactions = [
      {
        id: 'tx_in',
        type: 'CREDIT',
        status: 'SUCCESSFUL',
        amount: 2000,
        fee: 0,
        currency: 'NGN',
        conversionStatus: 'PENDING',
        time: new Date().toISOString(),
      },
    ];
    await service.scheduledCatchUp();

    expect((await service.view('ada')).account).toMatchObject({
      availableMinor: '700000',
      convertibleMinor: '497500',
      movingMinor: '200000',
    });
  });

  it('shows a deposit PAJ converted as one payment with its dollars', async () => {
    await hold(5000, true);
    const time = new Date().toISOString();
    paj.transactions = [
      {
        id: 'tx_in',
        type: 'CREDIT',
        status: 'SUCCESSFUL',
        amount: 5000,
        fee: 0,
        currency: 'NGN',
        counterparty: { accountName: 'JOHN DOE', bankName: 'GTBank' },
        conversionStatus: 'PROCESSING',
        onrampOrderId: 'onramp_1',
        time,
      },
    ];
    await paj.createOnramp({ fiatAmount: 4975, recipient: VAULT });
    await service.scheduledCatchUp();

    const during = await service.view('ada');
    expect(during.account).toMatchObject({
      convertibleMinor: null,
      movingMinor: '500000',
    });
    await expect(service.convert('ada')).rejects.toMatchObject({
      response: { code: 'NAMED_ACCOUNT_BALANCE_TOO_SMALL' },
    });

    paj.transactions = [
      { ...paj.transactions[0], conversionStatus: 'COMPLETED' },
      {
        id: 'tx_own',
        type: 'DEBIT',
        status: 'SUCCESSFUL',
        amount: 4975,
        fee: 25,
        currency: 'NGN',
        onrampOrderId: 'onramp_1',
        time,
      },
    ];
    paj.balance = 0;
    paj.deliver('onramp_1');
    await service.scheduledCatchUp();

    const { entries } = await service.view('ada');
    expect(entries).toMatchObject([
      {
        direction: 'credit',
        conversion: false,
        counterpartyName: 'JOHN DOE',
        usdcMinor: '3316666',
        signature: 'sig_onramp_1',
      },
    ]);

    const arrivals = await ramps.forUser('ada', [
      {
        id: 'transfer_1',
        direction: 'RECEIVE',
        mint: SOLANA_USDC_MINT,
        toAddress: VAULT,
        signature: 'sig_onramp_1',
        amountRaw: '3316666',
        decimals: 6,
        createdAt: new Date(),
      },
      {
        id: 'transfer_2',
        direction: 'RECEIVE',
        mint: SOLANA_USDC_MINT,
        toAddress: VAULT,
        signature: 'sig_unrelated',
        amountRaw: '3316666',
        decimals: 6,
        createdAt: new Date(),
      },
    ]);
    expect(arrivals.get('transfer_1')).toMatchObject({
      direction: 'receive',
      fiatAmountMinor: '500000',
      counterpartyName: 'JOHN DOE',
      logoKey: 'gtbank',
    });
    expect(arrivals.has('transfer_2')).toBe(false);
  });
});
