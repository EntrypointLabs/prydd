import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  Module,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { and, count, eq, sql } from 'drizzle-orm';
import { DbService } from '../db/db.service';
import { fiatOrders, sponsoredSends, users } from '../db/schema';
import { PlusModule } from '../plus/plus.module';
import { PlusService } from '../plus/plus.service';
import { activeTimeLock, type TimeLock } from './time-lock';

const REFUSAL_STATUS = {
  SENDS_BLOCKED: HttpStatus.FORBIDDEN,
  SEND_RATE_LIMIT: HttpStatus.TOO_MANY_REQUESTS,
  DAILY_SEND_LIMIT: HttpStatus.TOO_MANY_REQUESTS,
  NEW_RECIPIENT_LIMIT: HttpStatus.TOO_MANY_REQUESTS,
  TIME_LOCKED: HttpStatus.CONFLICT,
} as const;

/** A transaction Prydd will not pay the network costs for. */
export class SendRefusedError extends HttpException {
  constructor(
    readonly code: keyof typeof REFUSAL_STATUS,
    message: string,
  ) {
    super({ code, message }, REFUSAL_STATUS[code]);
  }
}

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
  /** Prydd Plus: free sends to new people, with the fee only past these. */
  plusNewRecipientsPerDay: 10,
  newBankDepositsPerDay: 20,
  sendsPerMinute: 3,
  sendsPerHour: 15,
  sendsPerDay: 50,
  /** Across everyone, so more Accounts cannot multiply the loss. */
  allNewRecipientsPerDay: 100,
} as const;

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const SEND_WINDOWS = [
  {
    ms: DAY_MS,
    max: SEND_LIMITS.sendsPerDay,
    code: 'DAILY_SEND_LIMIT',
    message: 'You have reached today’s limit. Try again tomorrow.',
  },
  {
    ms: 60 * MINUTE_MS,
    max: SEND_LIMITS.sendsPerHour,
    code: 'SEND_RATE_LIMIT',
    message: 'Too many transactions. Try again in an hour.',
  },
  {
    ms: MINUTE_MS,
    max: SEND_LIMITS.sendsPerMinute,
    code: 'SEND_RATE_LIMIT',
    message: 'Too many transactions. Try again in a minute.',
  },
] as const;

interface Send {
  destination: string;
  opensAccount: boolean;
  /** The sender covers the rent, so it does not count as ours to lose. */
  feePaid?: boolean;
  /**
   * Set for money leaving to somewhere the sender chose, which is what a time
   * lock covers. `usdValue` is null when it could not be priced.
   */
  leaving?: { usdValue: string | null; waitMs?: number };
}

/** What the time lock lets out now: anything worth less than `leftUsd`. */
export interface TimeLockAllowance {
  delaySeconds: number;
  leftUsd: number;
}

type Executor = Pick<DbService['client'], 'select'>;

@Injectable()
export class SendLimitsService {
  private readonly logger = new Logger(SendLimitsService.name);

  constructor(
    private readonly db: DbService,
    private readonly plus: PlusService,
  ) {}

  async assertAllowed(userId: string, send: Send): Promise<void> {
    await this.check(this.db.client, userId, send);
  }

  /**
   * Counts the send against the limits, atomically with checking them. The same
   * intent again is a retry of one signed transaction: not a second send, and
   * refusing it would hide the outcome of the first from the phone.
   */
  async reserve(
    userId: string,
    send: Send & { intentId: string },
  ): Promise<void> {
    await this.db.client.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('sponsored_sends'))`,
      );
      const [seen] = await tx
        .select({ userId: sponsoredSends.userId })
        .from(sponsoredSends)
        .where(eq(sponsoredSends.intentId, send.intentId));
      if (seen?.userId === userId) return;
      const { bankDeposit, waited } = await this.check(tx, userId, send);
      await tx.insert(sponsoredSends).values({
        intentId: send.intentId,
        userId,
        opensAccount: send.opensAccount && !send.feePaid,
        bankDeposit,
        usdValue: waited ? null : (send.leaving?.usdValue ?? null),
      });
    });
  }

  /** Whether the free new recipients are used up for this destination. */
  async newRecipientFeeDue(
    userId: string,
    destination: string,
  ): Promise<boolean> {
    const { client } = this.db;
    if (await this.isBankDeposit(client, userId, destination)) return false;
    return this.newRecipientsSpent(client, userId, false);
  }

  /**
   * Only for a failure that proves nothing reached the chain. A timeout does
   * not: the RPC may have taken the transaction and lost the reply.
   */
  async release(intentId: string): Promise<void> {
    await this.db.client
      .delete(sponsoredSends)
      .where(eq(sponsoredSends.intentId, intentId));
  }

  private async assertNotBlocked(db: Executor, userId: string): Promise<void> {
    const [user] = await db
      .select({ blockedAt: users.sendsBlockedAt })
      .from(users)
      .where(eq(users.id, userId));
    if (user?.blockedAt) {
      this.refuse(
        userId,
        'SENDS_BLOCKED',
        'Sending is turned off for your account. Contact support.',
      );
    }
  }

  async timeLockAllowance(userId: string): Promise<TimeLockAllowance | null> {
    const lock = await activeTimeLock(this.db.client, userId);
    if (!lock) return null;
    return {
      delaySeconds: lock.delaySeconds,
      leftUsd: await this.leftToday(this.db.client, userId, lock),
    };
  }

  private async leftToday(
    db: Executor,
    userId: string,
    lock: TimeLock,
  ): Promise<number> {
    const [row] = await db
      .select({
        total: sql<string>`coalesce(sum(${sponsoredSends.usdValue}), 0)`,
      })
      .from(sponsoredSends)
      .where(and(this.within(DAY_MS), eq(sponsoredSends.userId, userId)));
    return Math.max(0, lock.fromUsd - Number(row.total));
  }

  /**
   * Refuses money leaving sooner than the Consumer's time lock allows. Small
   * sends add up over a day, or a large one could be split to get past it.
   * Returns whether this one already waits long enough.
   */
  private async applyTimeLock(
    db: Executor,
    userId: string,
    { usdValue, waitMs = 0 }: NonNullable<Send['leaving']>,
    bankDeposit: boolean,
  ): Promise<boolean> {
    const lock = await activeTimeLock(db, userId);
    if (!lock) return false;
    if (waitMs >= lock.delaySeconds * 1000) return true;
    const left = await this.leftToday(db, userId, lock);
    if (usdValue !== null && Number(usdValue) < left) return false;
    const hours = lock.delaySeconds / 3_600;
    this.refuse(
      userId,
      'TIME_LOCKED',
      bankDeposit
        ? 'Your time lock blocks bank sends this large, because they cannot wait.'
        : `Your time lock makes this wait ${hours} ${hours === 1 ? 'hour' : 'hours'}. Go back and try again.`,
    );
  }

  /** Throws if refused; otherwise says what the reservation has to record. */
  private async check(
    db: Executor,
    userId: string,
    send: Send,
  ): Promise<{ bankDeposit: boolean; waited: boolean }> {
    await this.assertNotBlocked(db, userId);

    const own = eq(sponsoredSends.userId, userId);
    for (const window of SEND_WINDOWS) {
      if (
        (await this.sent(db, and(this.within(window.ms), own))) >= window.max
      ) {
        this.refuse(userId, window.code, window.message);
      }
    }

    const bankDeposit = await this.isBankDeposit(db, userId, send.destination);
    const waited = send.leaving
      ? await this.applyTimeLock(db, userId, send.leaving, bankDeposit)
      : false;
    if (!send.opensAccount || send.feePaid) return { bankDeposit, waited };
    if (await this.newRecipientsSpent(db, userId, bankDeposit)) {
      this.refuse(
        userId,
        'NEW_RECIPIENT_LIMIT',
        'Too many new recipients today. Send to someone you have paid before, or try again tomorrow.',
      );
    }
    return { bankDeposit, waited };
  }

  // Compared on the database's clock, which also wrote created_at.
  private within(ms: number) {
    return sql`${sponsoredSends.createdAt} >= localtimestamp - make_interval(secs => ${ms / 1000}::double precision)`;
  }

  private async sent(
    db: Executor,
    where: ReturnType<typeof and>,
  ): Promise<number> {
    const [row] = await db
      .select({ n: count() })
      .from(sponsoredSends)
      .where(where);
    return row.n;
  }

  private async isBankDeposit(
    db: Executor,
    userId: string,
    destination: string,
  ): Promise<boolean> {
    const [order] = await db
      .select({ id: fiatOrders.id })
      .from(fiatOrders)
      .where(
        and(
          eq(fiatOrders.userId, userId),
          sql`${fiatOrders.payload}->'instructions'->>'depositAddress' = ${destination}`,
        ),
      )
      .limit(1);
    return order !== undefined;
  }

  private async newRecipientsSpent(
    db: Executor,
    userId: string,
    bankDeposit: boolean,
  ): Promise<boolean> {
    const since = this.within(DAY_MS);
    const opened = eq(sponsoredSends.opensAccount, true);
    const mine = await this.sent(
      db,
      and(
        since,
        eq(sponsoredSends.userId, userId),
        opened,
        eq(sponsoredSends.bankDeposit, bankDeposit),
      ),
    );
    const limit = bankDeposit
      ? SEND_LIMITS.newBankDepositsPerDay
      : mine >= SEND_LIMITS.newRecipientsPerDay &&
          // On the caller's executor: inside the reservation that is the
          // connection already holding the send lock, and asking the pool for
          // another while every other reservation waits on that lock can
          // starve it.
          (await this.plus.isMember(userId, db))
        ? SEND_LIMITS.plusNewRecipientsPerDay
        : SEND_LIMITS.newRecipientsPerDay;
    if (mine >= limit) return true;
    if (bankDeposit) return false;
    const everyones = await this.sent(
      db,
      and(since, opened, eq(sponsoredSends.bankDeposit, false)),
    );
    return everyones >= SEND_LIMITS.allNewRecipientsPerDay;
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

/** For the submit routes whose service does not reserve the send itself. */
@Injectable()
export class SponsoredSendGuard implements CanActivate {
  constructor(private readonly limits: SendLimitsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{
      user: { userId: string };
      body?: { signedTxBase64?: unknown };
    }>();
    const signed = String(req.body?.signedTxBase64);
    await this.limits.reserve(req.user.userId, {
      intentId: createHash('sha256').update(signed).digest('hex'),
      destination: '',
      opensAccount: false,
    });
    return true;
  }
}

@Module({
  imports: [PlusModule],
  providers: [SendLimitsService, SponsoredSendGuard],
  exports: [SendLimitsService, SponsoredSendGuard],
})
export class SendLimitsModule {}
