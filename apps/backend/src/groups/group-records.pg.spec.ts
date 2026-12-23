/** Opt-in real PostgreSQL checks; only this test's random schema is touched. */
import type { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';
import { DbService } from '../db/db.service';
import { smartAccounts, transfers, users } from '../db/schema';
import {
  DrizzleGroupRecords,
  groupVaultsToEmpty,
  type NewGroupPayment,
} from './group-records';

const DATABASE_URL = process.env.CONSUMER_PG_TEST_DATABASE_URL;
const describePg = DATABASE_URL ? describe : describe.skip;

const DRIZZLE = join(__dirname, '..', '..', 'drizzle');

describePg('Group records, on PostgreSQL', () => {
  const namespace = `groups_test_${randomBytes(6).toString('hex')}`;
  let admin: Pool;
  let db: DbService;
  let records: DrizzleGroupRecords;
  let next = 0;
  let seeds = 0;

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
    records = new DrizzleGroupRecords(db);
  }, 120_000);

  afterAll(async () => {
    await db?.onModuleDestroy();
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS "${namespace}" CASCADE`);
      await admin.end();
    }
  });

  async function consumer(): Promise<string> {
    next += 1;
    const [row] = await db.client
      .insert(users)
      .values({ email: `groups-${namespace}-${next}@example.com` })
      .returning({ id: users.id });
    return row.id;
  }

  async function group(members: string[]) {
    seeds += 1;
    const seed = BigInt(seeds);
    return records.create(
      {
        name: 'Flat',
        kind: 'joint',
        art: 'home',
        settingsSeed: seed,
        settingsAddress: `settings-${namespace}-${seed}`,
        vaultAddress: `vault-${namespace}-${seed}`,
        createdBy: members[0],
        seats: members.length,
        dailyLimitRaw: 50_000_000n,
      },
      members.map((userId, position) => ({
        userId,
        signer: `signer-${userId}`,
        position,
      })),
    );
  }

  const payment = (
    groupId: string,
    proposedBy: string,
    change: Partial<NewGroupPayment>,
  ): NewGroupPayment => ({
    groupId,
    proposedBy,
    route: 'shared',
    transactionIndex: 1n,
    amountRaw: 400_000_000n,
    destination: 'wallet',
    destinationTokenAccount: 'token-account',
    recipientLabel: 'tolu',
    note: null,
    status: 'waiting',
    signature: `sig-${randomBytes(4).toString('hex')}`,
    decidedAt: null,
    ...change,
  });

  it('creates a group with its members in policy order, and lists it for each of them', async () => {
    const [ada, bayo, chi] = [
      await consumer(),
      await consumer(),
      await consumer(),
    ];
    const created = await group([ada, bayo]);
    expect(created).toMatchObject({
      status: 'setting-up',
      dailyLimitRaw: 50_000_000n,
    });
    expect(typeof created.settingsSeed).toBe('bigint');
    expect((await records.members(created.id)).map((m) => m.userId)).toEqual([
      ada,
      bayo,
    ]);
    expect((await records.forUser(bayo)).map((g) => g.id)).toEqual([
      created.id,
    ]);
    expect(await records.forUser(chi)).toEqual([]);
    await group([bayo, chi]);
    // Someone else's group counts against a member only once it is set up.
    expect((await records.joinedCounts([ada, bayo, chi])).size).toBe(0);
    expect(await records.startedCount(ada)).toBe(1);
    expect(await records.startedCount(bayo)).toBe(1);
    await records.activate(created.id, new Date());
    expect(await records.find(created.id)).toMatchObject({ status: 'active' });
    // Nor does being added to one, until they take part in it.
    expect((await records.joinedCounts([ada, bayo])).size).toBe(0);
    await records.insertPayment(payment(created.id, bayo, {}));
    const joined = await records.joinedCounts([ada, bayo]);
    expect([joined.get(ada), joined.get(bayo)]).toEqual([undefined, 1]);
    // Being added to one leaves their own count alone.
    expect(await records.startedCount(bayo)).toBe(1);
  });

  it('holds someone to emptying only the groups they can act in', async () => {
    const [ada, bayo] = [await consumer(), await consumer()];
    const { id, vaultAddress } = await group([ada, bayo]);
    // Ada started it and can finish it; Bayo was only named in it.
    expect(await groupVaultsToEmpty(db.client, ada)).toEqual([vaultAddress]);
    expect(await groupVaultsToEmpty(db.client, bayo)).toEqual([]);
    await records.activate(id, new Date());
    // Open, but nothing Bayo did made it theirs: not even declining.
    const asked = await records.insertPayment(payment(id, ada, {}));
    await records.decide(asked.id, {
      status: 'declined',
      decidedBy: bayo,
      at: new Date(),
    });
    expect(await groupVaultsToEmpty(db.client, bayo)).toEqual([]);
    const approved = await records.insertPayment(
      payment(id, ada, { transactionIndex: 2n }),
    );
    await records.decide(approved.id, {
      status: 'sent',
      decidedBy: bayo,
      signature: `approved-${id}`,
      at: new Date(),
    });
    expect(await groupVaultsToEmpty(db.client, bayo)).toEqual([vaultAddress]);
  });

  it('holds someone who put money in a group to moving it out', async () => {
    const [ada, bayo] = [await consumer(), await consumer()];
    const { id, vaultAddress } = await group([ada, bayo]);
    await records.activate(id, new Date());
    const [account] = await db.client
      .insert(smartAccounts)
      .values({
        userId: bayo,
        walletAddress: `wallet-${bayo}`,
        providerUserId: `provider-${bayo}`,
      })
      .returning({ id: smartAccounts.id });
    const sent = (
      status: 'FAILED' | 'CONFIRMED',
      intentId: string | null = `${status}-${id}`,
    ) =>
      db.client.insert(transfers).values({
        smartAccountId: account.id,
        intentId,
        signature: `in-${status}-${intentId}`,
        direction: 'SEND',
        mint: 'usdc',
        amountRaw: '5',
        fromAddress: `wallet-${bayo}`,
        toAddress: vaultAddress,
        status,
      });
    await sent('FAILED');
    expect(await groupVaultsToEmpty(db.client, bayo)).toEqual([]);
    // Moved out of their account by the token's issuer, not sent by them.
    await sent('CONFIRMED', null);
    expect(await groupVaultsToEmpty(db.client, bayo)).toEqual([]);
    await sent('CONFIRMED');
    expect(await groupVaultsToEmpty(db.client, bayo)).toEqual([vaultAddress]);
  });

  it('never lets groups others add someone to bury the ones they use', async () => {
    const [ada, bayo] = [await consumer(), await consumer()];
    const own = await group([bayo, ada]);
    const used = await group([ada, bayo]);
    await records.insertPayment(payment(used.id, bayo, {}));
    const unasked: { id: string }[] = [];
    for (let i = 0; i < 32; i += 1) unasked.push(await group([ada, bayo]));
    expect((await records.forUser(bayo)).map((g) => g.id)).toEqual(
      [own, used, ...unasked.slice(2)].map((g) => g.id),
    );
  });

  it('writes a payment once per signature, and decides it only while it waits', async () => {
    const [ada, bayo] = [await consumer(), await consumer()];
    const { id } = await group([ada, bayo]);
    const first = await records.insertPayment(payment(id, ada, {}));
    const again = await records.insertPayment(
      payment(id, ada, { signature: first.signature, amountRaw: 1n }),
    );
    expect(again).toMatchObject({ id: first.id, amountRaw: 400_000_000n });
    expect(await records.waitingCounts([id], bayo)).toEqual(new Map([[id, 1]]));
    expect(await records.waitingCounts([id], ada)).toEqual(new Map());

    const at = new Date();
    await expect(
      records.decide(first.id, {
        status: 'sent',
        decidedBy: bayo,
        signature: 'executed',
        at,
      }),
    ).resolves.toBe(true);
    await expect(
      records.decide(first.id, { status: 'declined', decidedBy: bayo, at }),
    ).resolves.toBe(false);
    expect(await records.findPayment(id, first.id)).toMatchObject({
      status: 'sent',
      decidedBy: bayo,
      signature: 'executed',
    });
    expect(await records.waiting(id)).toEqual([]);

    await records.insertPayment(
      payment(id, bayo, {
        route: 'alone',
        transactionIndex: null,
        status: 'sent',
      }),
    );
    await records.insertPayment(
      payment(id, bayo, {
        route: 'alone',
        transactionIndex: null,
        status: 'sent',
      }),
    );
    expect(await records.recent(id, 2)).toHaveLength(2);
    await expect(
      records.insertPayment(payment(id, ada, { transactionIndex: 1n })),
    ).rejects.toThrow();
  });

  it('takes a member out when their leave takes effect, cancelling what waited', async () => {
    const [ada, bayo, chi] = [
      await consumer(),
      await consumer(),
      await consumer(),
    ];
    const { id } = await group([ada, bayo, chi]);
    await records.activate(id, new Date());
    const waiting = await records.insertPayment(payment(id, ada, {}));
    const sent = await records.insertPayment(
      payment(id, bayo, {
        route: 'alone',
        transactionIndex: null,
        status: 'sent',
      }),
    );

    const at = new Date();
    const leave = await records.insertLeave({
      groupId: id,
      userId: chi,
      transactionIndex: 4n,
      requestedAt: at,
    });
    expect(leave).toMatchObject({ status: 'waiting', transactionIndex: 4n });
    await expect(
      records.insertLeave({
        groupId: id,
        userId: chi,
        transactionIndex: 4n,
        requestedAt: at,
      }),
    ).resolves.toMatchObject({ id: leave!.id });
    // Only one leave waits per group at a time.
    await expect(
      records.insertLeave({
        groupId: id,
        userId: bayo,
        transactionIndex: 5n,
        requestedAt: at,
      }),
    ).resolves.toBeNull();
    expect((await records.openLeaves([id])).map((l) => l.id)).toEqual([
      leave!.id,
    ]);

    await records.confirmLeave(leave!.id, ada, at);
    await records.confirmLeave(leave!.id, bayo, at);
    expect((await records.openLeaves([id]))[0]).toMatchObject({
      confirmedBy: ada,
    });

    await records.finishLeave(leave!, at);
    // It may have been sent just before, which only the chain can say.
    expect(await records.findPayment(id, waiting.id)).toMatchObject({
      status: 'waiting',
    });
    expect(await records.findPayment(id, sent.id)).toMatchObject({
      status: 'sent',
    });
    expect(await records.openLeaves([id])).toEqual([]);
    expect((await records.members(id)).map((m) => m.userId)).toEqual([
      ada,
      bayo,
    ]);
    expect(await records.memberCounts([id])).toEqual(new Map([[id, 2]]));
    expect(await records.forUser(chi)).toEqual([]);
    expect((await records.joinedCounts([chi])).get(chi)).toBeUndefined();
    expect(await groupVaultsToEmpty(db.client, chi)).toEqual([]);
    // The seat stays taken, so the policies keep their addresses.
    expect(await records.find(id)).toMatchObject({ seats: 3 });

    const next = await records.insertLeave({
      groupId: id,
      userId: bayo,
      transactionIndex: 6n,
      requestedAt: at,
    });
    await records.voidLeave(next!.id, at);
    expect(await records.openLeaves([id])).toEqual([]);
  });

  it('closes a group for everyone in it', async () => {
    const [ada, bayo] = [await consumer(), await consumer()];
    const { id } = await group([ada, bayo]);
    await records.activate(id, new Date());
    const waiting = await records.insertPayment(payment(id, ada, {}));
    const unclear = await records.insertPayment(
      payment(id, ada, { transactionIndex: 2n }),
    );
    const cancelled = await records.close(id, new Date(), [unclear.id]);
    expect(cancelled.map((p) => p.id)).toEqual([waiting.id]);
    expect(await records.findPayment(id, unclear.id)).toMatchObject({
      status: 'waiting',
    });
    expect(await records.find(id)).toMatchObject({ status: 'closed' });
    expect(await records.forUser(ada)).toEqual([]);
    expect(await records.forUser(bayo)).toEqual([]);
    expect(await records.startedCount(ada)).toBe(0);
    expect((await records.joinedCounts([bayo])).get(bayo)).toBeUndefined();
    // Closed, so not even the one who started it is held to emptying it.
    expect(await groupVaultsToEmpty(db.client, ada)).toEqual([]);

    const later = new Date(Date.now() + 60_000);
    expect(await records.closedBefore(ada, new Date(0))).toEqual([]);
    expect(await records.closedBefore(bayo, later)).toEqual([]);
    expect((await records.closedBefore(ada, later)).map((g) => g.id)).toEqual([
      id,
    ]);
    const others = await Promise.all(
      Array.from({ length: 31 }, async () => {
        const other = await group([ada, bayo]);
        await records.activate(other.id, new Date());
        await records.close(other.id, new Date());
        return other.id;
      }),
    );
    expect(
      new Set((await records.closedBefore(ada, later)).map((g) => g.id)),
    ).toEqual(new Set([id, ...others]));
    await records.reopen(id);
    expect(
      (await records.closedBefore(ada, later)).map((g) => g.id),
    ).not.toContain(id);
    for (const member of [ada, bayo])
      expect((await records.forUser(member)).map((g) => g.id)).toEqual([id]);
  });

  it('counts every group someone started, closed ones included', async () => {
    const [ada, bayo] = [await consumer(), await consumer()];
    const since = new Date(Date.now() - 86_400_000);
    const { id } = await group([ada, bayo]);
    await group([ada, bayo]);
    await records.close(id, new Date());
    expect(await records.startedSince(ada, since)).toBe(2);
    expect(await records.startedSince(bayo, since)).toBe(0);
    expect(
      await records.startedSince(ada, new Date(Date.now() + 86_400_000)),
    ).toBe(0);
  });

  it('counts the leaves that came to nothing, not the ones that took effect', async () => {
    const [ada, bayo, chi] = [
      await consumer(),
      await consumer(),
      await consumer(),
    ];
    const first = await group([ada, bayo, chi]);
    const second = await group([ada, bayo, chi]);
    const now = new Date();
    const since = new Date(now.getTime() - 86_400_000);
    const ask = (groupId: string, userId: string, index: bigint, at = now) =>
      records.insertLeave({
        groupId,
        userId,
        transactionIndex: index,
        requestedAt: at,
      });
    const old = await ask(first.id, chi, 4n, new Date(since.getTime() - 1000));
    await records.voidLeave(old!.id, now);
    const refused = await ask(first.id, chi, 5n);
    await records.voidLeave(refused!.id, now);
    const other = await ask(first.id, bayo, 6n);
    await records.voidLeave(other!.id, now);
    await ask(second.id, chi, 4n);
    expect(
      await records.leavesAskedSince(
        { groupId: first.id, userId: chi, transactionIndex: 9n },
        since,
      ),
    ).toEqual({
      group: 2,
      user: 2,
    });
    const done = await ask(first.id, chi, 7n);
    await records.finishLeave(done!, now);
    expect(
      await records.leavesAskedSince(
        { groupId: first.id, userId: chi, transactionIndex: 9n },
        since,
      ),
    ).toEqual({
      group: 2,
      user: 2,
    });
  });

  it('counts leaves before they are signed, however many come at once', async () => {
    const [ada, bayo] = [await consumer(), await consumer()];
    const ids: string[] = [];
    for (let i = 0; i < 4; i += 1) ids.push((await group([ada, bayo])).id);
    const now = new Date();
    const allowed = { perGroup: 2, perUser: 3, hours: 24 };
    const ask = (groupId: string, index = 4n, userId = bayo) =>
      records.reserveLeave(
        { groupId, userId, transactionIndex: index },
        now,
        allowed,
      );
    const answers = await Promise.all(ids.map((id) => ask(id)));
    expect(answers.filter(Boolean)).toHaveLength(3);

    const taken = ids[answers.indexOf(true)];
    expect(await ask(taken)).toBe(true);
    expect(await ask(taken, 5n)).toBe(false);
    expect(await records.openLeaves([taken])).toEqual([]);
    expect(await ask(taken, 4n, ada)).toBe(true);
    expect(await ask(taken, 5n, ada)).toBe(false);

    const leave = {
      groupId: taken,
      userId: bayo,
      transactionIndex: 4n,
      requestedAt: now,
    };
    const landed = await records.insertLeave(leave);
    expect(landed).toMatchObject({ status: 'waiting', userId: bayo });
    expect(await records.insertLeave(leave)).toEqual(landed);
    expect(
      await records.leavesAskedSince(
        { groupId: taken, userId: bayo, transactionIndex: 9n },
        new Date(now.getTime() - 1000),
      ),
    ).toEqual({ group: 2, user: 3 });
  });

  it('records a payment as sent even once it was written off', async () => {
    const [ada, bayo] = [await consumer(), await consumer()];
    const { id } = await group([ada, bayo]);
    const row = await records.insertPayment(payment(id, ada, {}));
    const at = new Date();
    const decide = (status: 'cancelled' | 'sent' | 'declined') =>
      records.decide(row.id, { status, decidedBy: bayo, at });
    expect(await decide('cancelled')).toBe(true);
    expect(await decide('declined')).toBe(false);
    expect(await decide('sent')).toBe(true);
    expect(await decide('cancelled')).toBe(false);
    expect(await records.findPayment(id, row.id)).toMatchObject({
      status: 'sent',
    });
  });

  it('lists what left a group and what Prydd Accounts sent into it, newest first', async () => {
    const [ada, bayo] = [await consumer(), await consumer()];
    const g = await group([ada, bayo]);
    const hoursAgo = (n: number) => new Date(Date.now() - n * 3_600_000);
    await records.insertPayment(
      payment(g.id, ada, {
        status: 'sent',
        decidedAt: hoursAgo(3),
        destination: 'shop',
      }),
    );
    await records.insertPayment(
      payment(g.id, ada, {
        transactionIndex: 2n,
        status: 'declined',
        decidedAt: hoursAgo(2),
      }),
    );
    await records.insertPayment(payment(g.id, ada, { transactionIndex: 3n }));
    await records.insertPayment(
      payment(g.id, bayo, {
        route: 'alone',
        transactionIndex: null,
        status: 'sent',
        destination: 'cafe',
      }),
    );

    const account = `sa_${bayo}`;
    await db.client.insert(smartAccounts).values({
      id: account,
      userId: bayo,
      walletAddress: `wallet-${bayo}`,
      providerUserId: `did:privy:${bayo}`,
    });
    const sent = (change: Partial<typeof transfers.$inferInsert>) =>
      db.client.insert(transfers).values({
        smartAccountId: account,
        direction: 'SEND',
        mint: 'usdc',
        amountRaw: '25000000',
        fromAddress: 'bayo-vault',
        toAddress: g.vaultAddress,
        status: 'CONFIRMED',
        confirmedAt: hoursAgo(1),
        ...change,
      });
    await sent({});
    await sent({ amountRaw: '1', status: 'PENDING', confirmedAt: null });
    await sent({ amountRaw: '2', mint: 'other-mint' });
    await sent({ amountRaw: '3', direction: 'RECEIVE' });
    await sent({ amountRaw: '4', toAddress: 'elsewhere' });
    // Confirmed before the time was kept: it counts from when it was written.
    await sent({ amountRaw: '5', confirmedAt: null, createdAt: hoursAgo(5) });

    expect(await records.movements([g], 'usdc', 10)).toEqual({
      movements: [
        expect.objectContaining({
          groupId: g.id,
          direction: 'out',
          counterparty: 'cafe',
          amountRaw: 400_000_000n,
        }),
        expect.objectContaining({
          groupId: g.id,
          direction: 'in',
          counterparty: 'bayo-vault',
          amountRaw: 25_000_000n,
        }),
        expect.objectContaining({ direction: 'out', counterparty: 'shop' }),
        expect.objectContaining({ direction: 'in', amountRaw: 5n }),
      ],
      completeAfter: null,
    });

    const cut = await records.movements([g], 'usdc', 1);
    expect(cut.movements).toEqual([
      expect.objectContaining({ counterparty: 'cafe' }),
      expect.objectContaining({ direction: 'in', amountRaw: 25_000_000n }),
    ]);
    // Both lists were cut, the payments one closer to now.
    expect(cut.completeAfter).toEqual(cut.movements[0].at);

    const into = await records.movements([g], 'usdc', 2);
    expect(into.completeAfter).toEqual(
      into.movements.find((m) => m.counterparty === 'shop')!.at,
    );
  });

  it('counts what another group paid in, from the paying group', async () => {
    const [ada, bayo, chi] = [
      await consumer(),
      await consumer(),
      await consumer(),
    ];
    const home = await group([ada, bayo]);
    const trip = await group([bayo, chi]);
    const paidAt = new Date(Date.now() - 2 * 3_600_000);
    await records.insertPayment(
      payment(trip.id, bayo, {
        status: 'sent',
        decidedAt: paidAt,
        destination: home.vaultAddress,
        amountRaw: 30_000_000n,
      }),
    );
    await records.insertPayment(
      payment(trip.id, bayo, {
        transactionIndex: 2n,
        destination: home.vaultAddress,
      }),
    );

    expect(await records.movements([home], 'usdc', 10)).toEqual({
      movements: [
        expect.objectContaining({
          groupId: home.id,
          direction: 'in',
          counterparty: trip.vaultAddress,
          amountRaw: 30_000_000n,
          at: paidAt,
        }),
      ],
      completeAfter: null,
    });
    // A member of both sees it leave one group and reach the other.
    expect(
      (await records.movements([home, trip], 'usdc', 10)).movements,
    ).toEqual([
      expect.objectContaining({ groupId: trip.id, direction: 'out' }),
      expect.objectContaining({ groupId: home.id, direction: 'in' }),
    ]);
    expect((await records.movements([home], 'usdc', 1)).completeAfter).toEqual(
      paidAt,
    );
  });
});
