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
import { and, count, eq, inArray, sql } from 'drizzle-orm';
import { DbService } from '../db/db.service';
import { fiatOrders, sponsoredSends, users } from '../db/schema';
import { PlusModule } from '../plus/plus.module';
import { PlusService } from '../plus/plus.service';

const REFUSAL_STATUS = {
  SENDS_BLOCKED: HttpStatus.FORBIDDEN,
  SEND_RATE_LIMIT: HttpStatus.TOO_MANY_REQUESTS,
  DAILY_SEND_LIMIT: HttpStatus.TOO_MANY_REQUESTS,
  NEW_RECIPIENT_LIMIT: HttpStatus.TOO_MANY_REQUESTS,
  SCHEDULE_LIMIT: HttpStatus.TOO_MANY_REQUESTS,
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
  /**
   * A payment signed ahead of time sits on a nonce account Prydd pays about
   * 0.0015 SOL to open. The Consumer's own key can close it and keep that, so
   * these bound what can be lost, not what is expected to be.
   */
  noncesPerDay: 60,
  allNoncesPerDay: 600,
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
  /** Nonce accounts this opens. */
  nonces?: number;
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
      const bankDeposit = await this.check(tx, userId, send);
      await tx.insert(sponsoredSends).values({
        intentId: send.intentId,
        userId,
        opensAccount: send.opensAccount && !send.feePaid,
        bankDeposit,
        nonces: send.nonces ?? 0,
      });
    });
  }

  /**
   * Counts the rent for one account a scheduled payment is about to open. The
   * schedule was counted as one send when it was set up, but its recipient can
   * close their account after every payment and have it opened again.
   * `coveredBy` is an earlier reservation that already counted this opening.
   */
  async reserveOpening(
    userId: string,
    opening: { intentId: string; destination: string; coveredBy?: string },
  ): Promise<void> {
    const { intentId, destination, coveredBy } = opening;
    await this.db.client.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('sponsored_sends'))`,
      );
      const [counted] = await tx
        .select({ intentId: sponsoredSends.intentId })
        .from(sponsoredSends)
        .where(
          and(
            inArray(
              sponsoredSends.intentId,
              coveredBy ? [intentId, coveredBy] : [intentId],
            ),
            eq(sponsoredSends.userId, userId),
            eq(sponsoredSends.opensAccount, true),
          ),
        )
        .limit(1);
      if (counted) return;
      await this.assertNotBlocked(tx, userId);
      const bankDeposit = await this.isBankDeposit(tx, userId, destination);
      await this.assertNewRecipientAllowed(tx, userId, bankDeposit);
      await tx.insert(sponsoredSends).values({
        intentId,
        userId,
        opensAccount: true,
        bankDeposit,
        nonces: 0,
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

  /** Throws if refused; otherwise says whether this pays a bank deposit. */
  private async check(
    db: Executor,
    userId: string,
    send: Send,
  ): Promise<boolean> {
    await this.assertNotBlocked(db, userId);

    const own = eq(sponsoredSends.userId, userId);
    for (const window of SEND_WINDOWS) {
      if (
        (await this.sent(db, and(this.within(window.ms), own))) >= window.max
      ) {
        this.refuse(userId, window.code, window.message);
      }
    }

    if (send.nonces && (await this.noncesSpent(db, userId, send.nonces))) {
      this.refuse(
        userId,
        'SCHEDULE_LIMIT',
        'Too many scheduled payments today. Try again tomorrow.',
      );
    }

    const bankDeposit = await this.isBankDeposit(db, userId, send.destination);
    if (!send.opensAccount || send.feePaid) return bankDeposit;
    await this.assertNewRecipientAllowed(db, userId, bankDeposit);
    return bankDeposit;
  }

  private async assertNewRecipientAllowed(
    db: Executor,
    userId: string,
    bankDeposit: boolean,
  ): Promise<void> {
    if (await this.newRecipientsSpent(db, userId, bankDeposit)) {
      this.refuse(
        userId,
        'NEW_RECIPIENT_LIMIT',
        'Too many new recipients today. Send to someone you have paid before, or try again tomorrow.',
      );
    }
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

  private async noncesSpent(
    db: Executor,
    userId: string,
    more: number,
  ): Promise<boolean> {
    const mine = sql`${sponsoredSends.userId} = ${userId}`;
    const [opened] = await db
      .select({
        everyones: sql`coalesce(sum(${sponsoredSends.nonces}), 0)`.mapWith(
          Number,
        ),
        mine: sql`coalesce(sum(${sponsoredSends.nonces}) filter (where ${mine}), 0)`.mapWith(
          Number,
        ),
      })
      .from(sponsoredSends)
      .where(this.within(DAY_MS));
    return (
      opened.mine + more > SEND_LIMITS.noncesPerDay ||
      opened.everyones + more > SEND_LIMITS.allNoncesPerDay
    );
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
