import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  Keypair,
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
import type { SendLimitsService } from '../transfer/send-limits';
import type {
  OpenedNonce,
  ScheduledChain,
  SendOutcome,
} from './scheduled.interface';
import { ScheduledTransfersService } from './scheduled.service';

const url = process.env.FIAT_PG_TEST_DATABASE_URL;
const describePg = url ? describe : describe.skip;

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

class FakeChain implements ScheduledChain {
  readonly feePayer = Keypair.generate().publicKey.toBase58();
  opened = 0;
  handedOver: string[] = [];
  reclaimable = new Set<string>();
  reclaimed: string[] = [];
  sends: string[] = [];
  outcome: SendOutcome = { kind: 'sent', signature: 'sig' };

  openNonces(count: number): Promise<OpenedNonce[]> {
    return Promise.resolve(
      Array.from({ length: count }, () => ({
        address: `nonce-${++this.opened}`,
        value: Keypair.generate().publicKey.toBase58(),
      })),
    );
  }

  handOver(nonces: string[]): Promise<void> {
    this.handedOver.push(...nonces);
    return Promise.resolve();
  }

  compileOnNonce(params: {
    instructions: TransactionInstruction[];
    nonce: OpenedNonce;
  }) {
    const message = new TransactionMessage({
      payerKey: Keypair.generate().publicKey,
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
    return Promise.resolve({
      unsignedTxBase64: `close:${nonce}`,
      messageBase64: '',
    });
  }

  reclaim(nonce: string): Promise<boolean> {
    if (!this.reclaimable.has(nonce)) return Promise.resolve(false);
    this.reclaimed.push(nonce);
    return Promise.resolve(true);
  }

  send(signedTxBase64: string): Promise<SendOutcome> {
    this.sends.push(signedTxBase64);
    return Promise.resolve(this.outcome);
  }

  ensureFeeAccount(): Promise<void> {
    return Promise.resolve();
  }
}

describePg('ScheduledTransfersService (Postgres)', () => {
  const name = `scheduled_${process.pid}`;
  let pool: Pool;
  let chain: FakeChain;
  let service: ScheduledTransfersService;
  let primary: Keypair;
  let approval: Keypair;
  let pushes: { title: string }[];
  const recipient = Keypair.generate().publicKey.toBase58();
  const vault = Keypair.generate().publicKey.toBase58();

  beforeAll(async () => {
    pool = new Pool({
      connectionString: url,
      options: `-c search_path=${name} -c timezone=UTC`,
    });
    await pool.query(`CREATE SCHEMA ${name}`);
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
    const migration = readFileSync(
      join(__dirname, '../../drizzle/0085_scheduled_transfers.sql'),
      'utf8',
    ).replaceAll('"public".', '');
    for (const statement of migration.split('--> statement-breakpoint'))
      await pool.query(statement);
  });

  afterAll(async () => {
    await pool.query(`DROP SCHEMA ${name} CASCADE`);
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query(
      `TRUNCATE users, smart_accounts, transfers, scheduled_transfers, scheduled_transfer_runs CASCADE`,
    );
    await pool.query(`INSERT INTO users (id) VALUES ('ada')`);
    await pool.query(
      `INSERT INTO smart_accounts (id, user_id) VALUES ('sa-ada', 'ada')`,
    );
    primary = Keypair.generate();
    approval = Keypair.generate();
    pushes = [];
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
      buildInstructions: () =>
        Promise.resolve({
          instructions: [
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
        }),
    } as unknown as SpendService;
    const notifications = {
      notifyScheduled: (_: string, notice: { title: string }) => {
        pushes.push(notice);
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
    const limits = {
      assertAllowed: () => Promise.resolve(),
    } as unknown as SendLimitsService;

    service = new ScheduledTransfersService(
      { client: drizzle(pool, { schema }) } as unknown as DbService,
      chain,
      accounts,
      spends,
      notifications,
      limits,
      prices,
    );
  });

  const inAMinute = () => new Date(Date.now() + 60_000).toISOString();

  const create = (repeat: 'once' | 'weekly' | 'monthly' = 'monthly') =>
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
      await pool.query<{ sequence: number; status: string }>(
        `SELECT sequence, status, failure_reason FROM scheduled_transfer_runs ORDER BY sequence`,
      )
    ).rows;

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
    expect(chain.handedOver).toHaveLength(12);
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
    expect(chain.handedOver).toHaveLength(0);
  });

  it('sends a due run and records it for Activity', async () => {
    const created = await create('once');
    await approveAll(created);
    await service.tick();
    expect(chain.sends).toHaveLength(0);

    await makeDue();
    await service.tick();
    expect(chain.sends).toHaveLength(1);
    expect((await runs())[0]).toMatchObject({ status: 'sent' });
    const { rows } = await pool.query<{ intent_id: string; direction: string }>(
      `SELECT intent_id, direction FROM transfers`,
    );
    expect(rows).toEqual([
      { intent_id: `scheduled:${created.runs[0].id}`, direction: 'SEND' },
    ]);
  });

  it('marks a short balance failed, tells the Consumer, and does not retry by itself', async () => {
    chain.outcome = { kind: 'refused', reason: 'insufficient_balance' };
    await approveAll(await create('once'));
    await makeDue();
    await service.tick();
    await service.tick();

    expect(chain.sends).toHaveLength(1);
    expect((await runs())[0]).toMatchObject({
      status: 'failed',
      failure_reason: 'insufficient_balance',
    });
    expect(pushes.map((p) => p.title)).toEqual([
      'Your payment to Landlord did not go out',
    ]);

    chain.outcome = { kind: 'sent', signature: 'later' };
    const [run] = (await service.list('ada')).schedules[0].runs;
    await expect(service.retry('ada', run.id)).resolves.toEqual({
      status: 'sent',
    });
  });

  it('asks to approve again once a key changed, and re-signs those runs', async () => {
    const created = await create('weekly');
    await approveAll(created);
    primary = Keypair.generate();
    await makeDue();
    await service.tick();

    expect(chain.sends).toHaveLength(0);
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
    chain.reclaimable.add('nonce-1');

    const { closes } = await service.cancel('ada', created.scheduleId);
    expect(closes).toHaveLength(11);
    expect(chain.reclaimed).toEqual(['nonce-1']);
    expect((await runs()).every((r) => r.status === 'cancelled')).toBe(true);

    await makeDue();
    await service.tick();
    expect(chain.sends).toHaveLength(0);
  });

  it('asks for more runs when few are left, once', async () => {
    const created = await create('weekly');
    await approveAll(created);
    await pool.query(
      `UPDATE scheduled_transfer_runs SET due_at = now() - interval '1 minute' WHERE sequence < 10`,
    );
    await service.tick();
    await service.tick();
    expect(pushes.map((p) => p.title)).toEqual(['Keep paying Landlord']);
  });

  it('takes rent back from a used nonce once the fee payer holds it', async () => {
    const created = await create('once');
    await approveAll(created);
    await makeDue();
    await service.tick();
    chain.reclaimable.add('nonce-1');
    await pool.query(
      `UPDATE scheduled_transfer_runs SET updated_at = now() - interval '2 minutes'`,
    );
    await service.tick();
    expect(chain.reclaimed).toEqual(['nonce-1']);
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
});
