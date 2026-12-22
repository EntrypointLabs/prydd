/** Opt-in real PostgreSQL checks; only this test's random schema is touched. */
import type { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { Pool } from 'pg';
import { DbService } from '../db/db.service';
import {
  earnOperations,
  fiatOrders,
  fiatQuotes,
  merchants,
  paymentAttempts,
  paymentIntents,
  smartAccounts,
  squadsAccounts,
  swaps,
  transfers,
  users,
} from '../db/schema';
import { PlusService } from './plus.service';

const DATABASE_URL = process.env.CONSUMER_PG_TEST_DATABASE_URL;
const describePg = DATABASE_URL ? describe : describe.skip;

const DRIZZLE = join(__dirname, '..', '..', 'drizzle');

describePg('Prydd Plus spending, on PostgreSQL', () => {
  const namespace = `plus_test_${randomBytes(6).toString('hex')}`;
  let admin: Pool;
  let db: DbService;
  let service: PlusService;
  let n = 0;

  beforeAll(async () => {
    admin = new Pool({ connectionString: DATABASE_URL });
    await admin.query(`CREATE SCHEMA "${namespace}"`);

    const scoped = new URL(DATABASE_URL!);
    scoped.searchParams.set('options', `-c search_path=${namespace}`);
    const migrate = new Pool({ connectionString: scoped.toString(), max: 1 });
    const journal = JSON.parse(
      readFileSync(join(DRIZZLE, 'meta', '_journal.json'), 'utf8'),
    ) as { entries: { tag: string }[] };
    for (const { tag } of journal.entries) {
      const migration = readFileSync(join(DRIZZLE, `${tag}.sql`), 'utf8');
      for (const statement of migration
        .replaceAll('"public".', `"${namespace}".`)
        .split('--> statement-breakpoint')) {
        if (statement.trim() !== '') await migrate.query(statement);
      }
    }
    await migrate.end();

    db = new DbService({
      getOrThrow: () => scoped.toString(),
      get: () => undefined,
    } as unknown as ConfigService);
    await db.onModuleInit();
    service = new PlusService(db);
  }, 60_000);

  afterAll(async () => {
    await db?.onModuleDestroy();
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS "${namespace}" CASCADE`);
      await admin.end();
    }
  });

  async function consumer() {
    n += 1;
    const [user] = await db.client
      .insert(users)
      .values({ email: `plus-${n}@example.com` })
      .returning({ id: users.id });
    const [account] = await db.client
      .insert(smartAccounts)
      .values({
        userId: user.id,
        walletAddress: `wallet-${n}`,
        providerUserId: `provider-${n}`,
      })
      .returning({ id: smartAccounts.id });
    return { userId: user.id, accountId: account.id };
  }

  const day = (d: number) => new Date(Date.UTC(2026, 11, d, 12));

  /** A bank payout order whose deposit address a sale pays into. */
  async function payoutOrder(userId: string, depositAddress: string) {
    const id = `order-${userId}-${depositAddress}`;
    await db.client
      .insert(fiatQuotes)
      .values({ id: `quote-${id}`, userId, payload: {} as never });
    await db.client.insert(fiatOrders).values({
      id,
      userId,
      quoteId: `quote-${id}`,
      idempotencyKey: id,
      requestHash: id,
      payload: { instructions: { depositAddress } } as never,
    });
    return id;
  }

  async function leg(
    accountId: string,
    signature: string,
    usd: string | null,
    options: {
      direction?: 'SEND' | 'RECEIVE';
      status?: 'CONFIRMED' | 'PENDING' | 'FAILED';
      to?: string;
      at?: Date;
    } = {},
  ) {
    await db.client.insert(transfers).values({
      smartAccountId: accountId,
      signature,
      direction: options.direction ?? 'SEND',
      status: options.status ?? 'CONFIRMED',
      mint: 'usdc',
      amountRaw: String(Math.round(Number(usd ?? 0) * 1e6)),
      fromAddress: 'vault',
      toAddress: options.to ?? `to-${signature}`,
      usdValue: usd,
      confirmedAt: options.at ?? day(1),
    });
  }

  it('counts confirmed sends and dates membership by the one that crossed', async () => {
    const { userId, accountId } = await consumer();
    await leg(accountId, 'a', '60', { at: day(2) });
    expect(await service.status(userId)).toMatchObject({
      member: false,
      spentUsd: 60,
    });

    await leg(accountId, 'b', '45.5', { at: day(5) });
    expect(await service.status(userId)).toEqual({
      member: true,
      spentUsd: 105.5,
      thresholdUsd: 100,
      memberSince: day(5).toISOString(),
    });
  });

  it('leaves out receipts, unconfirmed sends and unpriced ones', async () => {
    const { userId, accountId } = await consumer();
    await leg(accountId, 'in', '500', { direction: 'RECEIVE' });
    await leg(accountId, 'pending', '500', { status: 'PENDING' });
    await leg(accountId, 'failed', '500', { status: 'FAILED' });
    await leg(accountId, 'unpriced', null);
    await leg(accountId, 'real', '12');

    expect((await service.status(userId)).spentUsd).toBe(12);
  });

  it('does not count moving money into Earn or swapping it', async () => {
    const { userId, accountId } = await consumer();
    await leg(accountId, 'earn-deposit', '300');
    await db.client.insert(earnOperations).values({
      signature: 'earn-deposit',
      userId,
      provider: 'kamino',
      mint: 'usdc',
      action: 'deposit',
      status: 'confirmed',
      vault: 'vault',
      messageHash: `hash-${userId}`,
      quote: {},
      blockHeight: 1,
    });
    await leg(accountId, 'swap', '300');
    await db.client.insert(swaps).values({
      userId,
      signature: 'swap',
      inputMint: 'usdc',
      outputMint: 'sol',
      amountInRaw: '300000000',
      amountOutRaw: '2000000000',
    });

    expect((await service.status(userId)).spentUsd).toBe(0);
  });

  it('counts a sale paid to a bank at what reached the bank', async () => {
    const { userId, accountId } = await consumer();
    await leg(accountId, 'sale', '80', { to: 'route' });
    await leg(accountId, 'sale', '79.6', { to: 'bank-deposit' });
    await db.client.insert(swaps).values({
      userId,
      signature: 'sale',
      inputMint: 'sol',
      outputMint: 'usdc',
      amountInRaw: '1000000000',
      amountOutRaw: '79600000',
      payoutOrderId: await payoutOrder(userId, 'bank-deposit'),
    });

    expect((await service.status(userId)).spentUsd).toBe(79.6);
  });

  it('counts only the payout when a large swap pays a small bank order', async () => {
    const { userId, accountId } = await consumer();
    await leg(accountId, 'big-sale', '500', { to: 'route' });
    await leg(accountId, 'big-sale', '20', { to: 'small-deposit' });
    await leg(accountId, 'big-sale', '480', {
      direction: 'RECEIVE',
      to: 'vault',
    });
    await db.client.insert(swaps).values({
      userId,
      signature: 'big-sale',
      inputMint: 'sol',
      outputMint: 'usdc',
      amountInRaw: '6000000000',
      amountOutRaw: '500000000',
      payoutOrderId: await payoutOrder(userId, 'small-deposit'),
    });

    expect((await service.status(userId)).spentUsd).toBe(20);
  });

  it('does not count moving money into their own vault or wallet', async () => {
    const { userId, accountId } = await consumer();
    await db.client.insert(squadsAccounts).values({
      userId,
      settingsSeed: BigInt(n),
      settingsAddress: `settings-${n}`,
      vaultAddress: `vault-${n}`,
      primarySigner: `wallet-${n}`,
      approvalSigner: `approval-${n}`,
      approvalSubOrgId: `sub-org-${n}`,
    });
    await leg(accountId, `sweep-${n}`, '150', { to: `vault-${n}` });
    await leg(accountId, `back-${n}`, '150', { to: `wallet-${n}` });
    await leg(accountId, `friend-${n}`, '30', { to: 'a-friend' });

    expect(await service.status(userId)).toMatchObject({
      member: false,
      spentUsd: 30,
    });
  });

  it('leaves out a swap whose label never saved', async () => {
    const { userId, accountId } = await consumer();
    await leg(accountId, 'unlabelled-swap', '300', { to: 'route' });
    await leg(accountId, 'unlabelled-swap', '299', {
      direction: 'RECEIVE',
      to: 'vault',
    });

    expect((await service.status(userId)).spentUsd).toBe(0);
  });

  it('still counts a sale to a bank and a checkout that paid the Account back on the way', async () => {
    const { userId, accountId } = await consumer();
    await leg(accountId, 'bank-sale', '40', { to: 'route' });
    await leg(accountId, 'bank-sale', '40', {
      direction: 'RECEIVE',
      to: 'vault',
    });
    await leg(accountId, 'bank-sale', '40', { to: 'bank' });
    await db.client.insert(swaps).values({
      userId,
      signature: 'bank-sale',
      inputMint: 'sol',
      outputMint: 'usdc',
      amountInRaw: '500000000',
      amountOutRaw: '40000000',
      payoutOrderId: await payoutOrder(userId, 'bank'),
    });

    await leg(accountId, 'token-checkout', '25', { to: 'route' });
    await leg(accountId, 'token-checkout', '25', {
      direction: 'RECEIVE',
      to: 'vault',
    });
    await leg(accountId, 'token-checkout', '25', { to: 'merchant' });
    const [merchant] = await db.client
      .insert(merchants)
      .values({ name: `shop-${n}`, displayName: 'Shop' })
      .returning({ id: merchants.id });
    const [intent] = await db.client
      .insert(paymentIntents)
      .values({
        merchantId: merchant.id,
        consumerId: userId,
        usdcSettlementRaw: '25000000',
        displayCurrency: 'USD',
        displayAmountMinor: '2500',
        expiresAt: day(2),
      })
      .returning({ id: paymentIntents.id });
    await db.client.insert(paymentAttempts).values({
      intentId: intent.id,
      txSignature: 'token-checkout',
    });

    expect((await service.status(userId)).spentUsd).toBe(65);
  });

  it('adds sub-cent spends up before rounding', async () => {
    const { userId, accountId } = await consumer();
    for (const i of [1, 2, 3]) {
      await leg(accountId, `dust-${n}-${i}`, '0.004');
    }

    expect((await service.status(userId)).spentUsd).toBe(0.01);
  });

  it('counts only the Consumer it is asked about', async () => {
    const ada = await consumer();
    const bo = await consumer();
    await leg(ada.accountId, `ada-${n}`, '150');

    expect(await service.isMember(ada.userId)).toBe(true);
    expect(await service.isMember(bo.userId)).toBe(false);
  });

  it('agrees with the full status on a half cent', async () => {
    const { userId, accountId } = await consumer();
    await leg(accountId, `most-${n}`, '99.99');
    await leg(accountId, `half-cent-${n}`, '0.005');

    expect(await service.status(userId)).toMatchObject({
      member: true,
      spentUsd: 100,
    });
    expect(await service.isMember(userId)).toBe(true);
  });

  it('stops looking a member up once they are one', async () => {
    const { userId, accountId } = await consumer();
    await leg(accountId, `once-${n}`, '120');
    expect(await service.isMember(userId)).toBe(true);

    await db.client
      .delete(transfers)
      .where(eq(transfers.smartAccountId, accountId));

    expect(await service.isMember(userId)).toBe(true);
  });
});
