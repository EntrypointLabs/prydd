import type { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAssociatedTokenAccountIdempotentInstruction } from '@solana/spl-token';
import {
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';

import type { SquadsAccountStore } from '../account/account.interface';
import type { SpendService } from '../account/spend.service';
import type { DbService } from '../db/db.service';
import * as schema from '../db/schema';
import type { NotificationsService } from '../notifications/notifications.service';
import type { TokenPriceProvider } from '../prices/token-price.interface';
import { NewRecipientFees } from '../transfer/new-recipient-fee';
import type { SwapTokenDirectory } from '../swap/swap-tokens.interface';
import {
  type Leaving,
  SendRefusedError,
  type SendLimitsService,
} from '../transfer/send-limits';
import { TransferService } from '../transfer/transfer.service';
import type {
  BroadcastResult,
  OpenedNonce,
  RunOutcome,
  ScheduledChain,
} from './scheduled.interface';
import { assertIsClose, ScheduledTransfersService } from './scheduled.service';

const url = process.env.FIAT_PG_TEST_DATABASE_URL;
const describePg = url ? describe : describe.skip;

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

type Holder = 'payer' | 'primary';

class FakeChain implements ScheduledChain {
  readonly feePayer = Keypair.generate().publicKey.toBase58();
  nonces = new Map<string, { holder: Holder; value: string }>();
  opened = 0;
  /** Opens stop after this many, as when a later batch is dropped. */
  opensBefore = Infinity;
  /** Hand-overs left before the network stops answering. */
  handsOver = Infinity;
  reclaimed: string[] = [];
  broadcasts: string[] = [];
  result: BroadcastResult = { kind: 'broadcast' };
  beforeComplete: () => Promise<void> = () => Promise.resolve();
  onBroadcast: () => Promise<void> = () => Promise.resolve();
  fate: RunOutcome = 'landed';
  closes = true;
  recipientClosed = false;
  accountsOpened = 0;

  async openNonces(
    count: number,
    record: (addresses: string[]) => Promise<void>,
  ): Promise<OpenedNonce[]> {
    const nonces = Array.from({ length: count }, () => ({
      address: `nonce-${++this.opened}`,
      value: Keypair.generate().publicKey.toBase58(),
    }));
    await record(nonces.map((n) => n.address));
    for (const [i, { address, value }] of nonces.entries()) {
      if (i >= this.opensBefore) throw new Error('blockhash expired');
      this.nonces.set(address, { holder: 'payer', value });
    }
    return nonces;
  }

  usableNonces(nonces: string[]): Promise<OpenedNonce[]> {
    return Promise.resolve(
      nonces.flatMap((address) => {
        const state = this.nonces.get(address);
        return state ? [{ address, value: state.value }] : [];
      }),
    );
  }

  handOver(nonces: string[]) {
    const held: string[] = [];
    const lost: string[] = [];
    for (const nonce of nonces) {
      const state = this.nonces.get(nonce);
      if (!state) lost.push(nonce);
      else if (state.holder === 'primary') held.push(nonce);
      else if (this.handsOver > 0) {
        this.handsOver--;
        state.holder = 'primary';
        held.push(nonce);
      }
    }
    return Promise.resolve({ held, lost });
  }

  compileOnNonce(params: {
    instructions: TransactionInstruction[];
    nonce: OpenedNonce;
  }) {
    const message = new TransactionMessage({
      payerKey: new PublicKey(this.feePayer),
      recentBlockhash: params.nonce.value,
      instructions: params.instructions,
    }).compileToV0Message();
    return Promise.resolve({
      unsignedTxBase64: Buffer.from(
        new VersionedTransaction(message).serialize(),
      ).toString('base64'),
      messageBase64: Buffer.from(message.serialize()).toString('base64'),
    });
  }

  prepareClose(nonce: string) {
    return Promise.resolve(
      this.nonces.get(nonce)?.holder === 'primary'
        ? { unsignedTxBase64: `close:${nonce}`, messageBase64: '' }
        : null,
    );
  }

  reclaim(nonce: string) {
    const state = this.nonces.get(nonce);
    if (!state) return Promise.resolve('gone' as const);
    if (state.holder !== 'payer') return Promise.resolve('held' as const);
    this.nonces.delete(nonce);
    this.reclaimed.push(nonce);
    return Promise.resolve('reclaimed' as const);
  }

  async complete(signedTxBase64: string) {
    await this.beforeComplete();
    const { message } = VersionedTransaction.deserialize(
      Buffer.from(signedTxBase64, 'base64'),
    );
    return { signedTxBase64, signature: `sig-${message.recentBlockhash}` };
  }

  async broadcast(completeTxBase64: string): Promise<BroadcastResult> {
    this.broadcasts.push(completeTxBase64);
    await this.onBroadcast();
    return this.result;
  }

  outcome(): Promise<RunOutcome> {
    return Promise.resolve(this.fate);
  }

  async openTokenAccount(
    _mint: string,
    owner: string,
    reserve: () => Promise<void>,
  ): Promise<void> {
    if (owner === this.feePayer || !this.recipientClosed) return;
    await reserve();
    this.accountsOpened++;
  }

  close(): Promise<boolean> {
    return Promise.resolve(this.closes);
  }
}

describePg('ScheduledTransfersService (Postgres)', () => {
  const name = `scheduled_${process.pid}`;
  let pool: Pool;
  let chain: FakeChain;
  let service: ScheduledTransfersService;
  let primary: Keypair;
  let approval: Keypair;
  let pushes: { title: string; body?: string }[];
  const heldPushes: { title: string; body: string; scheduleId: string }[] = [];
  let reserved: { opensAccount: boolean; nonces?: number }[];
  let onReserve: () => void;
  let refuseReserve: boolean;
  let openings: { intentId: string; setupIntentId: string }[];
  let refuseOpening: Error | null;
  let lockSeconds: number | null;
  let leavingSoon: (Leaving | null)[];
  let whileCounting: (() => Promise<void>) | undefined;
  let lacksAccount: boolean;
  let freeRecipientsUsed: boolean;
  let tokenTrust: 'verified' | 'unverified';
  let spendFees: (string | undefined)[];
  const recipient = Keypair.generate().publicKey.toBase58();
  const vault = Keypair.generate().publicKey.toBase58();

  beforeAll(async () => {
    pool = new Pool({
      connectionString: url,
      options: `-c search_path=${name} -c timezone=UTC`,
    });
    await pool.query(`CREATE SCHEMA ${name}`);
    await pool.query(`CREATE TABLE sponsored_sends (intent_id text)`);
    await pool.query(`CREATE TABLE users (id text PRIMARY KEY)`);
    await pool.query(
      `CREATE TABLE smart_accounts (id text PRIMARY KEY, user_id text)`,
    );
    await pool.query(`CREATE TABLE transfers (
      id text PRIMARY KEY, smart_account_id text NOT NULL, intent_id text UNIQUE,
      signature text, direction text, mint text, amount_raw text,
      from_address text, to_address text, status text DEFAULT 'PENDING',
      submitted_at timestamp, usd_value numeric, usd_priced_at timestamp,
      leg_index integer NOT NULL DEFAULT 0, kind text DEFAULT 'transfer',
      slot bigint, created_at timestamp DEFAULT now(), confirmed_at timestamp,
      failure_reason text, decimals integer, payment_id text)`);
    await pool.query(`CREATE UNIQUE INDEX transfers_leg ON transfers
      (smart_account_id, signature, mint, from_address, to_address, amount_raw, leg_index)`);
    await pool.query(
      `CREATE TABLE fiat_orders (id text PRIMARY KEY, user_id text, payload jsonb)`,
    );
    const migration = readFileSync(
      join(__dirname, '../../drizzle/0088_scheduled_transfers.sql'),
      'utf8',
    ).replaceAll('"public".', '');
    for (const statement of migration.split('--> statement-breakpoint'))
      await pool.query(statement);
    await pool.query(
      `ALTER TABLE scheduled_transfers ADD COLUMN hold_seconds integer`,
    );
    await pool.query(
      `ALTER TABLE scheduled_transfer_runs ADD COLUMN approved_at timestamptz`,
    );
  });

  afterAll(async () => {
    await pool.query(`DROP SCHEMA ${name} CASCADE`);
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query(
      `TRUNCATE users, smart_accounts, transfers, fiat_orders, scheduled_transfers, scheduled_transfer_runs CASCADE`,
    );
    await pool.query(`INSERT INTO users (id) VALUES ('ada')`);
    await pool.query(
      `INSERT INTO smart_accounts (id, user_id) VALUES ('sa-ada', 'ada')`,
    );
    primary = Keypair.generate();
    approval = Keypair.generate();
    pushes = [];
    heldPushes.length = 0;
    reserved = [];
    onReserve = () => undefined;
    refuseReserve = false;
    openings = [];
    refuseOpening = null;
    lacksAccount = false;
    freeRecipientsUsed = false;
    tokenTrust = 'verified';
    spendFees = [];
    chain = new FakeChain();

    const accounts = {
      findByUserId: () =>
        Promise.resolve({
          userId: 'ada',
          vaultAddress: vault,
          primarySigner: primary.publicKey.toBase58(),
          approvalSigner: approval.publicKey.toBase58(),
        }),
    } as unknown as SquadsAccountStore;
    const spends = {
      mintDecimals: () => Promise.resolve(6),
      lacksTokenAccount: () => Promise.resolve(lacksAccount),
      buildInstructions: (params: { feeRaw?: string }) => {
        spendFees.push(params.feeRaw);
        return Promise.resolve({
          instructions: [
            createAssociatedTokenAccountIdempotentInstruction(
              Keypair.generate().publicKey,
              Keypair.generate().publicKey,
              new PublicKey(recipient),
              new PublicKey(USDC),
            ),
            new TransactionInstruction({
              programId: Keypair.generate().publicKey,
              keys: [
                {
                  pubkey: primary.publicKey,
                  isSigner: true,
                  isWritable: false,
                },
                {
                  pubkey: approval.publicKey,
                  isSigner: true,
                  isWritable: false,
                },
              ],
              data: Buffer.from([1]),
            }),
          ],
          primarySigner: primary.publicKey.toBase58(),
          approvalSigner: approval.publicKey.toBase58(),
          opensAccount: lacksAccount,
        });
      },
    } as unknown as SpendService;
    const notifications = {
      notifyScheduled: (_: string, notice: { title: string }) => {
        pushes.push(notice);
        return Promise.resolve();
      },
      notifyHeld: (_: string, notice: (typeof heldPushes)[number]) => {
        heldPushes.push(notice);
        return Promise.resolve();
      },
    } as unknown as NotificationsService;
    const prices = {
      getUsdPrices: (mints: string[]) =>
        Promise.resolve(
          new Map(
            mints.map((m) => [
              m,
              { usdPrice: 1, decimals: 6, priceChange24h: null },
            ]),
          ),
        ),
    } as TokenPriceProvider;
    lockSeconds = null;
    leavingSoon = [];
    whileCounting = undefined;
    const limits = {
      newRecipientFeeDue: () => Promise.resolve(freeRecipientsUsed),
      timeLockAllowance: () =>
        Promise.resolve(
          lockSeconds === null
            ? null
            : { delaySeconds: lockSeconds, leftUsd: 0 },
        ),
      waitFromApproval: async (
        _tx: unknown,
        _userId: string,
        _intent: string,
        leavingWithin: (ms: number) => Leaving | null,
      ) => {
        if (lockSeconds === null) return null;
        const leaving = leavingWithin(lockSeconds * 1000);
        leavingSoon.push(leaving);
        const meanwhile = whileCounting;
        whileCounting = undefined;
        await meanwhile?.();
        return leaving?.fresh === 0 ? null : lockSeconds;
      },
      reserve: (
        _: string,
        send: { opensAccount: boolean; nonces?: number },
      ) => {
        if (refuseReserve) return Promise.reject(new Error('SEND_RATE_LIMIT'));
        reserved.push(send);
        onReserve();
        return Promise.resolve();
      },
      reserveOpening: (_: string, opening: (typeof openings)[number]) => {
        if (refuseOpening) return Promise.reject(refuseOpening);
        openings.push(opening);
        return Promise.resolve();
      },
    } as unknown as SendLimitsService;

    service = new ScheduledTransfersService(
      { client: drizzle(pool, { schema }) } as unknown as DbService,
      chain,
      accounts,
      spends,
      notifications,
      limits,
      prices,
      new NewRecipientFees(
        prices,
        {
          search: (mint: string) =>
            Promise.resolve([{ mint, trust: tokenTrust }]),
        } as unknown as SwapTokenDirectory,
        { get: () => undefined } as unknown as ConfigService,
      ),
    );
  });

  const inAMinute = () => new Date(Date.now() + 60_000).toISOString();

  const create = (
    repeat: 'once' | 'daily' | 'weekly' | 'monthly' = 'monthly',
  ) =>
    service.createWallet('ada', {
      toAddress: recipient,
      recipientLabel: 'Landlord',
      mint: USDC,
      amountRaw: '1000000000',
      repeat,
      startsAt: inAMinute(),
      timeZone: 'Africa/Lagos',
    });

  const sign = (unsignedTxBase64: string, keys = [approval, primary]) => {
    const tx = VersionedTransaction.deserialize(
      Buffer.from(unsignedTxBase64, 'base64'),
    );
    tx.sign(keys);
    return Buffer.from(tx.serialize()).toString('base64');
  };

  const approveAll = async (created: Awaited<ReturnType<typeof create>>) =>
    service.approve(
      'ada',
      created.scheduleId,
      created.runs.map((r) => ({
        runId: r.id,
        signedTxBase64: sign(r.unsignedTxBase64),
      })),
    );

  const makeDue = (sequence = 0) =>
    pool.query(
      `UPDATE scheduled_transfer_runs SET due_at = now() - interval '1 minute' WHERE sequence = $1`,
      [sequence],
    );

  const runs = async () =>
    (
      await pool.query<{
        sequence: number;
        status: string;
        failure_reason: string | null;
        signature: string | null;
        nonce_address: string | null;
      }>(
        `SELECT sequence, status, failure_reason, signature, nonce_address FROM scheduled_transfer_runs ORDER BY sequence`,
      )
    ).rows;

  const statuses = async () => (await runs()).map((r) => r.status);

  /** Makes every lease and wait in the job look long past. */
  const age = (minutes: number) =>
    pool.query(
      `UPDATE scheduled_transfer_runs
       SET updated_at = date_trunc('milliseconds', now()) - make_interval(mins => $1)`,
      [minutes],
    );

  const signAll = (list: { id: string; unsignedTxBase64: string }[]) =>
    list.map((r) => ({
      runId: r.id,
      signedTxBase64: sign(r.unsignedTxBase64),
    }));

  const transferCount = async () =>
    (await pool.query(`SELECT 1 FROM transfers`)).rowCount;

  it('charges 0.5% on top, capped at $5', async () => {
    await expect(service.fee(USDC, '100000000')).resolves.toBe('500000');
    await expect(service.fee(USDC, '10000000000')).resolves.toBe('5000000');
  });

  it('prepares a year of monthly runs, each on its own nonce, for one approval', async () => {
    const created = await create('monthly');
    expect(created.runs).toHaveLength(12);
    expect(created.feeRaw).toBe('5000000');
    expect(chain.opened).toBe(12);
    // Not set up until it is approved.
    await expect(service.list('ada')).resolves.toEqual({ schedules: [] });

    await expect(approveAll(created)).resolves.toEqual({ approved: 12 });
    expect([...chain.nonces.values()].map((n) => n.holder)).toEqual(
      Array(12).fill('primary'),
    );
    const [schedule] = (await service.list('ada')).schedules;
    expect(schedule).toMatchObject({ approvedLeft: 12, repeat: 'monthly' });
  });

  it('refuses a run that comes back changed or with one signature', async () => {
    const created = await create('once');
    const [run] = created.runs;
    await expect(
      service.approve('ada', created.scheduleId, [
        {
          runId: run.id,
          signedTxBase64: sign(run.unsignedTxBase64, [primary]),
        },
      ]),
    ).rejects.toMatchObject({ response: { code: 'INTENT_MISMATCH' } });

    const other = (await create('once')).runs[0];
    await expect(
      service.approve('ada', created.scheduleId, [
        { runId: run.id, signedTxBase64: sign(other.unsignedTxBase64) },
      ]),
    ).rejects.toMatchObject({ response: { code: 'INTENT_MISMATCH' } });
    expect([...chain.nonces.values()].every((n) => n.holder === 'payer')).toBe(
      true,
    );
  });

  it('sends a due run and records it for Activity', async () => {
    const created = await create('once');
    await approveAll(created);
    await service.tick();
    expect(chain.broadcasts).toHaveLength(0);

    await makeDue();
    await service.tick();
    expect(chain.broadcasts).toHaveLength(1);
    expect(await statuses()).toEqual(['sending']);
    expect(await transferCount()).toBe(0);

    await service.tick();
    expect(chain.broadcasts).toHaveLength(1);
    expect(await statuses()).toEqual(['sent']);
    const { rows } = await pool.query<{ intent_id: string; direction: string }>(
      `SELECT intent_id, direction FROM transfers`,
    );
    expect(rows).toEqual([
      { intent_id: `scheduled:${created.runs[0].id}`, direction: 'SEND' },
    ]);
  });

  it('marks a short balance failed, tells the Consumer, and does not retry by itself', async () => {
    chain.result = { kind: 'refused', reason: 'insufficient_balance' };
    chain.fate = 'unlanded';
    await approveAll(await create('once'));
    await makeDue();
    await service.tick();
    await service.tick();

    expect(chain.broadcasts).toHaveLength(1);
    expect((await runs())[0]).toMatchObject({
      status: 'failed',
      failure_reason: 'insufficient_balance',
    });
    expect(pushes.map((p) => p.title)).toEqual([
      'Your payment to Landlord did not go out',
    ]);

    chain.result = { kind: 'broadcast' };
    chain.fate = 'landed';
    const [run] = (await service.list('ada')).schedules[0].runs;
    await expect(service.retry('ada', run.id)).resolves.toEqual({
      status: 'sending',
    });
    await service.tick();
    expect(await statuses()).toEqual(['sent']);
  });

  it('asks to approve again once a key changed, and re-signs those runs', async () => {
    const created = await create('weekly');
    await approveAll(created);
    primary = Keypair.generate();
    await makeDue();
    await service.tick();

    expect(chain.broadcasts).toHaveLength(0);
    expect((await runs()).every((r) => r.status === 'needs_reapproval')).toBe(
      true,
    );
    expect(pushes).toHaveLength(1);

    const again = await service.extend('ada', created.scheduleId);
    expect(again.runs.map((r) => r.sequence)).toEqual(
      created.runs.map((r) => r.sequence),
    );
  });

  it('cancels at once and hands back a close for each nonce the Consumer holds', async () => {
    const created = await create('weekly');
    await approveAll(created);
    chain.nonces.get('nonce-1')!.holder = 'payer';

    const { closes } = await service.cancel('ada', created.scheduleId);
    expect(closes).toHaveLength(11);
    expect((await runs()).every((r) => r.status === 'cancelled')).toBe(true);

    await makeDue();
    await service.tick();
    expect(chain.broadcasts).toHaveLength(0);
  });

  it('asks for more runs when few are left, once', async () => {
    const created = await create('weekly');
    await approveAll(created);
    await pool.query(
      `UPDATE scheduled_transfer_runs SET due_at = now() - interval '1 minute' WHERE sequence < 10`,
    );
    await expect(
      service.extend('ada', created.scheduleId),
    ).rejects.toMatchObject({ response: { code: 'NOT_EXTENDABLE' } });
    expect((await service.get('ada', created.scheduleId)).canApproveMore).toBe(
      false,
    );
    await service.tick();
    await service.tick();
    expect(pushes.map((p) => p.title)).toEqual(['Keep paying Landlord']);
    expect(await service.get('ada', created.scheduleId)).toMatchObject({
      approvedLeft: 2,
      canApproveMore: true,
    });
  });

  it('takes rent back from a used nonce once the fee payer holds it', async () => {
    const created = await create('once');
    await approveAll(created);
    await makeDue();
    await service.tick();
    await service.tick();
    chain.nonces.get('nonce-1')!.holder = 'payer';
    await age(2);
    await service.tick();
    expect(chain.reclaimed).toEqual(['nonce-1']);
  });

  it('sets up one bank schedule however often the phone asks, for its owner only', async () => {
    const ask = (userId: string) =>
      service.createBank(userId, {
        id: '6f1e1c1e-7a52-4a8e-9a39-2b8a4a1f0c11',
        recipientLabel: 'Mum',
        routeId: 'paj-ngn',
        bankCode: '058',
        accountNumber: '0123456789',
        accountName: 'ADA OBI',
        amountMinor: '5000000',
        currency: 'NGN',
        repeat: 'monthly',
        startsAt: inAMinute(),
        timeZone: 'Africa/Lagos',
      });
    const first = await ask('ada');
    await expect(ask('ada')).resolves.toEqual(first);
    expect((await service.list('ada')).schedules).toHaveLength(1);
    expect(await runs()).toHaveLength(3);

    await pool.query(`INSERT INTO users (id) VALUES ('obi')`);
    await pool.query(
      `INSERT INTO smart_accounts (id, user_id) VALUES ('sa-obi', 'obi')`,
    );
    await expect(ask('obi')).rejects.toThrow('Schedule not found');
  });

  it('leaves no bank schedule behind when its first date cannot be saved', async () => {
    await pool.query(
      `ALTER TABLE scheduled_transfer_runs ADD CONSTRAINT no_runs CHECK (false) NOT VALID`,
    );
    try {
      await expect(
        service.createBank('ada', {
          recipientLabel: 'Mum',
          routeId: 'paj-ngn',
          bankCode: '058',
          accountNumber: '0123456789',
          accountName: 'ADA OBI',
          amountMinor: '5000000',
          currency: 'NGN',
          repeat: 'once',
          startsAt: inAMinute(),
          timeZone: 'Africa/Lagos',
        }),
      ).rejects.toThrow();
    } finally {
      await pool.query(
        `ALTER TABLE scheduled_transfer_runs DROP CONSTRAINT no_runs`,
      );
    }
    expect((await service.list('ada')).schedules).toEqual([]);
  });

  it('reminds on the day for a naira send, and marks it missed a day later', async () => {
    const { scheduleId } = await service.createBank('ada', {
      recipientLabel: 'Mum',
      routeId: 'paj-ngn',
      bankCode: '058',
      accountNumber: '0123456789',
      accountName: 'ADA OBI',
      amountMinor: '5000000',
      currency: 'NGN',
      repeat: 'monthly',
      startsAt: inAMinute(),
      timeZone: 'Africa/Lagos',
    });
    expect(await runs()).toHaveLength(3);

    await makeDue();
    await service.tick();
    expect((await runs())[0]).toMatchObject({ status: 'due' });
    expect(pushes.map((p) => p.title)).toEqual([
      'Your bank send to Mum is due today',
    ]);

    const [due] = (await service.get('ada', scheduleId)).runs;
    await service.bankSent('ada', due.id, 'order-1');
    expect(await runs()).toHaveLength(4);

    await pool.query(
      `UPDATE scheduled_transfer_runs SET due_at = now() - interval '25 hours' WHERE sequence = 1`,
    );
    await service.tick();
    await service.tick();
    expect((await runs())[1]).toMatchObject({ status: 'missed' });
  });

  describe('the sponsorship budget', () => {
    it('is taken before any nonce is opened, for a new schedule and for more runs', async () => {
      refuseReserve = true;
      await expect(create('daily')).rejects.toThrow('SEND_RATE_LIMIT');
      expect(chain.opened).toBe(0);
      expect(await runs()).toEqual([]);

      refuseReserve = false;
      const created = await create('weekly');
      await approveAll(created);
      expect(reserved).toEqual([
        expect.objectContaining({ opensAccount: false, nonces: 12 }),
      ]);

      await pool.query(
        `UPDATE scheduled_transfer_runs SET status = 'sent' WHERE sequence < 10`,
      );
      refuseReserve = true;
      await expect(service.extend('ada', created.scheduleId)).rejects.toThrow(
        'SEND_RATE_LIMIT',
      );
      expect(chain.opened).toBe(12);
      refuseReserve = false;
      const more = await service.extend('ada', created.scheduleId);
      expect(more.runs[0].sequence).toBe(12);
      expect(reserved).toHaveLength(2);
      expect(reserved[1]).toMatchObject({ nonces: 12 });
    });

    it('counts only the nonces that have to be opened when approving again', async () => {
      const created = await create('weekly');
      await approveAll(created);
      await pool.query(
        `UPDATE scheduled_transfer_runs SET status = 'needs_reapproval'`,
      );
      chain.nonces.delete('nonce-1');
      chain.nonces.delete('nonce-2');
      await service.extend('ada', created.scheduleId);
      expect(reserved[1]).toMatchObject({ nonces: 2 });
      expect(chain.opened).toBe(14);
    });

    it('opens nothing for a nonce closed after the count was taken', async () => {
      const created = await create('weekly');
      await approveAll(created);
      await pool.query(
        `UPDATE scheduled_transfer_runs SET status = 'needs_reapproval'`,
      );
      onReserve = () => chain.nonces.clear();
      await expect(
        service.extend('ada', created.scheduleId),
      ).rejects.toMatchObject({ response: { code: 'STILL_PREPARING' } });
      expect(reserved[1]).toMatchObject({ nonces: 0 });
      expect(chain.opened).toBe(12);
    });

    it('counts a one-off as the send it is', async () => {
      await create('once');
      expect(reserved).toEqual([
        expect.objectContaining({ opensAccount: false, nonces: 1 }),
      ]);
    });
  });

  describe('a recipient with no token account', () => {
    const instructionCounts = (prepared: { unsignedTxBase64: string }[]) =>
      prepared.map(
        ({ unsignedTxBase64 }) =>
          VersionedTransaction.deserialize(
            Buffer.from(unsignedTxBase64, 'base64'),
          ).message.compiledInstructions.length,
      );

    it('is opened one by the first payment, which pays for it, and is never limited', async () => {
      lacksAccount = true;
      refuseOpening = new SendRefusedError('NEW_RECIPIENT_LIMIT', 'Too many');
      await expect(
        service.quote({
          mint: USDC,
          amountRaw: '100000000',
          toAddress: recipient,
        }),
      ).resolves.toEqual({ feeRaw: '500000', openingFeeRaw: '100000' });

      const created = await create('weekly');
      expect(reserved[0]).toMatchObject({ opensAccount: true, feePaid: true });
      expect(created.runs.map((r) => r.openingFeeRaw)).toEqual([
        '100000',
        ...Array<null>(11).fill(null),
      ]);
      expect(instructionCounts(created.runs)).toEqual([
        2,
        ...Array<number>(11).fill(1),
      ]);
      const plain = Number(spendFees[0]);
      expect(Number(spendFees[1])).toBe(plain + 100_000);

      await approveAll(created);
      chain.recipientClosed = true;
      await makeDue(0);
      await service.tick();
      expect(chain.broadcasts).toHaveLength(1);
      expect(chain.accountsOpened).toBe(0);
    });

    it('shows its fee in Activity as a fee, and other money sent there as a send', async () => {
      const wallet = Keypair.generate().publicKey.toBase58();
      const created = await create('once');
      await approveAll(created);
      await pool.query(`UPDATE scheduled_transfer_runs SET signature = 'paid'`);
      await pool.query(
        `INSERT INTO transfers (id, smart_account_id, signature, direction, mint, amount_raw, from_address, to_address, status)
         SELECT v.sig, (SELECT smart_account_id FROM scheduled_transfers LIMIT 1), v.sig, 'SEND', $1, '1350000', $2, $3, 'CONFIRMED'
         FROM (VALUES ('paid'), ('other')) v(sig)`,
        [USDC, vault, wallet],
      );
      const activity = Object.assign(
        Object.create(TransferService.prototype) as {
          feesAmong(
            account: string,
            signatures: string[],
          ): Promise<Map<string, string>>;
        },
        {
          db: { client: drizzle(pool, { schema }) },
          spends: { feePayer: wallet },
        },
      );
      const { rows } = await pool.query<{ id: string }>(
        'SELECT smart_account_id AS id FROM scheduled_transfers LIMIT 1',
      );
      await expect(
        activity.feesAmong(rows[0].id, ['paid', 'other']),
      ).resolves.toEqual(new Map([['paid', '1350000']]));

      await pool.query(
        `INSERT INTO transfers (id, smart_account_id, signature, direction, mint, amount_raw, from_address, to_address, status)
         SELECT 'person', smart_account_id, 'other', 'SEND', $1, '9000000', $2, $3, 'CONFIRMED'
         FROM scheduled_transfers LIMIT 1`,
        [USDC, vault, recipient],
      );
      await expect(activity.feesAmong(rows[0].id, ['other'])).resolves.toEqual(
        new Map([['other', '1350000']]),
      );
    });

    it('costs nothing more when there is one already', async () => {
      const created = await create('daily');
      expect(created.runs.every((r) => r.openingFeeRaw === null)).toBe(true);
      expect(new Set(instructionCounts(created.runs))).toEqual(new Set([1]));
    });

    it('is opened one again, counted every time, when they closed it later', async () => {
      const created = await create('daily');
      await approveAll(created);
      chain.recipientClosed = true;
      await makeDue(0);
      await makeDue(1);
      await service.tick();
      expect(chain.broadcasts).toHaveLength(2);
      expect(chain.accountsOpened).toBe(2);
      expect(new Set(openings.map((o) => o.intentId)).size).toBe(2);
      expect(openings[0].setupIntentId).toBe(`scheduled:${created.scheduleId}`);
    });

    it('past what Prydd covers, is approved again with the fee in it', async () => {
      const created = await create('daily');
      await approveAll(created);
      chain.recipientClosed = true;
      chain.fate = 'unlanded';
      refuseOpening = new SendRefusedError('NEW_RECIPIENT_LIMIT', 'Too many');
      await makeDue(1);
      await service.tick();
      expect(chain.broadcasts).toEqual([]);
      expect((await runs())[1]).toMatchObject({
        status: 'needs_reapproval',
        signature: null,
      });
      expect(pushes[0].body).toMatch(/Approve it again/);

      lacksAccount = true;
      const again = await service.extend('ada', created.scheduleId);
      expect(again.runs.map((r) => r.openingFeeRaw)).toEqual(['100000']);
    });
  });

  describe('preparing', () => {
    it('knows every nonce it paid for when opening them stops part-way', async () => {
      chain.opensBefore = 5;
      await expect(create('weekly')).rejects.toThrow('blockhash expired');
      expect((await runs()).every((r) => r.nonce_address)).toBe(true);
      expect((await service.list('ada')).schedules).toEqual([]);

      await age(61);
      await service.tick();
      await age(2);
      await service.tick();
      expect(chain.reclaimed).toHaveLength(5);
      expect(chain.nonces.size).toBe(0);
    });

    it('lets one preparation finish before another starts, and resumes one that died', async () => {
      const created = await create('weekly');
      await approveAll(created);
      await pool.query(
        `UPDATE scheduled_transfer_runs SET status = 'sent' WHERE sequence < 11`,
      );
      chain.opensBefore = 4;
      await expect(service.extend('ada', created.scheduleId)).rejects.toThrow(
        'blockhash expired',
      );
      chain.opensBefore = Infinity;
      await expect(
        service.extend('ada', created.scheduleId),
      ).rejects.toMatchObject({ response: { code: 'STILL_PREPARING' } });

      await age(4);
      const resumed = await service.extend('ada', created.scheduleId);
      expect(resumed.runs.map((r) => r.sequence)).toEqual(
        Array.from({ length: 12 }, (_, i) => 12 + i),
      );
      // Four of the first attempt's nonces were open and are used again.
      expect(chain.opened).toBe(12 + 12 + 8);
    });

    it('brings back the runs already prepared when it resumes', async () => {
      const created = await create('weekly');
      await approveAll(created);
      await pool.query(
        `UPDATE scheduled_transfer_runs SET status = 'sent' WHERE sequence < 11`,
      );
      let compiles = 0;
      const compile = chain.compileOnNonce.bind(
        chain,
      ) as FakeChain['compileOnNonce'];
      chain.compileOnNonce = (params) => {
        if (++compiles > 3) throw new Error('rpc is down');
        return compile(params);
      };
      await expect(service.extend('ada', created.scheduleId)).rejects.toThrow(
        'rpc is down',
      );
      chain.compileOnNonce = compile;

      await age(4);
      const resumed = await service.extend('ada', created.scheduleId);
      expect(resumed.runs.map((r) => r.sequence)).toEqual(
        Array.from({ length: 12 }, (_, i) => 12 + i),
      );
      expect(chain.opened).toBe(12 + 12);
    });

    it('does not end a one-off that is still being prepared or approved', async () => {
      const created = await create('once');
      await service.tick();
      await pool.query(
        `INSERT INTO scheduled_transfers (id, user_id, smart_account_id, rail, recipient_label, repeat, starts_at, time_zone)
         VALUES ('empty', 'ada', 'sa-ada', 'wallet', 'x', 'once', now(), 'UTC')`,
      );
      await service.tick();
      expect((await service.get('ada', created.scheduleId)).status).toBe(
        'active',
      );
      expect((await service.get('ada', 'empty')).status).toBe('active');

      await approveAll(created);
      await makeDue();
      await service.tick();
      await service.tick();
      expect(await statuses()).toEqual(['sent']);
      expect((await service.get('ada', created.scheduleId)).status).toBe(
        'ended',
      );
    });

    it('offers the same dates again after more payments were prepared and never signed', async () => {
      const created = await create('weekly');
      await approveAll(created);
      await pool.query(
        `UPDATE scheduled_transfer_runs SET status = 'sent' WHERE sequence < 11`,
      );
      const first = await service.extend('ada', created.scheduleId);
      await age(61);
      await service.tick();
      expect((await statuses()).slice(12)).toEqual(Array(12).fill('cancelled'));
      expect(
        (await service.get('ada', created.scheduleId)).runs.some(
          (r) => r.status === 'cancelled',
        ),
      ).toBe(false);

      const again = await service.extend('ada', created.scheduleId);
      expect(again.runs.map((r) => r.sequence)).toEqual(
        first.runs.map((r) => r.sequence),
      );
      await expect(
        service.approve('ada', created.scheduleId, signAll(again.runs)),
      ).resolves.toEqual({ approved: 12 });
      // The rent of the first set came back.
      expect(chain.reclaimed).toHaveLength(12);
    });

    it('does not pay dates that passed with nothing approved for them', async () => {
      const created = await create('daily');
      await approveAll(created);
      await pool.query(`UPDATE scheduled_transfer_runs SET status = 'sent'`);
      await pool.query(
        `UPDATE scheduled_transfers SET starts_at = starts_at - interval '33 days'`,
      );
      const more = await service.extend('ada', created.scheduleId);
      expect(more.runs[0].sequence).toBe(33);
      expect(new Date(more.runs[0].dueAt).getTime()).toBeGreaterThan(
        Date.now(),
      );
    });

    it('keeps runs waiting for a second approval when that one is abandoned too', async () => {
      const created = await create('weekly');
      await approveAll(created);
      // Prepared long ago, which must not make the new preparation look old.
      await pool.query(
        `UPDATE scheduled_transfer_runs SET created_at = now() - interval '20 days'`,
      );
      primary = Keypair.generate();
      await makeDue();
      await service.tick();
      const again = await service.extend('ada', created.scheduleId);
      await service.tick();
      expect(await statuses()).toEqual(Array(12).fill('awaiting_approval'));

      await age(61);
      await service.tick();
      expect(await statuses()).toEqual(Array(12).fill('needs_reapproval'));
      expect(again.runs).toHaveLength(12);
      expect(
        (await service.extend('ada', created.scheduleId)).runs,
      ).toHaveLength(12);
    });
  });

  describe('approving', () => {
    it('keeps what was signed when the hand-over stops part-way, and finishes it', async () => {
      const created = await create('weekly');
      chain.handsOver = 7;
      await expect(approveAll(created)).resolves.toEqual({ approved: 12 });
      expect((await statuses()).filter((s) => s === 'approved')).toHaveLength(
        7,
      );
      expect(await service.get('ada', created.scheduleId)).toMatchObject({
        approvedLeft: 12,
      });

      chain.handsOver = Infinity;
      await age(2);
      await service.tick();
      expect(await statuses()).toEqual(Array(12).fill('approved'));
    });

    it('does not send a run whose nonce was not handed over yet', async () => {
      chain.handsOver = 0;
      await approveAll(await create('once'));
      await makeDue();
      await service.tick();
      expect(chain.broadcasts).toHaveLength(0);
      expect(await statuses()).toEqual(['approving']);
    });

    it('answers the same approval twice without signing anyone up twice', async () => {
      const created = await create('once');
      await approveAll(created);
      await expect(approveAll(created)).resolves.toEqual({ approved: 1 });
      await makeDue();
      await service.tick();
      await service.tick();
      expect(chain.broadcasts).toHaveLength(1);
    });

    it('refuses an approval that arrives after the schedule was cancelled', async () => {
      const created = await create('once');
      await service.cancel('ada', created.scheduleId);
      await expect(approveAll(created)).rejects.toMatchObject({
        response: { code: 'SCHEDULE_NOT_ACTIVE' },
      });
    });
  });

  describe('a broadcast', () => {
    const due = async () => {
      const created = await create('once');
      await approveAll(created);
      await makeDue();
      return created;
    };

    it('is repeated, not trusted, until the chain has seen it', async () => {
      await due();
      chain.fate = 'unlanded';
      await service.tick();
      await service.tick();
      expect(chain.broadcasts).toHaveLength(1);

      await age(1);
      await service.tick();
      expect(chain.broadcasts).toHaveLength(2);
      expect(new Set(chain.broadcasts).size).toBe(1);
      expect(await statuses()).toEqual(['sending']);

      chain.fate = 'landed';
      await service.tick();
      expect(await statuses()).toEqual(['sent']);
      expect(await transferCount()).toBe(1);
    });

    it('that failed on chain asks to be approved again, and is not sent', async () => {
      const created = await due();
      await service.tick();
      chain.fate = 'dead';
      await service.tick();
      expect(await statuses()).toEqual(['needs_reapproval']);
      expect(await transferCount()).toBe(0);
      expect(pushes.map((p) => p.title)).toEqual([
        'Your payment to Landlord did not go out',
      ]);
      expect((await service.get('ada', created.scheduleId)).status).toBe(
        'active',
      );

      // On the nonce it already had, so the two can never both land.
      const again = await service.extend('ada', created.scheduleId);
      expect(chain.opened).toBe(1);
      await service.approve('ada', created.scheduleId, signAll(again.runs));
      chain.fate = 'landed';
      await makeDue();
      await service.tick();
      await service.tick();
      expect(await statuses()).toEqual(['sent']);
    });

    it('whose answer was lost is asked about rather than called a failure', async () => {
      await due();
      chain.onBroadcast = () => Promise.reject(new Error('socket hang up'));
      await service.tick();
      expect(await statuses()).toEqual(['sending']);
      expect((await runs())[0].signature).toMatch(/^sig-/);
      await service.tick();
      expect(await statuses()).toEqual(['sent']);
      expect(chain.broadcasts).toHaveLength(1);
    });

    it('refused because it had already landed is sent', async () => {
      await due();
      chain.result = { kind: 'refused', reason: 'refused' };
      await service.tick();
      expect(await statuses()).toEqual(['sent']);
      expect(pushes).toEqual([]);
    });

    it('is left to the chain when the keys change under it', async () => {
      const created = await create('weekly');
      await approveAll(created);
      await makeDue(0);
      chain.fate = 'landing';
      await service.tick();
      primary = Keypair.generate();
      await makeDue(1);
      await service.tick();
      expect((await statuses()).slice(0, 2)).toEqual([
        'sending',
        'needs_reapproval',
      ]);
      chain.fate = 'landed';
      await service.tick();
      expect((await statuses())[0]).toBe('sent');
    });

    it('that landed while its keys changed is not paid a second time', async () => {
      const created = await create('weekly');
      await approveAll(created);
      await makeDue(0);
      chain.fate = 'unlanded';
      await service.tick();
      primary = Keypair.generate();
      await age(1);
      await service.tick();
      expect(await statuses()).toEqual(Array(12).fill('needs_reapproval'));

      chain.fate = 'landed';
      const again = await service.extend('ada', created.scheduleId);
      expect(again.runs.map((r) => r.sequence)).toEqual(
        Array.from({ length: 11 }, (_, i) => i + 1),
      );
      expect((await statuses())[0]).toBe('sent');
    });

    it('claimed by a pass that died goes back in the queue', async () => {
      await due();
      await pool.query(`UPDATE scheduled_transfer_runs SET status = 'sending'`);
      await age(6);
      await service.tick();
      expect(chain.broadcasts).toHaveLength(1);
    });
  });

  describe('cancelling', () => {
    it('covers a run that failed, and refuses to send it afterwards', async () => {
      chain.result = { kind: 'refused', reason: 'insufficient_balance' };
      chain.fate = 'unlanded';
      const created = await create('once');
      await approveAll(created);
      await makeDue();
      await service.tick();
      expect(await statuses()).toEqual(['failed']);

      const { closes } = await service.cancel('ada', created.scheduleId);
      expect(closes).toEqual([
        { runId: created.runs[0].id, unsignedTxBase64: 'close:nonce-1' },
      ]);
      await expect(
        service.retry('ada', created.runs[0].id),
      ).rejects.toMatchObject({ response: { code: 'SCHEDULE_NOT_ACTIVE' } });
      expect(chain.broadcasts).toHaveLength(1);
    });

    it('returns the closes again until each is confirmed', async () => {
      const created = await create('once');
      await approveAll(created);
      const close = () => {
        const tx = new VersionedTransaction(
          new TransactionMessage({
            payerKey: new PublicKey(chain.feePayer),
            recentBlockhash: Keypair.generate().publicKey.toBase58(),
            instructions: [
              SystemProgram.nonceWithdraw({
                noncePubkey: nonce,
                authorizedPubkey: primary.publicKey,
                toPubkey: new PublicKey(chain.feePayer),
                lamports: 1,
              }),
            ],
          }).compileToV0Message(),
        );
        return Buffer.from(tx.serialize()).toString('base64');
      };
      const nonce = Keypair.generate().publicKey;
      chain.nonces.set(nonce.toBase58(), {
        holder: 'primary',
        value: nonce.toBase58(),
      });
      await pool.query(
        `UPDATE scheduled_transfer_runs SET nonce_address = $1`,
        [nonce.toBase58()],
      );

      const cancel = () => service.cancel('ada', created.scheduleId);
      const confirm = () =>
        service.confirmCancel('ada', created.scheduleId, [
          { runId: created.runs[0].id, signedTxBase64: close() },
        ]);
      expect((await cancel()).closes).toHaveLength(1);
      chain.closes = false;
      await expect(confirm()).resolves.toEqual({ closed: 0 });
      expect((await cancel()).closes).toHaveLength(1);
      chain.closes = true;
      await expect(confirm()).resolves.toEqual({ closed: 1 });
      expect((await cancel()).closes).toEqual([]);
    });

    it('refuses a close addressed to any other program', () => {
      const nonce = Keypair.generate().publicKey;
      const feePayer = new PublicKey(chain.feePayer);
      const withdraw = SystemProgram.nonceWithdraw({
        noncePubkey: nonce,
        authorizedPubkey: primary.publicKey,
        toPubkey: feePayer,
        lamports: 1,
      });
      const encode = (programId: PublicKey) =>
        Buffer.from(
          new VersionedTransaction(
            new TransactionMessage({
              payerKey: feePayer,
              recentBlockhash: Keypair.generate().publicKey.toBase58(),
              instructions: [
                new TransactionInstruction({ ...withdraw, programId }),
              ],
            }).compileToV0Message(),
          ).serialize(),
        ).toString('base64');
      const check = (programId: PublicKey) => () =>
        assertIsClose(encode(programId), nonce.toBase58(), chain.feePayer);
      expect(check(SystemProgram.programId)).not.toThrow();
      expect(check(Keypair.generate().publicKey)).toThrow('not a close');
    });

    it('stops a claimed run before it is broadcast', async () => {
      const created = await create('once');
      await approveAll(created);
      await makeDue();
      chain.beforeComplete = async () => {
        await service.cancel('ada', created.scheduleId);
      };
      await service.tick();
      expect(chain.broadcasts).toHaveLength(0);
      expect(await statuses()).toEqual(['cancelled']);
    });

    it('lets the chain decide a run already on its way', async () => {
      const created = await create('once');
      await approveAll(created);
      await makeDue();
      chain.fate = 'unlanded';
      await service.tick();
      const { closes } = await service.cancel('ada', created.scheduleId);
      expect(closes).toHaveLength(1);
      expect(await statuses()).toEqual(['sending']);

      await age(1);
      await service.tick();
      expect(chain.broadcasts).toHaveLength(1);
      await age(6);
      await service.tick();
      expect(await statuses()).toEqual(['cancelled']);

      // It landed after all, so that is what is shown.
      chain.fate = 'landed';
      await age(2);
      await service.tick();
      expect(await statuses()).toEqual(['sent']);
    });

    it('closes the nonce of a signed run that was never handed over', async () => {
      chain.handsOver = 0;
      const created = await create('once');
      await approveAll(created);
      await expect(service.cancel('ada', created.scheduleId)).resolves.toEqual({
        closes: [],
        settled: true,
      });
      expect(chain.reclaimed).toEqual(['nonce-1']);
    });

    it('is not final while a hand-over is still on its way', async () => {
      chain.handsOver = 0;
      const created = await create('once');
      await approveAll(created);
      const reclaim = jest
        .spyOn(chain, 'reclaim')
        .mockRejectedValue(new Error('the nonce moved'));
      const cancel = () => service.cancel('ada', created.scheduleId);
      await expect(cancel()).resolves.toEqual({ closes: [], settled: false });

      reclaim.mockRestore();
      chain.nonces.get('nonce-1')!.holder = 'primary';
      await expect(cancel()).resolves.toMatchObject({
        closes: [{ unsignedTxBase64: 'close:nonce-1' }],
        settled: true,
      });
    });

    it('leaves a finished schedule finished', async () => {
      const created = await create('once');
      await approveAll(created);
      await makeDue();
      await service.tick();
      await service.tick();
      await expect(service.cancel('ada', created.scheduleId)).resolves.toEqual({
        closes: [],
        settled: true,
      });
      expect((await service.get('ada', created.scheduleId)).status).toBe(
        'ended',
      );
    });
  });

  describe('holding a send', () => {
    const hold = (delaySeconds = 3_600) =>
      service.hold('ada', {
        toAddress: recipient,
        recipientLabel: 'Tolu',
        mint: USDC,
        amountRaw: '600000000',
        delaySeconds,
      });
    const waitOf = (created: Awaited<ReturnType<typeof hold>>) =>
      Math.round((Date.parse(created.runs[0].dueAt) - Date.now()) / 1000);

    it('waits, says so, then goes out free of charge', async () => {
      const created = await hold(300);
      expect(created.feeRaw).toBe('0');
      expect(created.runs).toHaveLength(1);
      expect(waitOf(created)).toBeCloseTo(300, -1);
      await approveAll(created);
      expect(pushes).toEqual([]);
      expect(heldPushes).toEqual([
        {
          title: 'Your payment to Tolu is waiting',
          body: 'It goes out in 5 minutes. If this was not you, open Prydd and cancel.',
          scheduleId: created.scheduleId,
        },
      ]);
      expect((await service.get('ada', created.scheduleId)).held).toBe(true);

      await service.tick();
      expect(chain.broadcasts).toHaveLength(0);
      await makeDue();
      await service.tick();
      await service.tick();
      expect(await statuses()).toEqual(['sent']);
    });

    it('is listed apart from scheduled transfers until a while after it went', async () => {
      const ids = async () =>
        (await service.held('ada')).payments.map((p) => p.id);
      const created = await hold(300);
      expect(await ids()).toEqual([]);
      await approveAll(created);
      expect(await ids()).toEqual([created.scheduleId]);
      expect((await service.list('ada')).schedules).toEqual([]);

      await makeDue();
      await service.tick();
      await service.tick();
      expect((await service.held('ada')).payments).toMatchObject([
        { status: 'ended', runs: [{ status: 'sent' }] },
      ]);
      await pool.query(
        `UPDATE scheduled_transfers SET starts_at = now() - interval '11 minutes'`,
      );
      expect(await ids()).toEqual([]);
      expect((await service.held('obi')).payments).toEqual([]);
    });

    it('goes out when the wait ends, without waiting for the job', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'Date'] });
      try {
        const settled = async (status: string) => {
          for (let i = 0; i < 200; i++) {
            if ((await statuses())[0] === status) return;
            await new Promise((resolve) => setImmediate(resolve));
          }
          throw new Error(`never ${status}`);
        };
        await approveAll(await hold(300));
        jest.advanceTimersByTime(299_000);
        expect(await statuses()).toEqual(['approved']);
        await makeDue();
        jest.advanceTimersByTime(1_000);
        await settled('sending');
        for (let i = 0; i < 20 && (await statuses())[0] !== 'sent'; i++) {
          jest.advanceTimersByTime(2_000);
          await new Promise((resolve) => setImmediate(resolve));
        }
        expect(await statuses()).toEqual(['sent']);
        expect(chain.broadcasts).toHaveLength(1);
        await service.tick();
        expect(chain.broadcasts).toHaveLength(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it('does not go early on the timer of an approval it has since replaced', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'Date'] });
      try {
        await approveAll(await hold(300));
        await pool.query(
          `UPDATE scheduled_transfer_runs SET due_at = now() + interval '4 minutes'`,
        );
        jest.advanceTimersByTime(300_000);
        await new Promise((resolve) =>
          jest
            .requireActual<typeof import('timers')>('timers')
            .setTimeout(resolve, 200),
        );
        expect(await statuses()).toEqual(['approved']);
        expect(chain.broadcasts).toHaveLength(0);
      } finally {
        jest.useRealTimers();
      }
    });

    it('takes the new recipient fee out of the amount once the free ones are used', async () => {
      lacksAccount = true;
      const request = {
        toAddress: recipient,
        recipientLabel: 'Tolu',
        mint: USDC,
        amountRaw: '600000000',
        delaySeconds: 300,
        openingFeeRaw: '100000',
      };
      const free = await service.hold('ada', request);
      expect(free.runs[0].openingFeeRaw).toBeNull();
      expect(reserved.at(-1)).toMatchObject({
        opensAccount: true,
        feePaid: false,
      });

      freeRecipientsUsed = true;
      const paid = await service.hold('ada', request);
      expect(paid.runs[0].openingFeeRaw).toBe('100000');
      expect(reserved.at(-1)).toMatchObject({ feePaid: true });
      expect(spendFees.at(-1)).toBe('100000');
      expect((await service.get('ada', paid.scheduleId)).amountRaw).toBe(
        '599900000',
      );
      await expect(
        service.hold('ada', { ...request, amountRaw: '100000' }),
      ).rejects.toThrow('more than $0.10');
    });

    it('takes no fee in a token nobody vouches for', async () => {
      lacksAccount = true;
      freeRecipientsUsed = true;
      tokenTrust = 'unverified';
      const held = await service.hold('ada', {
        toAddress: recipient,
        recipientLabel: 'Tolu',
        mint: USDC,
        amountRaw: '600000000',
        delaySeconds: 300,
        openingFeeRaw: '100000',
      });
      expect(held.runs[0].openingFeeRaw).toBeNull();
      expect(reserved.at(-1)).toMatchObject({
        opensAccount: true,
        feePaid: false,
      });
    });

    it('counts the wait from the approval, however late that comes', async () => {
      const created = await hold();
      await makeDue();
      await approveAll(created);
      const { startsAt, runs } = await service.get('ada', created.scheduleId);
      const wait = (Date.parse(runs[0].dueAt) - Date.now()) / 1000;
      expect(wait).toBeCloseTo(3_600, -1);
      expect(startsAt).toBe(runs[0].dueAt);
      await service.tick();
      expect(chain.broadcasts).toHaveLength(0);
    });

    it('can be stopped before it goes', async () => {
      const created = await hold();
      await approveAll(created);
      const { closes } = await service.cancel('ada', created.scheduleId);
      expect(closes).toHaveLength(1);

      await makeDue();
      await service.tick();
      expect(chain.broadcasts).toHaveLength(0);
    });

    it('never waits less than the time lock', async () => {
      lockSeconds = 1_800;
      const created = await hold(300);
      expect(waitOf(created)).toBeCloseTo(1_800, -1);
      expect(reserved.at(-1)).toMatchObject({
        leaving: { usdValue: '600.000000', waitMs: 1_800_000 },
      });
    });
  });

  it('moves what a late approval left too soon, and nothing later', async () => {
    const created = await create('daily');
    lockSeconds = 86_400;
    const before = created.runs.map((r) => Date.parse(r.dueAt));
    await approveAll(created);
    const soon = before.filter((at) => at < Date.now() + 86_400_000).length;
    expect(soon).toBeGreaterThan(0);
    expect(leavingSoon).toEqual([{ fresh: 1_000 * soon, committed: 0 }]);
    const { runs: after, startsAt } = await service.get(
      'ada',
      created.scheduleId,
    );
    const due = after.map((r) => Date.parse(r.dueAt));
    for (const at of due.slice(0, soon))
      expect((at - Date.now()) / 1000).toBeCloseTo(86_400, -1);
    expect(due.slice(soon)).toEqual(before.slice(soon));
    expect(Date.parse(startsAt)).toBeLessThan(Date.now() + 120_000);
    expect(pushes.map((p) => p.title)).toEqual([
      'Your payment to Landlord is waiting',
    ]);

    // Approving again changes nothing: the wait is not started over.
    await approveAll(created);
    expect(leavingSoon).toHaveLength(1);
  });

  it('tells the limits what earlier approvals of the same schedule already send', async () => {
    const created = await create('daily');
    await pool.query(
      `UPDATE scheduled_transfer_runs SET due_at = now() + interval '1 hour' WHERE sequence < 2`,
    );
    const [first, second] = created.runs;
    const approveOne = (run: typeof first) =>
      service.approve('ada', created.scheduleId, [
        { runId: run.id, signedTxBase64: sign(run.unsignedTxBase64) },
      ]);
    await approveOne(first);
    lockSeconds = 21_600;
    await approveOne(second);
    expect(leavingSoon).toEqual([{ fresh: 1_000, committed: 1_000 }]);
  });

  it('makes a failed payment sent again wait out what is left of the time lock', async () => {
    chain.result = { kind: 'refused', reason: 'insufficient_balance' };
    chain.fate = 'unlanded';
    const created = await create('daily');
    await pool.query(
      `UPDATE scheduled_transfer_runs SET due_at = now() - interval '1 minute' WHERE sequence = 0`,
    );
    const [first] = created.runs;
    await service.approve('ada', created.scheduleId, [
      { runId: first.id, signedTxBase64: sign(first.unsignedTxBase64) },
    ]);
    await service.tick();
    expect((await statuses())[0]).toBe('failed');
    const approvedAgo = (hours: number) =>
      pool.query(
        `UPDATE scheduled_transfer_runs SET approved_at = now() - make_interval(hours => $1) WHERE id = $2`,
        [hours, first.id],
      );

    lockSeconds = 86_400;
    chain.result = { kind: 'broadcast' };
    await approvedAgo(20);
    pushes.length = 0;
    await expect(service.retry('ada', first.id)).resolves.toEqual({
      status: 'approved',
    });
    expect(leavingSoon).toEqual([{ fresh: 1_000, committed: 0 }]);
    expect(pushes.map((p) => p.title)).toEqual([
      'Your payment to Landlord is waiting',
    ]);
    const { runs: after } = await service.get('ada', created.scheduleId);
    expect((Date.parse(after[0].dueAt) - Date.now()) / 1000).toBeCloseTo(
      4 * 3_600,
      -1,
    );
    await service.tick();
    expect((await statuses())[0]).toBe('approved');

    await pool.query(
      `UPDATE scheduled_transfer_runs SET status = 'failed' WHERE id = $1`,
      [first.id],
    );
    await approvedAgo(25);
    await expect(service.retry('ada', first.id)).resolves.toEqual({
      status: 'sending',
    });
  });

  it('shows a payment being sent again to an approval that comes at the same moment', async () => {
    const created = await create('daily');
    await pool.query(
      `UPDATE scheduled_transfer_runs SET due_at = now() + interval '1 hour' WHERE sequence < 2`,
    );
    const [first, second] = created.runs;
    const approveOne = (run: typeof first) =>
      service.approve('ada', created.scheduleId, [
        { runId: run.id, signedTxBase64: sign(run.unsignedTxBase64) },
      ]);
    await approveOne(first);
    await pool.query(
      `UPDATE scheduled_transfer_runs SET status = 'failed', signature = NULL, due_at = now(), approved_at = now() - interval '25 hours' WHERE id = $1`,
      [first.id],
    );
    lockSeconds = 86_400;
    let approval: Promise<unknown> | undefined;
    whileCounting = async () => {
      approval = approveOne(second);
      for (let queued = 0; queued === 0; ) {
        const { rows } = await pool.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        queued = rows[0].n;
      }
    };
    await service.retry('ada', first.id);
    await approval;
    expect(leavingSoon).toEqual([
      { fresh: 0, committed: 0 },
      { fresh: 1_000, committed: 1_000 },
    ]);
  });

  it('leaves a schedule alone that already starts later than the wait', async () => {
    const created = await create('once');
    await pool.query(
      `UPDATE scheduled_transfer_runs SET due_at = now() + interval '3 days'`,
    );
    lockSeconds = 86_400;
    await approveAll(created);
    expect(leavingSoon).toEqual([{ fresh: 0, committed: 0 }]);
    expect(pushes).toEqual([]);
  });

  it('tells the limits how soon a schedule starts paying', async () => {
    await create('once');
    const { leaving } = reserved.at(-1) as unknown as {
      leaving: { usdValue: string; waitMs: number };
    };
    expect(leaving.usdValue).toBe('1000.000000');
    expect(leaving.waitMs).toBeLessThanOrEqual(60_000);
  });

  it('tells the job when it is next needed', async () => {
    await expect(service.tick()).resolves.toEqual({
      acted: false,
      nextDueAt: null,
    });
    const created = await create('once');
    await approveAll(created);
    const [run] = created.runs;
    await expect(service.tick()).resolves.toEqual({
      acted: false,
      nextDueAt: new Date(run.dueAt),
    });

    await makeDue();
    chain.fate = 'landing';
    const sending = await service.tick();
    expect(sending.acted).toBe(true);
    expect(sending.nextDueAt!.getTime()).toBeLessThanOrEqual(Date.now());

    chain.fate = 'landed';
    await expect(service.tick()).resolves.toEqual({
      acted: true,
      nextDueAt: null,
    });
  });

  it('reopens a one-off bank send whose payout came back, and takes the next one', async () => {
    const { scheduleId } = await service.createBank('ada', {
      recipientLabel: 'Mum',
      routeId: 'paj-ngn',
      bankCode: '058',
      accountNumber: '0123456789',
      accountName: 'ADA OBI',
      amountMinor: '5000000',
      currency: 'NGN',
      repeat: 'once',
      startsAt: inAMinute(),
      timeZone: 'Africa/Lagos',
    });
    const order = (id: string) =>
      pool.query(
        `INSERT INTO fiat_orders VALUES ($1, 'ada', '{"status":"processing"}')`,
        [id],
      );
    await makeDue();
    await service.tick();
    const [run] = (await service.get('ada', scheduleId)).runs;
    await order('order-1');
    await service.bankSent('ada', run.id, 'order-1');
    await service.tick();
    expect((await service.get('ada', scheduleId)).status).toBe('ended');

    await pool.query(
      `UPDATE fiat_orders SET payload = '{"status":"return_pending"}'`,
    );
    expect(await service.get('ada', scheduleId)).toMatchObject({
      status: 'active',
      runs: [{ status: 'failed' }],
    });

    await order('order-2');
    await service.bankSent('ada', run.id, 'order-2');
    await service.tick();
    expect(await service.get('ada', scheduleId)).toMatchObject({
      status: 'ended',
      runs: [{ status: 'sent' }],
    });
  });

  it('counts a bank send that finished after its day as sent', async () => {
    const { scheduleId } = await service.createBank('ada', {
      recipientLabel: 'Mum',
      routeId: 'paj-ngn',
      bankCode: '058',
      accountNumber: '0123456789',
      accountName: 'ADA OBI',
      amountMinor: '5000000',
      currency: 'NGN',
      repeat: 'once',
      startsAt: inAMinute(),
      timeZone: 'Africa/Lagos',
    });
    const [run] = (await service.get('ada', scheduleId)).runs;
    await pool.query(`UPDATE scheduled_transfer_runs SET status = 'missed'`);
    await service.bankSent('ada', run.id, 'order-1');
    await service.bankSent('ada', run.id, 'order-1');
    expect(await statuses()).toEqual(['sent']);
    await expect(
      service.bankSent('ada', run.id, 'order-2'),
    ).rejects.toMatchObject({ response: { code: 'RUN_NOT_DUE' } });
  });
});
