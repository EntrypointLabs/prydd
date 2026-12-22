/** Opt-in real PostgreSQL checks; only this test's random schema is touched. */
import type { ConfigService } from '@nestjs/config';
import { Keypair } from '@solana/web3.js';
import { eq } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';
import { DbService } from '../db/db.service';
import { pushDevices, squadsAccounts, users } from '../db/schema';
import { DrizzleCampaignRecipients } from './campaign-recipients';

const DATABASE_URL = process.env.CONSUMER_PG_TEST_DATABASE_URL;
const describePg = DATABASE_URL ? describe : describe.skip;

const DRIZZLE = join(__dirname, '..', '..', 'drizzle');

const address = () => Keypair.generate().publicKey.toBase58();

describePg('Who a campaign reaches, on PostgreSQL', () => {
  const namespace = `campaign_recipients_test_${randomBytes(6).toString('hex')}`;
  let admin: Pool;
  let db: DbService;
  let recipients: DrizzleCampaignRecipients;
  let next = 0;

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
    recipients = new DrizzleCampaignRecipients(db);
  }, 60_000);

  afterAll(async () => {
    await db?.onModuleDestroy();
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS "${namespace}" CASCADE`);
      await admin.end();
    }
  });

  async function consumer(opts: {
    tokens: string[];
    enabled?: boolean;
    deleted?: boolean;
    vault?: boolean;
  }): Promise<{ id: string; vault: string | null }> {
    next += 1;
    const id = `consumer_${next}`;
    await db.client.insert(users).values({
      id,
      email: `${id}@example.com`,
      notificationsEnabled: opts.enabled ?? true,
      deletedAt: opts.deleted ? new Date('2026-12-01T00:00:00.000Z') : null,
    });
    const vault = opts.vault ? address() : null;
    if (vault) {
      await db.client.insert(squadsAccounts).values({
        userId: id,
        settingsSeed: BigInt(next),
        settingsAddress: address(),
        vaultAddress: vault,
        primarySigner: address(),
        approvalSigner: address(),
        approvalSubOrgId: `sub_${id}`,
      });
    }
    for (const token of opts.tokens) {
      await db.client
        .insert(pushDevices)
        .values({ userId: id, token, platform: 'ios' });
    }
    return { id, vault };
  }

  it('reaches every device of everyone with notifications on, and nobody else', async () => {
    const withAccount = await consumer({ tokens: ['a-1', 'a-2'], vault: true });
    const noAccountYet = await consumer({ tokens: ['b-1'] });
    await consumer({ tokens: ['muted-1'], enabled: false });
    await consumer({ tokens: ['closed-1'], deleted: true, vault: true });

    const reached = await recipients.reachable();

    expect([...reached].sort((x, y) => x.token.localeCompare(y.token))).toEqual(
      [
        { token: 'a-1', userId: withAccount.id, vault: withAccount.vault },
        { token: 'a-2', userId: withAccount.id, vault: withAccount.vault },
        { token: 'b-1', userId: noAccountYet.id, vault: null },
      ],
    );
  });

  it('forgets dead tokens and leaves the rest', async () => {
    const someone = await consumer({ tokens: ['dead-1', 'alive-1'] });

    await recipients.forget(['dead-1']);
    await recipients.forget([]);

    const left = await db.client
      .select({ token: pushDevices.token })
      .from(pushDevices)
      .where(eq(pushDevices.userId, someone.id));
    expect(left).toEqual([{ token: 'alive-1' }]);
  });
});
