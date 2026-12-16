import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PublicKey, type VersionedTransaction } from '@solana/web3.js';
import {
  decodeNonceInstruction,
  readTransaction,
  scheduledTransferFee,
  WRAPPED_SOL_MINT,
} from '@prydd/smart-account';
import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm';

import {
  SQUADS_ACCOUNT_STORE,
  type SquadsAccountStore,
} from '../account/account.interface';
import { SpendService } from '../account/spend.service';
import { ReconcilerService } from '../activity/reconciler.service';
import { DbService } from '../db/db.service';
import {
  scheduledTransferRuns,
  scheduledTransfers,
  smartAccounts,
  transfers,
} from '../db/schema';
import { NotificationsService } from '../notifications/notifications.service';
import {
  TOKEN_PRICE_PROVIDER,
  type TokenPriceProvider,
} from '../prices/token-price.interface';
import { usdValueOf } from '../prices/usd-value';
import { SendLimitsService } from '../transfer/send-limits';
import { isValidTimeZone, runDueAt, type Repeat } from './schedule-dates';
import {
  SCHEDULED_CHAIN,
  type ScheduledChain,
  type SendOutcome,
} from './scheduled.interface';

/**
 * How many runs one approval signs ahead, by how often they repeat. One Face
 * ID signs them all; a push asks for the next run of them before they end.
 */
export const RUNS_PER_APPROVAL: Record<Repeat, number> = {
  once: 1,
  daily: 30,
  weekly: 12,
  monthly: 12,
};

/** When this few approved runs are left, the Consumer is asked for more. */
export const TOP_UP_WHEN_LEFT: Record<Repeat, number> = {
  once: 0,
  daily: 7,
  weekly: 2,
  monthly: 1,
};

/** Naira runs need no signature ahead, so this many are simply kept queued. */
const BANK_RUNS_AHEAD = 3;

/** The scheduling fee never exceeds this, in dollars. */
const FEE_CAP_USD = 5;

/** A prepared run nobody signed within this long is abandoned. */
const UNAPPROVED_TTL_MS = 60 * 60 * 1000;

/** A naira run left unapproved this long after it fell due is missed. */
const BANK_DUE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** A run claimed for sending this long ago without a signature is retried. */
const SENDING_STALE_MS = 5 * 60 * 1000;

const SOL_DECIMALS = 9;

export interface CreateWalletSchedule {
  toAddress: string;
  recipientLabel: string;
  mint: string;
  amountRaw: string;
  repeat: Repeat;
  startsAt: string;
  timeZone: string;
}

export interface CreateBankSchedule {
  recipientLabel: string;
  routeId: string;
  bankCode: string;
  accountNumber: string;
  accountName: string;
  bankName?: string;
  logoKey?: string | null;
  amountMinor: string;
  currency: string;
  repeat: Repeat;
  startsAt: string;
  timeZone: string;
}

export interface UnsignedRun {
  id: string;
  sequence: number;
  dueAt: string;
  unsignedTxBase64: string;
}

type ScheduleRow = typeof scheduledTransfers.$inferSelect;
type RunRow = typeof scheduledTransferRuns.$inferSelect;

/**
 * Scheduled payments.
 *
 * A wallet schedule is a run of Spends the Consumer signed at setup with both
 * keys, each pinned to its own durable nonce, which Prydd holds and broadcasts
 * on each date. Prydd adds only the fee payer's signature. It can send the
 * payments that were signed and nothing else, and the Consumer can void any of
 * them alone by closing its nonce with their primary key.
 *
 * A bank schedule cannot work that way, because the naira partner's deposit
 * address lasts minutes, so its runs are reminders: on the day, the Consumer is
 * asked to approve that day's send. Should the partner offer a lasting address
 * per beneficiary, a bank run becomes a wallet run to that address.
 */
@Injectable()
export class ScheduledTransfersService {
  private readonly logger = new Logger(ScheduledTransfersService.name);

  constructor(
    private readonly db: DbService,
    @Inject(SCHEDULED_CHAIN) private readonly chain: ScheduledChain,
    @Inject(SQUADS_ACCOUNT_STORE) private readonly accounts: SquadsAccountStore,
    private readonly spends: SpendService,
    private readonly notifications: NotificationsService,
    private readonly limits: SendLimitsService,
    @Inject(TOKEN_PRICE_PROVIDER) private readonly prices: TokenPriceProvider,
    @Optional() private readonly reconciler?: ReconcilerService,
  ) {}

  // ── fee ────────────────────────────────────────────────────────────

  /** 0.5% of each payment, capped at $5 at today's price, on top of it. */
  async fee(mint: string, amountRaw: string): Promise<string> {
    const amount = parseAmount(amountRaw);
    const decimals = await this.decimalsOf(mint);
    const price = (await this.prices.getUsdPrices([mint])).get(mint);
    const cap =
      price && price.usdPrice > 0
        ? BigInt(Math.floor((FEE_CAP_USD / price.usdPrice) * 10 ** decimals))
        : // Unpriced: the uncapped 0.5%, which is all the phone accepts anyway.
          amount;
    return scheduledTransferFee(amount, cap).toString();
  }

  // ── create ─────────────────────────────────────────────────────────

  async createWallet(
    userId: string,
    req: CreateWalletSchedule,
  ): Promise<{ scheduleId: string; feeRaw: string; runs: UnsignedRun[] }> {
    const startsAt = this.validStart(req.startsAt, req.timeZone);
    try {
      new PublicKey(req.toAddress);
    } catch {
      throw new BadRequestException({
        code: 'INVALID_RECIPIENT',
        message: 'toAddress is not a valid Solana address',
      });
    }
    const account = await this.accounts.findByUserId(userId);
    if (!account) throw new NotFoundException('Account not found');
    if (account.vaultAddress === req.toAddress) {
      throw new BadRequestException({
        code: 'INVALID_RECIPIENT',
        message: 'a schedule cannot pay the Account itself',
      });
    }
    const smartAccountId = await this.smartAccountId(userId);
    const decimals = await this.decimalsOf(req.mint);
    const feeRaw = await this.fee(req.mint, req.amountRaw);
    await this.limits.assertAllowed(userId, {
      destination: req.toAddress,
      opensAccount: true,
      feePaid: false,
    });
    if (req.mint !== WRAPPED_SOL_MINT.toBase58() && BigInt(feeRaw) > 0n) {
      await this.chain.ensureFeeAccount(req.mint);
    }

    const [schedule] = await this.db.client
      .insert(scheduledTransfers)
      .values({
        userId,
        smartAccountId,
        rail: 'wallet',
        recipientLabel: req.recipientLabel,
        toAddress: req.toAddress,
        mint: req.mint,
        decimals,
        amountRaw: parseAmount(req.amountRaw).toString(),
        feeRaw,
        repeat: req.repeat,
        startsAt,
        timeZone: req.timeZone,
      })
      .returning();

    const runs = await this.prepareRuns(schedule, 0);
    return { scheduleId: schedule.id, feeRaw, runs };
  }

  async createBank(
    userId: string,
    req: CreateBankSchedule,
  ): Promise<{ scheduleId: string }> {
    const startsAt = this.validStart(req.startsAt, req.timeZone);
    const smartAccountId = await this.smartAccountId(userId);
    const [schedule] = await this.db.client
      .insert(scheduledTransfers)
      .values({
        userId,
        smartAccountId,
        rail: 'bank',
        recipientLabel: req.recipientLabel,
        bank: {
          routeId: req.routeId,
          bankCode: req.bankCode,
          accountNumber: req.accountNumber,
          accountName: req.accountName,
          bankName: req.bankName,
          logoKey: req.logoKey ?? undefined,
          amountMinor: parseAmount(req.amountMinor).toString(),
          currency: req.currency,
        },
        repeat: req.repeat,
        startsAt,
        timeZone: req.timeZone,
      })
      .returning();
    await this.queueBankRuns(schedule);
    return { scheduleId: schedule.id };
  }

  /**
   * The next run of Spends to sign: after a top-up push, or after a key change
   * left the approved ones unable to execute.
   */
  async extend(
    userId: string,
    scheduleId: string,
  ): Promise<{ scheduleId: string; feeRaw: string; runs: UnsignedRun[] }> {
    const schedule = await this.owned(userId, scheduleId);
    if (schedule.rail !== 'wallet' || schedule.status !== 'active') {
      throw new BadRequestException({
        code: 'NOT_EXTENDABLE',
        message: 'only an active wallet schedule takes more runs',
      });
    }
    const runs = await this.runsOf(schedule.id);
    // Runs signed by a key the Account has since replaced are re-signed in
    // place, under fresh nonces.
    const stale = runs.filter((r) => r.status === 'needs_reapproval');
    for (const run of stale) {
      await this.db.client
        .update(scheduledTransferRuns)
        .set({ status: 'cancelled', updatedAt: new Date() })
        .where(eq(scheduledTransferRuns.id, run.id));
    }
    const pending = runs.filter((r) => r.status === 'awaiting_approval');
    if (pending.length > 0) {
      return {
        scheduleId,
        feeRaw: schedule.feeRaw ?? '0',
        runs: pending.map(toUnsigned),
      };
    }
    if (schedule.repeat === 'once' && stale.length === 0) {
      throw new BadRequestException({
        code: 'NOT_EXTENDABLE',
        message: 'a one-off payment has nothing more to approve',
      });
    }
    const next = Math.max(-1, ...runs.map((r) => r.sequence)) + 1;
    const reapprove = stale.map((r) => r.sequence);
    const prepared = await this.prepareRuns(
      schedule,
      schedule.repeat === 'once' ? 0 : next,
      reapprove,
    );
    return { scheduleId, feeRaw: schedule.feeRaw ?? '0', runs: prepared };
  }

  /**
   * Opens a nonce per run and compiles each run's Spend against it. Nothing
   * here is signed by the Consumer yet, and the nonces stay the fee payer's
   * until they are.
   */
  private async prepareRuns(
    schedule: ScheduleRow,
    firstSequence: number,
    resign: number[] = [],
  ): Promise<UnsignedRun[]> {
    const repeat = schedule.repeat;
    const sequences = resign.length
      ? resign
      : Array.from(
          { length: RUNS_PER_APPROVAL[repeat] },
          (_, i) => firstSequence + i,
        );
    const native = schedule.mint === WRAPPED_SOL_MINT.toBase58();
    const fee = BigInt(schedule.feeRaw ?? '0');
    const built = await this.spends.buildInstructions({
      userId: schedule.userId,
      destination: schedule.toAddress!,
      mint: native ? PublicKey.default.toBase58() : schedule.mint!,
      amountRaw: schedule.amountRaw!,
      decimals: schedule.decimals!,
      // Always both keys. A run signed under the one-key limit could fail on
      // a day the Consumer had already used the limit.
      bothKeys: true,
      ...(fee > 0n ? { feeRaw: fee.toString() } : {}),
    });

    const nonces = await this.chain.openNonces(sequences.length);
    const now = new Date();
    const out: UnsignedRun[] = [];
    for (const [i, sequence] of sequences.entries()) {
      const compiled = await this.chain.compileOnNonce({
        instructions: built.instructions,
        nonce: nonces[i],
        primarySigner: built.primarySigner,
      });
      const dueAt = runDueAt(
        schedule.startsAt,
        schedule.timeZone,
        repeat,
        sequence,
      );
      const [run] = await this.db.client
        .insert(scheduledTransferRuns)
        .values({
          scheduleId: schedule.id,
          sequence,
          dueAt,
          status: 'awaiting_approval',
          nonceAddress: nonces[i].address,
          messageBase64: compiled.messageBase64,
          unsignedTxBase64: compiled.unsignedTxBase64,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [
            scheduledTransferRuns.scheduleId,
            scheduledTransferRuns.sequence,
          ],
          set: {
            dueAt,
            status: 'awaiting_approval',
            nonceAddress: nonces[i].address,
            messageBase64: compiled.messageBase64,
            unsignedTxBase64: compiled.unsignedTxBase64,
            signedTxBase64: null,
            failureReason: null,
            rentReclaimedAt: null,
            updatedAt: now,
          },
        })
        .returning();
      out.push(toUnsigned(run));
    }
    this.logger.log(
      `scheduled.prepared schedule=${schedule.id} runs=${out.length}`,
    );
    return out;
  }

  // ── approve ────────────────────────────────────────────────────────

  /**
   * Takes back the runs the phone signed. Each must be the exact message that
   * was prepared, carrying both of the Account's signatures; only then are the
   * nonces handed to the primary signer, which is what makes them cancellable
   * by the Consumer alone.
   */
  async approve(
    userId: string,
    scheduleId: string,
    signed: { runId: string; signedTxBase64: string }[],
  ): Promise<{ approved: number }> {
    const schedule = await this.owned(userId, scheduleId);
    const account = await this.accounts.findByUserId(userId);
    if (!account) throw new NotFoundException('Account not found');
    const runs = await this.runsOf(schedule.id);
    const byId = new Map(runs.map((r) => [r.id, r]));

    const accepted: { run: RunRow; signedTxBase64: string }[] = [];
    for (const entry of signed) {
      const run = byId.get(entry.runId);
      if (!run || run.status !== 'awaiting_approval') {
        throw new BadRequestException({
          code: 'RUN_NOT_PENDING',
          message: `run ${entry.runId} is not waiting for approval`,
        });
      }
      assertSignedBy(entry.signedTxBase64, run.messageBase64!, [
        account.primarySigner,
        account.approvalSigner,
      ]);
      accepted.push({ run, signedTxBase64: entry.signedTxBase64 });
    }
    if (accepted.length === 0) return { approved: 0 };

    await this.chain.handOver(
      accepted.map((a) => a.run.nonceAddress!),
      account.primarySigner,
    );
    const now = new Date();
    for (const { run, signedTxBase64 } of accepted) {
      await this.db.client
        .update(scheduledTransferRuns)
        .set({ status: 'approved', signedTxBase64, updatedAt: now })
        .where(eq(scheduledTransferRuns.id, run.id));
    }
    await this.db.client
      .update(scheduledTransfers)
      .set({
        primarySigner: account.primarySigner,
        approvalSigner: account.approvalSigner,
        topUpRequestedAt: null,
      })
      .where(eq(scheduledTransfers.id, schedule.id));
    this.logger.log(
      `scheduled.approved schedule=${schedule.id} runs=${accepted.length}`,
    );
    return { approved: accepted.length };
  }

  // ── cancel ─────────────────────────────────────────────────────────

  /**
   * Stops the schedule here at once, and returns a close for every nonce the
   * primary signer holds. Signing those (silently, on the phone) is what makes
   * the cancellation final on chain, and returns the rent.
   */
  async cancel(
    userId: string,
    scheduleId: string,
  ): Promise<{ closes: { runId: string; unsignedTxBase64: string }[] }> {
    const schedule = await this.owned(userId, scheduleId);
    const account = await this.accounts.findByUserId(userId);
    const now = new Date();
    await this.db.client
      .update(scheduledTransfers)
      .set({ status: 'cancelled', cancelledAt: now })
      .where(eq(scheduledTransfers.id, schedule.id));

    const open = (await this.runsOf(schedule.id)).filter((r) =>
      ['awaiting_approval', 'approved', 'needs_reapproval', 'due'].includes(
        r.status,
      ),
    );
    await this.markCancelled(open.map((r) => r.id));

    const closes: { runId: string; unsignedTxBase64: string }[] = [];
    for (const run of open) {
      if (!run.nonceAddress) continue;
      if (await this.chain.reclaim(run.nonceAddress)) {
        await this.markReclaimed(run.id);
        continue;
      }
      if (!account) continue;
      const close = await this.chain.prepareClose(
        run.nonceAddress,
        account.primarySigner,
      );
      if (close) {
        closes.push({
          runId: run.id,
          unsignedTxBase64: close.unsignedTxBase64,
        });
      }
    }
    return { closes };
  }

  /** Broadcasts the closes the phone signed, after checking each is one. */
  async confirmCancel(
    userId: string,
    scheduleId: string,
    signed: { runId: string; signedTxBase64: string }[],
  ): Promise<{ closed: number }> {
    const schedule = await this.owned(userId, scheduleId);
    const runs = new Map(
      (await this.runsOf(schedule.id)).map((r) => [r.id, r]),
    );
    let closed = 0;
    for (const entry of signed) {
      const run = runs.get(entry.runId);
      if (!run?.nonceAddress || run.status !== 'cancelled') continue;
      assertIsClose(
        entry.signedTxBase64,
        run.nonceAddress,
        this.chain.feePayer,
      );
      const outcome = await this.chain.send(entry.signedTxBase64);
      if (outcome.kind === 'sent') {
        await this.markReclaimed(run.id);
        closed++;
      }
    }
    return { closed };
  }

  // ── bank ───────────────────────────────────────────────────────────

  /** The Consumer approved a due naira run through the ordinary bank send. */
  async bankSent(
    userId: string,
    runId: string,
    fiatOrderId: string,
  ): Promise<void> {
    const [row] = await this.db.client
      .select({ run: scheduledTransferRuns, schedule: scheduledTransfers })
      .from(scheduledTransferRuns)
      .innerJoin(
        scheduledTransfers,
        eq(scheduledTransfers.id, scheduledTransferRuns.scheduleId),
      )
      .where(eq(scheduledTransferRuns.id, runId))
      .limit(1);
    if (!row || row.schedule.userId !== userId) {
      throw new NotFoundException('Run not found');
    }
    if (row.run.status !== 'due') {
      throw new BadRequestException({
        code: 'RUN_NOT_DUE',
        message: 'this run is not waiting to be sent',
      });
    }
    await this.db.client
      .update(scheduledTransferRuns)
      .set({ status: 'sent', fiatOrderId, updatedAt: new Date() })
      .where(eq(scheduledTransferRuns.id, runId));
    await this.queueBankRuns(row.schedule);
  }

  // ── read ───────────────────────────────────────────────────────────

  async list(userId: string) {
    const schedules = await this.db.client
      .select()
      .from(scheduledTransfers)
      .where(
        and(
          eq(scheduledTransfers.userId, userId),
          inArray(scheduledTransfers.status, ['active', 'ended']),
        ),
      )
      .orderBy(asc(scheduledTransfers.createdAt));
    const runs = schedules.length
      ? await this.db.client
          .select()
          .from(scheduledTransferRuns)
          .where(
            inArray(
              scheduledTransferRuns.scheduleId,
              schedules.map((s) => s.id),
            ),
          )
          .orderBy(asc(scheduledTransferRuns.sequence))
      : [];
    return {
      schedules: schedules
        .map((s) =>
          view(
            s,
            runs.filter((r) => r.scheduleId === s.id),
          ),
        )
        // Abandoned before approval: nothing the Consumer set up.
        .filter((s) => s.runs.some((r) => r.status !== 'awaiting_approval')),
    };
  }

  async get(userId: string, scheduleId: string) {
    const schedule = await this.owned(userId, scheduleId);
    return view(schedule, await this.runsOf(schedule.id));
  }

  // ── the job ────────────────────────────────────────────────────────

  /** One pass of everything time moves forward. Each step stands alone. */
  async tick(now = new Date()): Promise<void> {
    const steps: [string, () => Promise<void>][] = [
      ['send_due', () => this.sendDue(now)],
      ['bank_due', () => this.openBankDue(now)],
      ['reclaim', () => this.reclaimRent(now)],
      ['top_up', () => this.askForTopUps()],
      ['end', () => this.endFinished()],
    ];
    for (const [name, step] of steps) {
      try {
        await step();
      } catch (err) {
        this.logger.error(
          `scheduled.tick_failed step=${name}`,
          err instanceof Error ? err.stack : String(err),
        );
      }
    }
  }

  private async sendDue(now: Date): Promise<void> {
    // A run claimed by a pass that died before broadcasting. Retrying it is
    // safe: the nonce lets the signed transaction land at most once.
    await this.db.client
      .update(scheduledTransferRuns)
      .set({ status: 'approved', updatedAt: now })
      .where(
        and(
          eq(scheduledTransferRuns.status, 'sending'),
          lte(
            scheduledTransferRuns.updatedAt,
            new Date(now.getTime() - SENDING_STALE_MS),
          ),
        ),
      );

    const due = await this.db.client
      .select({ run: scheduledTransferRuns, schedule: scheduledTransfers })
      .from(scheduledTransferRuns)
      .innerJoin(
        scheduledTransfers,
        eq(scheduledTransfers.id, scheduledTransferRuns.scheduleId),
      )
      .where(
        and(
          eq(scheduledTransferRuns.status, 'approved'),
          eq(scheduledTransfers.rail, 'wallet'),
          eq(scheduledTransfers.status, 'active'),
          lte(scheduledTransferRuns.dueAt, now),
        ),
      )
      .orderBy(asc(scheduledTransferRuns.dueAt))
      .limit(50);

    for (const { run, schedule } of due) {
      const [claimed] = await this.db.client
        .update(scheduledTransferRuns)
        .set({ status: 'sending', updatedAt: now })
        .where(
          and(
            eq(scheduledTransferRuns.id, run.id),
            eq(scheduledTransferRuns.status, 'approved'),
          ),
        )
        .returning();
      if (!claimed) continue;
      await this.sendRun(claimed, schedule, now);
    }
  }

  private async sendRun(
    run: RunRow,
    schedule: ScheduleRow,
    now: Date,
  ): Promise<void> {
    const account = await this.accounts.findByUserId(schedule.userId);
    if (
      !account ||
      account.primarySigner !== schedule.primarySigner ||
      account.approvalSigner !== schedule.approvalSigner
    ) {
      await this.markNeedsReapproval(schedule);
      return;
    }

    let outcome: SendOutcome;
    try {
      outcome = await this.chain.send(run.signedTxBase64!);
    } catch (err) {
      // The network, not the payment. Back in the queue for the next pass.
      this.logger.warn(
        `scheduled.send_unreachable run=${run.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
      await this.db.client
        .update(scheduledTransferRuns)
        .set({ status: 'approved', updatedAt: now })
        .where(eq(scheduledTransferRuns.id, run.id));
      return;
    }

    if (outcome.kind === 'refused') {
      // Not retried: a short balance on the day is the Consumer's to fix, and
      // trying again until it fits would send the payment at a time they did
      // not choose. The signed run stays valid if they want to send it.
      await this.db.client
        .update(scheduledTransferRuns)
        .set({
          status: 'failed',
          failureReason: outcome.reason,
          updatedAt: now,
        })
        .where(eq(scheduledTransferRuns.id, run.id));
      await this.notifications.notifyScheduled(schedule.userId, {
        scheduleId: schedule.id,
        title: `Your payment to ${schedule.recipientLabel} did not go out`,
        body:
          outcome.reason === 'insufficient_balance'
            ? 'There was not enough in your account. Add money, then send it from Scheduled transfers.'
            : 'Open Scheduled transfers to see what happened.',
      });
      this.logger.warn(
        `scheduled.run_failed run=${run.id} reason=${outcome.reason}`,
      );
      return;
    }

    // Recorded as sent before anything else can fail. A run left claimed
    // would be retried, and a retry of a Spend that already landed is refused
    // on its spent nonce, which would read as a failed payment.
    await this.db.client
      .update(scheduledTransferRuns)
      .set({ status: 'sent', signature: outcome.signature, updatedAt: now })
      .where(eq(scheduledTransferRuns.id, run.id));
    try {
      const transferId = await this.recordTransfer(
        run,
        schedule,
        outcome.signature,
      );
      await this.db.client
        .update(scheduledTransferRuns)
        .set({ transferId })
        .where(eq(scheduledTransferRuns.id, run.id));
    } catch (err) {
      // The webhook writes the row from the chain anyway; this one only
      // gets there first.
      this.logger.warn(
        `scheduled.record_failed run=${run.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    this.reconciler?.armPendingCheck();
    this.logger.log(
      `scheduled.run_sent run=${run.id} signature=${outcome.signature}`,
    );
  }

  /**
   * Retries a failed run now, at the Consumer's request: the same signed
   * Spend, which is still valid because a refused simulation moved nothing.
   */
  async retry(userId: string, runId: string): Promise<{ status: string }> {
    const [row] = await this.db.client
      .select({ run: scheduledTransferRuns, schedule: scheduledTransfers })
      .from(scheduledTransferRuns)
      .innerJoin(
        scheduledTransfers,
        eq(scheduledTransfers.id, scheduledTransferRuns.scheduleId),
      )
      .where(eq(scheduledTransferRuns.id, runId))
      .limit(1);
    if (!row || row.schedule.userId !== userId) {
      throw new NotFoundException('Run not found');
    }
    if (row.run.status !== 'failed' || !row.run.signedTxBase64) {
      throw new BadRequestException({
        code: 'RUN_NOT_FAILED',
        message: 'only a failed run can be sent again',
      });
    }
    const now = new Date();
    const [claimed] = await this.db.client
      .update(scheduledTransferRuns)
      .set({ status: 'sending', updatedAt: now })
      .where(
        and(
          eq(scheduledTransferRuns.id, runId),
          eq(scheduledTransferRuns.status, 'failed'),
        ),
      )
      .returning();
    if (claimed) await this.sendRun(claimed, row.schedule, now);
    const [after] = await this.db.client
      .select({ status: scheduledTransferRuns.status })
      .from(scheduledTransferRuns)
      .where(eq(scheduledTransferRuns.id, runId));
    return { status: after?.status ?? 'failed' };
  }

  /** The send, as Activity shows it, written as the Send flow writes one. */
  private async recordTransfer(
    run: RunRow,
    schedule: ScheduleRow,
    signature: string,
  ): Promise<string | null> {
    const account = await this.accounts.findByUserId(schedule.userId);
    if (!account) return null;
    const now = new Date();
    let usdValue: string | null = null;
    try {
      usdValue = await usdValueOf(
        this.prices,
        schedule.mint!,
        BigInt(schedule.amountRaw!),
        schedule.decimals,
      );
    } catch {
      usdValue = null;
    }
    const [row] = await this.db.client
      .insert(transfers)
      .values({
        smartAccountId: schedule.smartAccountId,
        intentId: `scheduled:${run.id}`,
        signature,
        direction: 'SEND',
        mint: schedule.mint!,
        amountRaw: schedule.amountRaw!,
        fromAddress: account.vaultAddress,
        toAddress: schedule.toAddress!,
        status: 'PENDING',
        submittedAt: now,
        usdValue,
        usdPricedAt: usdValue === null ? null : now,
      })
      .onConflictDoUpdate({
        target: [
          transfers.smartAccountId,
          transfers.signature,
          transfers.mint,
          transfers.fromAddress,
          transfers.toAddress,
          transfers.amountRaw,
          transfers.legIndex,
        ],
        set: {
          intentId: sql`COALESCE(${transfers.intentId}, excluded.intent_id)`,
          submittedAt: sql`COALESCE(${transfers.submittedAt}, excluded.submitted_at)`,
        },
      })
      .returning({ id: transfers.id });
    return row?.id ?? null;
  }

  private async markNeedsReapproval(schedule: ScheduleRow): Promise<void> {
    const now = new Date();
    const flipped = await this.db.client
      .update(scheduledTransferRuns)
      .set({
        status: 'needs_reapproval',
        failureReason: 'signer_changed',
        updatedAt: now,
      })
      .where(
        and(
          eq(scheduledTransferRuns.scheduleId, schedule.id),
          inArray(scheduledTransferRuns.status, ['approved', 'sending']),
        ),
      )
      .returning({ id: scheduledTransferRuns.id });
    if (flipped.length === 0) return;
    await this.notifications.notifyScheduled(schedule.userId, {
      scheduleId: schedule.id,
      title: `Approve your payments to ${schedule.recipientLabel} again`,
      body: 'Your keys changed, so the payments you set up need approving once more.',
    });
    this.logger.warn(
      `scheduled.needs_reapproval schedule=${schedule.id} runs=${flipped.length}`,
    );
  }

  private async openBankDue(now: Date): Promise<void> {
    const due = await this.db.client
      .select({ run: scheduledTransferRuns, schedule: scheduledTransfers })
      .from(scheduledTransferRuns)
      .innerJoin(
        scheduledTransfers,
        eq(scheduledTransfers.id, scheduledTransferRuns.scheduleId),
      )
      .where(
        and(
          eq(scheduledTransferRuns.status, 'approved'),
          eq(scheduledTransfers.rail, 'bank'),
          eq(scheduledTransfers.status, 'active'),
          lte(scheduledTransferRuns.dueAt, now),
        ),
      )
      .limit(100);
    for (const { run, schedule } of due) {
      await this.db.client
        .update(scheduledTransferRuns)
        .set({ status: 'due', updatedAt: now })
        .where(eq(scheduledTransferRuns.id, run.id));
      await this.notifications.notifyScheduled(schedule.userId, {
        scheduleId: schedule.id,
        title: `Your bank send to ${schedule.recipientLabel} is due today`,
        body: "Tap to send it at today's rate.",
      });
    }

    const missed = await this.db.client
      .update(scheduledTransferRuns)
      .set({ status: 'missed', updatedAt: now })
      .where(
        and(
          eq(scheduledTransferRuns.status, 'due'),
          lte(
            scheduledTransferRuns.dueAt,
            new Date(now.getTime() - BANK_DUE_WINDOW_MS),
          ),
        ),
      )
      .returning({ scheduleId: scheduledTransferRuns.scheduleId });
    for (const scheduleId of new Set(missed.map((m) => m.scheduleId))) {
      const [schedule] = await this.db.client
        .select()
        .from(scheduledTransfers)
        .where(eq(scheduledTransfers.id, scheduleId));
      if (schedule) await this.queueBankRuns(schedule);
    }
  }

  /**
   * Rent comes back from every nonce that is done with: one a run used, once
   * the fee payer holds it; one prepared but never signed; one left on a run
   * that was cancelled before it was handed over.
   */
  private async reclaimRent(now: Date): Promise<void> {
    const abandonedBefore = new Date(now.getTime() - UNAPPROVED_TTL_MS);
    const abandoned = await this.db.client
      .update(scheduledTransferRuns)
      .set({ status: 'cancelled', updatedAt: now })
      .where(
        and(
          eq(scheduledTransferRuns.status, 'awaiting_approval'),
          lte(scheduledTransferRuns.createdAt, abandonedBefore),
        ),
      )
      .returning({ id: scheduledTransferRuns.id });
    if (abandoned.length) {
      this.logger.log(`scheduled.abandoned runs=${abandoned.length}`);
    }

    const done = await this.db.client
      .select()
      .from(scheduledTransferRuns)
      .where(
        and(
          inArray(scheduledTransferRuns.status, ['sent', 'cancelled']),
          sql`${scheduledTransferRuns.nonceAddress} IS NOT NULL`,
          sql`${scheduledTransferRuns.rentReclaimedAt} IS NULL`,
          // Not in the blockhash the nonce last moved under, which the runtime
          // refuses to close.
          lte(
            scheduledTransferRuns.updatedAt,
            new Date(now.getTime() - 60_000),
          ),
        ),
      )
      .limit(50);
    for (const run of done) {
      try {
        if (await this.chain.reclaim(run.nonceAddress!)) {
          await this.markReclaimed(run.id);
        }
      } catch (err) {
        this.logger.warn(
          `scheduled.reclaim_failed run=${run.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  private async askForTopUps(): Promise<void> {
    const schedules = await this.db.client
      .select()
      .from(scheduledTransfers)
      .where(
        and(
          eq(scheduledTransfers.rail, 'wallet'),
          eq(scheduledTransfers.status, 'active'),
          sql`${scheduledTransfers.repeat} <> 'once'`,
          sql`${scheduledTransfers.topUpRequestedAt} IS NULL`,
        ),
      );
    for (const schedule of schedules) {
      const runs = await this.runsOf(schedule.id);
      if (!runs.some((r) => r.status === 'sent')) continue;
      const left = runs.filter((r) => r.status === 'approved').length;
      if (left > TOP_UP_WHEN_LEFT[schedule.repeat]) continue;
      await this.db.client
        .update(scheduledTransfers)
        .set({ topUpRequestedAt: new Date() })
        .where(eq(scheduledTransfers.id, schedule.id));
      await this.notifications.notifyScheduled(schedule.userId, {
        scheduleId: schedule.id,
        title: `Keep paying ${schedule.recipientLabel}`,
        body:
          left === 0
            ? 'Your approved payments have run out. Approve the next ones to keep it going.'
            : `${left} approved ${left === 1 ? 'payment is' : 'payments are'} left. Approve the next ones with one Face ID.`,
      });
    }
  }

  private async endFinished(): Promise<void> {
    await this.db.client.execute(sql`
      UPDATE ${scheduledTransfers} SET status = 'ended'
      WHERE ${scheduledTransfers.status} = 'active'
        AND ${scheduledTransfers.repeat} = 'once'
        AND NOT EXISTS (
          SELECT 1 FROM ${scheduledTransferRuns}
          WHERE ${scheduledTransferRuns.scheduleId} = ${scheduledTransfers.id}
            AND ${scheduledTransferRuns.status} NOT IN ('sent', 'cancelled', 'missed')
        )
    `);
  }

  private async queueBankRuns(schedule: ScheduleRow): Promise<void> {
    if (schedule.status !== 'active') return;
    const runs = await this.runsOf(schedule.id);
    if (schedule.repeat === 'once' && runs.length > 0) return;
    const waiting = runs.filter((r) =>
      ['approved', 'due'].includes(r.status),
    ).length;
    const target = schedule.repeat === 'once' ? 1 : BANK_RUNS_AHEAD;
    let next = Math.max(-1, ...runs.map((r) => r.sequence)) + 1;
    const now = new Date();
    for (let i = waiting; i < target; i++, next++) {
      await this.db.client
        .insert(scheduledTransferRuns)
        .values({
          scheduleId: schedule.id,
          sequence: next,
          dueAt: runDueAt(
            schedule.startsAt,
            schedule.timeZone,
            schedule.repeat,
            next,
          ),
          status: 'approved',
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing();
    }
  }

  // ── helpers ────────────────────────────────────────────────────────

  private async owned(
    userId: string,
    scheduleId: string,
  ): Promise<ScheduleRow> {
    const [schedule] = await this.db.client
      .select()
      .from(scheduledTransfers)
      .where(
        and(
          eq(scheduledTransfers.id, scheduleId),
          eq(scheduledTransfers.userId, userId),
        ),
      )
      .limit(1);
    if (!schedule) throw new NotFoundException('Schedule not found');
    return schedule;
  }

  private runsOf(scheduleId: string): Promise<RunRow[]> {
    return this.db.client
      .select()
      .from(scheduledTransferRuns)
      .where(eq(scheduledTransferRuns.scheduleId, scheduleId))
      .orderBy(asc(scheduledTransferRuns.sequence));
  }

  private async smartAccountId(userId: string): Promise<string> {
    const [row] = await this.db.client
      .select({ id: smartAccounts.id })
      .from(smartAccounts)
      .where(eq(smartAccounts.userId, userId))
      .limit(1);
    if (!row) throw new NotFoundException('Wallet not found');
    return row.id;
  }

  private async decimalsOf(mint: string): Promise<number> {
    if (mint === WRAPPED_SOL_MINT.toBase58()) return SOL_DECIMALS;
    try {
      return await this.spends.mintDecimals(mint);
    } catch {
      throw new BadRequestException({
        code: 'UNSUPPORTED_MINT',
        message: `mint ${mint} is not a token`,
      });
    }
  }

  private validStart(startsAt: string, timeZone: string): Date {
    if (!isValidTimeZone(timeZone)) {
      throw new BadRequestException({
        code: 'INVALID_TIME_ZONE',
        message: 'timeZone is not an IANA zone',
      });
    }
    const start = new Date(startsAt);
    if (
      Number.isNaN(start.getTime()) ||
      start.getTime() < Date.now() - 60_000
    ) {
      throw new BadRequestException({
        code: 'INVALID_START',
        message: 'startsAt must be a time in the future',
      });
    }
    return start;
  }

  private async markCancelled(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.db.client
      .update(scheduledTransferRuns)
      .set({ status: 'cancelled', updatedAt: new Date() })
      .where(inArray(scheduledTransferRuns.id, ids));
  }

  private async markReclaimed(id: string): Promise<void> {
    await this.db.client
      .update(scheduledTransferRuns)
      .set({ rentReclaimedAt: new Date() })
      .where(eq(scheduledTransferRuns.id, id));
  }
}

function parseAmount(raw: string): bigint {
  let amount: bigint;
  try {
    amount = BigInt(raw);
  } catch {
    throw new BadRequestException({
      code: 'INVALID_AMOUNT',
      message: 'amount must be an integer string',
    });
  }
  if (amount <= 0n) {
    throw new BadRequestException({
      code: 'INVALID_AMOUNT',
      message: 'amount must be more than zero',
    });
  }
  return amount;
}

function toUnsigned(run: RunRow): UnsignedRun {
  return {
    id: run.id,
    sequence: run.sequence,
    dueAt: run.dueAt.toISOString(),
    unsignedTxBase64: run.unsignedTxBase64!,
  };
}

/**
 * Signing only adds signatures, so what came back must carry the prepared
 * message byte for byte, signed by each of the Account's two keys.
 */
export function assertSignedBy(
  signedTxBase64: string,
  messageBase64: string,
  signers: string[],
): void {
  let tx: VersionedTransaction;
  try {
    tx = readTransaction(Buffer.from(signedTxBase64, 'base64'));
  } catch {
    throw new BadRequestException({
      code: 'INTENT_MISMATCH',
      message: 'not a valid transaction',
    });
  }
  if (
    Buffer.from(tx.message.serialize()).toString('base64') !== messageBase64
  ) {
    throw new BadRequestException({
      code: 'INTENT_MISMATCH',
      message: 'signed transaction does not match the prepared run',
    });
  }
  const keys = tx.message.staticAccountKeys;
  for (const signer of signers) {
    const index = keys.findIndex((k) => k.toBase58() === signer);
    const signature = index >= 0 ? tx.signatures[index] : undefined;
    if (
      index < 0 ||
      index >= tx.message.header.numRequiredSignatures ||
      !signature ||
      signature.every((b) => b === 0)
    ) {
      throw new BadRequestException({
        code: 'INTENT_MISMATCH',
        message: 'a run is missing one of the Account’s signatures',
      });
    }
  }
}

/** A cancellation is one instruction: this nonce closed into the fee payer. */
export function assertIsClose(
  signedTxBase64: string,
  nonce: string,
  feePayer: string,
): void {
  const tx = readTransaction(Buffer.from(signedTxBase64, 'base64'));
  const keys = tx.message.staticAccountKeys;
  const instructions = tx.message.compiledInstructions;
  const only = instructions.length === 1 ? instructions[0] : undefined;
  const read = only
    ? decodeNonceInstruction(
        only.accountKeyIndexes.map((i) => keys[i]),
        only.data,
      )
    : null;
  if (
    keys[0]?.toBase58() !== feePayer ||
    read?.kind !== 'withdraw' ||
    read.nonce.toBase58() !== nonce ||
    read.to.toBase58() !== feePayer
  ) {
    throw new BadRequestException({
      code: 'INTENT_MISMATCH',
      message: 'not a close of this run’s nonce',
    });
  }
}

function view(schedule: ScheduleRow, runs: RunRow[]) {
  const upcoming = runs.filter((r) =>
    ['approved', 'due', 'failed', 'needs_reapproval'].includes(r.status),
  );
  return {
    id: schedule.id,
    rail: schedule.rail,
    recipientLabel: schedule.recipientLabel,
    toAddress: schedule.toAddress,
    mint: schedule.mint,
    decimals: schedule.decimals,
    amountRaw: schedule.amountRaw,
    feeRaw: schedule.feeRaw,
    bank: schedule.bank
      ? {
          bankCode: schedule.bank.bankCode,
          accountNumber: schedule.bank.accountNumber,
          accountName: schedule.bank.accountName,
          bankName: schedule.bank.bankName ?? null,
          logoKey: schedule.bank.logoKey ?? null,
          amountMinor: schedule.bank.amountMinor,
          currency: schedule.bank.currency,
          routeId: schedule.bank.routeId,
        }
      : null,
    repeat: schedule.repeat,
    startsAt: schedule.startsAt.toISOString(),
    timeZone: schedule.timeZone,
    status: schedule.status,
    approvedLeft: runs.filter((r) => r.status === 'approved').length,
    needsReapproval: runs.some((r) => r.status === 'needs_reapproval'),
    nextRunAt:
      upcoming
        .filter((r) => r.status === 'approved' || r.status === 'due')
        .map((r) => r.dueAt.toISOString())
        .sort()[0] ?? null,
    runs: runs
      .filter((r) => r.status !== 'awaiting_approval')
      .map((r) => ({
        id: r.id,
        sequence: r.sequence,
        dueAt: r.dueAt.toISOString(),
        status: r.status === 'sending' ? 'approved' : r.status,
        failureReason: r.failureReason,
        signature: r.signature,
        transferId: r.transferId,
      })),
  };
}
