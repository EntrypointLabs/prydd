import { Injectable, Logger } from '@nestjs/common';
import { and, count, eq, gte, sql } from 'drizzle-orm';
import { DbService } from '../db/db.service';
import { fiatOrders, sponsoredSends, users } from '../db/schema';
import { SendRefusedError } from './transfer.errors';

/**
 * Prydd pays the fee on a vault send, and the rent when the recipient has no
 * token account. The recipient can close that account and keep the rent, so
 * unlimited sends to fresh addresses are a way to withdraw our SOL.
 *
 * Bank deposit addresses belong to the ramp partner, who keeps any rent, so
 * the sender gains nothing and gets a wider allowance.
 */
export const SEND_LIMITS = {
  newRecipientsPerDay: 3,
  newBankDepositsPerDay: 20,
  sendsPerDay: 50,
  /** Across everyone, so more Accounts cannot multiply the loss. */
  allNewRecipientsPerDay: 100,
} as const;

const DAY_MS = 24 * 60 * 60_000;

interface Send {
  destination: string;
  opensAccount: boolean;
}

type Executor = Pick<DbService['client'], 'select'>;

@Injectable()
export class SendLimitsService {
  private readonly logger = new Logger(SendLimitsService.name);

  constructor(private readonly db: DbService) {}

  async assertAllowed(userId: string, send: Send): Promise<void> {
    await this.check(this.db.client, userId, send);
  }

  /** Counts the send against the limits, atomically with checking them. */
  async reserve(
    userId: string,
    send: Send & { intentId: string },
  ): Promise<void> {
    await this.db.client.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('sponsored_sends'))`,
      );
      const bankDeposit = await this.check(tx, userId, send);
      const [row] = await tx
        .insert(sponsoredSends)
        .values({
          intentId: send.intentId,
          userId,
          opensAccount: send.opensAccount,
          bankDeposit,
        })
        .onConflictDoNothing()
        .returning();
      // A second submit of one intent must not share the first's reservation:
      // its failure would release a send that the first one broadcast.
      if (!row) {
        throw new SendRefusedError(
          'SEND_IN_PROGRESS',
          'This send is already being submitted.',
        );
      }
    });
  }

  /** For a send that was never broadcast. */
  async release(intentId: string): Promise<void> {
    await this.db.client
      .delete(sponsoredSends)
      .where(eq(sponsoredSends.intentId, intentId));
  }

  /** Throws if refused; otherwise says whether this pays a bank deposit. */
  private async check(
    db: Executor,
    userId: string,
    send: Send,
  ): Promise<boolean> {
    const [user] = await db
      .select({ blockedAt: users.sendsBlockedAt })
      .from(users)
      .where(eq(users.id, userId));
    if (user?.blockedAt) {
      this.refuse(userId, 'SENDS_BLOCKED', 'Sending is turned off.');
    }

    const since = gte(sponsoredSends.createdAt, new Date(Date.now() - DAY_MS));
    const mine = and(since, eq(sponsoredSends.userId, userId));
    const sent = async (where: ReturnType<typeof and>) => {
      const [row] = await db
        .select({ n: count() })
        .from(sponsoredSends)
        .where(where);
      return row.n;
    };

    if ((await sent(mine)) >= SEND_LIMITS.sendsPerDay) {
      this.refuse(userId, 'DAILY_SEND_LIMIT', 'Daily send limit reached.');
    }

    const [order] = await db
      .select({ id: fiatOrders.id })
      .from(fiatOrders)
      .where(
        and(
          eq(fiatOrders.userId, userId),
          sql`${fiatOrders.payload}->'instructions'->>'depositAddress' = ${send.destination}`,
        ),
      )
      .limit(1);
    const bankDeposit = order !== undefined;
    if (!send.opensAccount) return bankDeposit;

    const opened = eq(sponsoredSends.opensAccount, true);
    const limit = bankDeposit
      ? SEND_LIMITS.newBankDepositsPerDay
      : SEND_LIMITS.newRecipientsPerDay;
    const reached =
      (await sent(
        and(mine, opened, eq(sponsoredSends.bankDeposit, bankDeposit)),
      )) >= limit ||
      (!bankDeposit &&
        (await sent(
          and(since, opened, eq(sponsoredSends.bankDeposit, false)),
        )) >= SEND_LIMITS.allNewRecipientsPerDay);
    if (reached) {
      this.refuse(
        userId,
        'NEW_RECIPIENT_LIMIT',
        'Daily limit for new recipients reached.',
      );
    }
    return bankDeposit;
  }

  private refuse(
    userId: string,
    code: SendRefusedError['code'],
    message: string,
  ): never {
    this.logger.warn(`transfer.refused code=${code} userId=${userId}`);
    throw new SendRefusedError(code, message);
  }
}
