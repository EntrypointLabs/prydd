import { createId } from '@paralleldrive/cuid2';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ASSOCIATED_TOKEN_PROGRAM_ID } from '@solana/spl-token';
import {
  PublicKey,
  SystemProgram,
  type VersionedTransaction,
} from '@solana/web3.js';
import {
  decodeNonceInstruction,
  readTransaction,
  scheduledTransferFee,
  WRAPPED_SOL_MINT,
} from '@prydd/smart-account';
import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';

import {
  SQUADS_ACCOUNT_STORE,
  type SquadsAccountStore,
} from '../account/account.interface';
import { type BuiltSpend, SpendService } from '../account/spend.service';
import { ReconcilerService } from '../activity/reconciler.service';
import { DbService } from '../db/db.service';
import type { JobPass } from '../db/idle-job-gate';
import {
  fiatOrders,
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
import { SendLimitsService, SendRefusedError } from '../transfer/send-limits';
import { waitPhrase } from '../transfer/time-lock';
import { isValidTimeZone, runDueAt, type Repeat } from './schedule-dates';
import {
  SCHEDULED_CHAIN,
  type BroadcastResult,
  type OpenedNonce,
  type ScheduledChain,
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
const DAY_MS = 24 * 60 * 60 * 1000;
const BANK_RUNS_AHEAD = 3;

/** The scheduling fee never exceeds this, in dollars. */
const FEE_CAP_USD = 5;

/** What opening a new recipient's token account costs, in dollars. */
const OPENING_FEE_USD = 0.1;

/** How far the price may move between the quote on screen and the setup. */
const QUOTE_DRIFT_PERCENT = 10n;

/** A prepared run nobody signed within this long is abandoned. */
const UNAPPROVED_TTL_MS = 60 * 60 * 1000;

/** A naira run left unapproved this long after it fell due is missed. */
const BANK_DUE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** A run claimed for sending this long ago without a signature is retried. */
const SENDING_STALE_MS = 5 * 60 * 1000;

/** A broadcast the chain has not seen is broadcast again this often. */
const REBROADCAST_MS = 45 * 1000;

/** How long one preparation of runs is left alone before another may take over. */
const PREPARING_LEASE_MS = 3 * 60 * 1000;

/** How long an approval has to hand its nonces over before the job does it. */
const HAND_OVER_LEASE_MS = 60 * 1000;

/** How long a held payment that went out is still listed, so a phone sees it go. */
const HELD_DONE_FOR_MS = 10 * 60 * 1000;

/** How often, and how many times, the chain is asked whether one landed. */
const HELD_CHECK_MS = 2_000;
const HELD_CHECKS = 10;

const LIVE_STATUSES: RunRow['status'][] = [
  'awaiting_approval',
  'approving',
  'approved',
  'needs_reapproval',
  'due',
  'failed',
];

const SOL_DECIMALS = 9;

export interface CreateWalletSchedule {
  toAddress: string;
  recipientLabel: string;
  mint: string;
  amountRaw: string;
  repeat: Repeat;
  startsAt: string;
  timeZone: string;
  /** The opening fee the Consumer was shown. */
  openingFeeRaw?: string;
}

export type HoldRequest = Pick<
  CreateWalletSchedule,
  'toAddress' | 'recipientLabel' | 'mint' | 'amountRaw'
> & { delaySeconds: number; openingFeeRaw?: string };

export interface CreateBankSchedule {
  id?: string;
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
  /** Paid on top of the scheduling fee, by the run that opens the account. */
  openingFeeRaw: string | null;
}

type ScheduleRow = typeof scheduledTransfers.$inferSelect;
type RunRow = typeof scheduledTransferRuns.$inferSelect;
type Tx = Parameters<Parameters<DbService['client']['transaction']>[0]>[0];
type Signers = { primarySigner: string; approvalSigner: string };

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

  /** What a schedule to this recipient would charge. */
  async quote(req: {
    mint: string;
    amountRaw: string;
    toAddress?: string;
  }): Promise<{ feeRaw: string; openingFeeRaw: string }> {
    const feeRaw = await this.fee(req.mint, req.amountRaw);
    const opens =
      req.toAddress !== undefined &&
      req.mint !== WRAPPED_SOL_MINT.toBase58() &&
      (await this.spends.lacksTokenAccount(
        req.mint,
        parseAddress(req.toAddress),
      ));
    return {
      feeRaw,
      openingFeeRaw: opens
        ? await this.openingFee(req.mint, await this.decimalsOf(req.mint))
        : '0',
    };
  }

  /**
   * Charged by the payment that opens the recipient's account, so Prydd never
   * fronts the rent and no payment is held back by a daily limit.
   */
  private async openingFee(
    mint: string,
    decimals: number,
    agreedRaw?: string,
  ): Promise<string> {
    const price = (await this.prices.getUsdPrices([mint])).get(mint)?.usdPrice;
    if (!price || price <= 0) {
      throw new ServiceUnavailableException({
        code: 'PRICE_UNAVAILABLE',
        message: 'We could not get a price for this token. Try again shortly.',
      });
    }
    const usd = Math.abs(price - 1) < 0.02 ? 1 : price;
    const fee = BigInt(Math.ceil((OPENING_FEE_USD / usd) * 10 ** decimals));
    const agreed = agreedRaw === undefined ? fee : BigInt(agreedRaw);
    const near =
      agreed * 100n >= fee * (100n - QUOTE_DRIFT_PERCENT) && agreed <= fee;
    return (near ? agreed : fee).toString();
  }

  // ── create ─────────────────────────────────────────────────────────

  async createWallet(
    userId: string,
    req: CreateWalletSchedule,
  ): Promise<{ scheduleId: string; feeRaw: string; runs: UnsignedRun[] }> {
    const startsAt = this.validStart(req.startsAt, req.timeZone);
    const feeRaw = await this.fee(req.mint, req.amountRaw);
    return this.prepareWallet(userId, req, { startsAt, feeRaw });
  }

  /**
   * A single send that waits before it goes out, so its sender can still stop
   * it. The wait itself is free. Past the free new recipients it charges what a
   * send without the wait does, out of the amount.
   */
  async hold(
    userId: string,
    req: HoldRequest,
  ): Promise<{
    scheduleId: string;
    feeRaw: string;
    runs: UnsignedRun[];
  }> {
    const lock = await this.limits.timeLockAllowance(userId);
    const seconds = Math.max(req.delaySeconds, lock?.delaySeconds ?? 0);
    const openingFeeRaw = await this.heldOpeningFee(userId, req);
    const amountRaw = parseAmount(req.amountRaw) - BigInt(openingFeeRaw ?? '0');
    if (amountRaw <= 0n) {
      throw new BadRequestException({
        code: 'NEW_RECIPIENT_LIMIT',
        message: 'Send more than $0.10 to a new recipient.',
      });
    }
    return this.prepareWallet(
      userId,
      {
        ...req,
        amountRaw: amountRaw.toString(),
        repeat: 'once',
        timeZone: 'UTC',
      },
      {
        startsAt: new Date(Date.now() + seconds * 1000),
        feeRaw: '0',
        holdSeconds: seconds,
        openingFeeRaw,
      },
    );
  }

  /** Null unless the phone showed one and it is still due. */
  private async heldOpeningFee(
    userId: string,
    { mint, toAddress, openingFeeRaw }: HoldRequest,
  ): Promise<string | null> {
    if (!openingFeeRaw || BigInt(openingFeeRaw) === 0n) return null;
    if (mint === WRAPPED_SOL_MINT.toBase58()) return null;
    if (!(await this.limits.newRecipientFeeDue(userId, toAddress))) return null;
    if (!(await this.spends.lacksTokenAccount(mint, parseAddress(toAddress))))
      return null;
    return this.openingFee(mint, await this.decimalsOf(mint), openingFeeRaw);
  }

  private async prepareWallet(
    userId: string,
    req: Omit<CreateWalletSchedule, 'startsAt'>,
    terms: {
      startsAt: Date;
      feeRaw: string;
      holdSeconds?: number;
      /** Absent to charge whenever the recipient needs an account. */
      openingFeeRaw?: string | null;
    },
  ): Promise<{ scheduleId: string; feeRaw: string; runs: UnsignedRun[] }> {
    const { startsAt, feeRaw, holdSeconds } = terms;
    parseAddress(req.toAddress);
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
    const amountRaw = parseAmount(req.amountRaw).toString();
    const built = await this.buildSpend({
      userId,
      toAddress: req.toAddress,
      mint: req.mint,
      amountRaw,
      decimals,
      feeRaw,
    });
    const openingFeeRaw =
      terms.openingFeeRaw !== undefined
        ? terms.openingFeeRaw
        : built.opensAccount
          ? await this.openingFee(req.mint, decimals, req.openingFeeRaw)
          : null;
    const scheduleId = createId();
    const sequences = sequencesFrom(0, req.repeat);
    await this.limits.reserve(userId, {
      intentId: setupIntent(scheduleId),
      destination: req.toAddress,
      opensAccount: built.opensAccount,
      feePaid: openingFeeRaw !== null,
      nonces: sequences.length,
      leaving: {
        usdValue: await this.valueOf(req.mint, amountRaw, decimals),
        waitMs:
          holdSeconds !== undefined
            ? holdSeconds * 1000
            : startsAt.getTime() - Date.now(),
      },
    });
    if (
      req.mint !== WRAPPED_SOL_MINT.toBase58() &&
      (openingFeeRaw !== null || BigInt(feeRaw) > 0n)
    ) {
      await this.chain.openTokenAccount(req.mint, this.chain.feePayer, () =>
        Promise.resolve(),
      );
    }

    const { schedule, claimed } = await this.db.client.transaction(
      async (tx) => {
        const [schedule] = await tx
          .insert(scheduledTransfers)
          .values({
            id: scheduleId,
            userId,
            smartAccountId,
            rail: 'wallet',
            recipientLabel: req.recipientLabel,
            toAddress: req.toAddress,
            mint: req.mint,
            decimals,
            amountRaw,
            feeRaw,
            repeat: req.repeat,
            startsAt,
            timeZone: req.timeZone,
            holdSeconds,
          })
          .returning();
        return {
          schedule,
          claimed: await this.claimForPreparation(tx, schedule, sequences, []),
        };
      },
    );
    const runs = await this.prepareRuns(
      schedule,
      built,
      claimed,
      sequences.length,
      openingFeeRaw,
    );
    return { scheduleId, feeRaw, runs };
  }

  async createBank(
    userId: string,
    req: CreateBankSchedule,
  ): Promise<{ scheduleId: string }> {
    const startsAt = this.validStart(req.startsAt, req.timeZone);
    const smartAccountId = await this.smartAccountId(userId);
    const scheduleId = req.id ?? createId();
    await this.db.client.transaction(async (tx) => {
      const [schedule] = await tx
        .insert(scheduledTransfers)
        .values({
          id: scheduleId,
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
        .onConflictDoNothing()
        .returning();
      if (schedule) await this.queueBankRuns(schedule, tx);
    });
    await this.owned(userId, scheduleId);
    return { scheduleId };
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
    assertExtendable(schedule);
    const account = await this.accounts.findByUserId(userId);
    if (!account) throw new NotFoundException('Account not found');
    await this.flagUnsendable(schedule, account);
    await this.settleBeforeReapproval(schedule);

    const feeRaw = schedule.feeRaw ?? '0';
    const runs = await this.runsOf(schedule.id);
    const plan = planExtension(schedule, runs, new Date());
    if (plan.waiting) {
      return { scheduleId, feeRaw, runs: plan.waiting.map(toUnsigned) };
    }

    const built = await this.buildSpend({
      userId,
      toAddress: schedule.toAddress!,
      mint: schedule.mint!,
      amountRaw: schedule.amountRaw!,
      decimals: schedule.decimals!,
      feeRaw,
    });
    const kept = await this.chain.usableNonces(
      runs.flatMap((run) =>
        run.status !== 'cancelled' &&
        plan.sequences.includes(run.sequence) &&
        run.nonceAddress &&
        !run.rentReclaimedAt
          ? [run.nonceAddress]
          : [],
      ),
      built.primarySigner,
    );
    const nonces = plan.sequences.length - kept.length;
    await this.limits.reserve(userId, {
      intentId: `scheduled:${schedule.id}:${createId()}`,
      destination: schedule.toAddress!,
      opensAccount: false,
      nonces,
    });
    // A run abandoned before it was signed is about to get another nonce, so
    // the rent in its first one has to come back while its address is known.
    for (const run of runs) {
      if (
        run.status === 'cancelled' &&
        plan.sequences.includes(run.sequence) &&
        run.nonceAddress &&
        !run.rentReclaimedAt &&
        (await this.chain.reclaim(run.nonceAddress)) !== 'held'
      ) {
        await this.markReclaimed(run);
      }
    }

    const opensLater = runs.some(
      (run) =>
        run.openingFeeRaw !== null &&
        !plan.sequences.includes(run.sequence) &&
        ['approving', 'approved', 'sending', 'failed'].includes(run.status),
    );
    const openingFeeRaw =
      built.opensAccount && !opensLater
        ? await this.openingFee(schedule.mint!, schedule.decimals!)
        : null;
    if (openingFeeRaw !== null) {
      await this.chain.openTokenAccount(
        schedule.mint!,
        this.chain.feePayer,
        () => Promise.resolve(),
      );
    }

    const claimed = await this.withSchedule(schedule.id, async (tx, locked) => {
      assertExtendable(locked);
      const now = await this.runsOf(schedule.id, tx);
      const again = planExtension(locked, now, new Date());
      if (again.waiting || again.sequences.join() !== plan.sequences.join()) {
        throw stillPreparing();
      }
      return this.claimForPreparation(tx, locked, plan.sequences, now);
    });
    const prepared = await this.prepareRuns(
      schedule,
      built,
      claimed,
      nonces,
      openingFeeRaw,
    );
    return { scheduleId, feeRaw, runs: prepared };
  }

  /** A run broadcast before it needed approval again may have been paid. */
  private async settleBeforeReapproval(schedule: ScheduleRow): Promise<void> {
    for (const run of await this.runsOf(schedule.id)) {
      if (run.status !== 'needs_reapproval' || !run.signature) continue;
      const outcome = await this.outcomeOf(run);
      if (outcome === 'landing') throw stillPreparing();
      if (outcome === 'landed') await this.markSent(run, schedule);
    }
  }

  /**
   * The recipient's account is opened only by a payment that pays for it. Any
   * other would open it again, at Prydd's cost, whenever they had closed it.
   */
  private async buildSpend(params: {
    userId: string;
    toAddress: string;
    mint: string;
    amountRaw: string;
    decimals: number;
    feeRaw: string;
    opens?: boolean;
  }): Promise<BuiltSpend> {
    const native = params.mint === WRAPPED_SOL_MINT.toBase58();
    const built = await this.spends.buildInstructions({
      userId: params.userId,
      destination: params.toAddress,
      mint: native ? PublicKey.default.toBase58() : params.mint,
      amountRaw: params.amountRaw,
      decimals: params.decimals,
      // Always both keys. A run signed under the one-key limit could fail on
      // a day the Consumer had already used the limit.
      bothKeys: true,
      ...(BigInt(params.feeRaw) > 0n ? { feeRaw: params.feeRaw } : {}),
    });
    if (params.opens) return built;
    return {
      ...built,
      instructions: built.instructions.filter(
        (ix) => !ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID),
      ),
    };
  }

  /**
   * Writes the runs down before anything is spent on them. `failureReason` is
   * left as it was: it is what says, if this is never signed, that the run was
   * approved once and still needs to be.
   */
  private async claimForPreparation(
    tx: Tx,
    schedule: ScheduleRow,
    sequences: number[],
    existing: RunRow[],
  ): Promise<RunRow[]> {
    const now = new Date();
    const bySequence = new Map(existing.map((run) => [run.sequence, run]));
    const claimed: RunRow[] = [];
    for (const sequence of sequences) {
      const before = bySequence.get(sequence);
      const fields = {
        dueAt: runDueAt(
          schedule.startsAt,
          schedule.timeZone,
          schedule.repeat,
          sequence,
        ),
        status: 'awaiting_approval' as const,
        nonceAddress: before?.rentReclaimedAt
          ? null
          : (before?.nonceAddress ?? null),
        messageBase64: null,
        unsignedTxBase64: null,
        signedTxBase64: null,
        signature: null,
        openingFeeRaw: null,
        rentReclaimedAt: null,
        updatedAt: now,
      };
      const [run] = await tx
        .insert(scheduledTransferRuns)
        .values({
          ...fields,
          scheduleId: schedule.id,
          sequence,
          createdAt: now,
        })
        .onConflictDoUpdate({
          target: [
            scheduledTransferRuns.scheduleId,
            scheduledTransferRuns.sequence,
          ],
          set: fields,
        })
        .returning();
      claimed.push(run);
    }
    return claimed;
  }

  /**
   * Pins each run's Spend to a nonce. Nothing here is signed by the Consumer
   * yet, and a new nonce stays the fee payer's until it is.
   *
   * A run that already has a usable nonce keeps it. Whatever was signed on it
   * before then shares one nonce with what is signed now, so at most one of
   * the two can ever land.
   *
   * Opens no more than `allowed` nonces, the number counted against the send
   * limits: a nonce the Consumer closes meanwhile is not replaced for free.
   *
   * With an opening fee, the first run pays it and opens the account.
   */
  private async prepareRuns(
    schedule: ScheduleRow,
    built: BuiltSpend,
    claimed: RunRow[],
    allowed: number,
    openingFeeRaw: string | null,
  ): Promise<UnsignedRun[]> {
    const opening =
      openingFeeRaw === null
        ? null
        : await this.buildSpend({
            userId: schedule.userId,
            toAddress: schedule.toAddress!,
            mint: schedule.mint!,
            amountRaw: schedule.amountRaw!,
            decimals: schedule.decimals!,
            feeRaw: (
              BigInt(schedule.feeRaw ?? '0') + BigInt(openingFeeRaw)
            ).toString(),
            opens: true,
          });
    const nonces = new Map<string, OpenedNonce>();
    const known = claimed.filter((run) => run.nonceAddress);
    if (known.length > 0) {
      const usable = await this.chain.usableNonces(
        known.map((run) => run.nonceAddress!),
        built.primarySigner,
      );
      for (const run of known) {
        const nonce = usable.find((n) => n.address === run.nonceAddress);
        if (nonce) nonces.set(run.id, nonce);
      }
    }
    const without = claimed.filter((run) => !nonces.has(run.id));
    if (without.length > allowed) throw stillPreparing();
    if (without.length > 0) {
      const opened = await this.chain.openNonces(
        without.length,
        async (addresses) => {
          for (const [i, run] of without.entries()) {
            await this.updatePreparing(run, { nonceAddress: addresses[i] });
          }
        },
      );
      without.forEach((run, i) => nonces.set(run.id, opened[i]));
    }

    const out: UnsignedRun[] = [];
    for (const [i, run] of claimed.entries()) {
      const nonce = nonces.get(run.id)!;
      const opens = i === 0 && opening !== null;
      const compiled = await this.chain.compileOnNonce({
        instructions: (opens ? opening : built).instructions,
        nonce,
        primarySigner: built.primarySigner,
      });
      const written = await this.updatePreparing(
        { id: run.id, nonceAddress: nonce.address },
        {
          messageBase64: compiled.messageBase64,
          unsignedTxBase64: compiled.unsignedTxBase64,
          openingFeeRaw: opens ? openingFeeRaw : null,
        },
      );
      out.push(toUnsigned(written));
    }
    this.logger.log(
      `scheduled.prepared schedule=${schedule.id} runs=${out.length}`,
    );
    return out;
  }

  /** Refuses once the run was cancelled, or taken over by a later preparation. */
  private async updatePreparing(
    run: Pick<RunRow, 'id' | 'nonceAddress'>,
    set: Partial<RunRow>,
  ): Promise<RunRow> {
    const [written] = await this.db.client
      .update(scheduledTransferRuns)
      .set({ ...set, updatedAt: new Date() })
      .where(
        and(
          eq(scheduledTransferRuns.id, run.id),
          eq(scheduledTransferRuns.status, 'awaiting_approval'),
          isNull(scheduledTransferRuns.unsignedTxBase64),
          run.nonceAddress
            ? eq(scheduledTransferRuns.nonceAddress, run.nonceAddress)
            : isNull(scheduledTransferRuns.nonceAddress),
        ),
      )
      .returning();
    if (!written) {
      throw new ConflictException({
        code: 'SCHEDULE_CHANGED',
        message: 'the schedule changed while its payments were being prepared',
      });
    }
    return written;
  }

  // ── approve ────────────────────────────────────────────────────────

  /**
   * Takes back the runs the phone signed. Each must be the exact message that
   * was prepared, carrying both of the Account's signatures.
   *
   * They are written down before their nonces are handed to the primary signer,
   * so a hand-over that stops part-way is finished by the job rather than lost.
   * Approving the same runs again changes nothing, which is what lets a phone
   * that never heard the answer ask again.
   */
  async approve(
    userId: string,
    scheduleId: string,
    signed: { runId: string; signedTxBase64: string }[],
  ): Promise<{ approved: number }> {
    const owned = await this.owned(userId, scheduleId);
    const { holdSeconds, mint, amountRaw, decimals } = owned;
    const account = await this.accounts.findByUserId(userId);
    if (!account) throw new NotFoundException('Account not found');
    const byRun = new Map(signed.map((s) => [s.runId, s.signedTxBase64]));
    if (byRun.size === 0) return { approved: 0 };
    const usdValue =
      holdSeconds === null && mint && amountRaw
        ? await this.valueOf(mint, amountRaw, decimals)
        : null;

    const { accepted, waitSeconds } = await this.withSchedule(
      scheduleId,
      async (tx, schedule) => {
        assertActive(schedule);
        const runs = new Map(
          (await this.runsOf(scheduleId, tx)).map((r) => [r.id, r]),
        );
        const now = new Date();
        const fresh: RunRow[] = [];
        for (const [runId, signedTxBase64] of byRun) {
          const run = runs.get(runId);
          const waiting = run?.status === 'awaiting_approval';
          const taken =
            run !== undefined &&
            ['approving', 'approved', 'sending', 'sent'].includes(run.status);
          if (!run?.messageBase64 || (!waiting && !taken)) {
            throw new BadRequestException({
              code: 'RUN_NOT_PENDING',
              message: `run ${runId} is not waiting for approval`,
            });
          }
          assertSignedBy(signedTxBase64, run.messageBase64, [
            account.primarySigner,
            account.approvalSigner,
          ]);
          if (waiting) fresh.push(run);
        }
        const waitSeconds =
          fresh.length === 0
            ? null
            : (holdSeconds ??
              (await this.waitFor(tx, schedule, {
                going: fresh,
                runs: [...runs.values()],
                usdValue,
                now,
              })));
        // Counted from here: a prompt left open would otherwise use up the wait.
        const goesOutAt =
          waitSeconds === null
            ? undefined
            : new Date(now.getTime() + waitSeconds * 1000);
        const held = goesOutAt
          ? holdSeconds === null
            ? dueWithin(fresh, now, waitSeconds! * 1000)
            : fresh
          : [];
        for (const run of fresh) {
          await tx
            .update(scheduledTransferRuns)
            .set({
              status: 'approving',
              signedTxBase64: byRun.get(run.id),
              failureReason: null,
              dueAt: held.includes(run) ? goesOutAt : undefined,
              approvedAt: now,
              updatedAt: now,
            })
            .where(eq(scheduledTransferRuns.id, run.id));
        }
        if (fresh.length > 0) {
          await tx
            .update(scheduledTransfers)
            .set({
              primarySigner: account.primarySigner,
              approvalSigner: account.approvalSigner,
              topUpRequestedAt: null,
              // A repeat keeps its start: its later dates are worked out from it.
              startsAt: schedule.repeat === 'once' ? goesOutAt : undefined,
            })
            .where(eq(scheduledTransfers.id, scheduleId));
        }
        return { accepted: fresh, waitSeconds };
      },
    );
    if (accepted.length > 0) {
      try {
        await this.handOver(accepted, account.primarySigner);
      } catch (err) {
        this.logger.warn(
          `scheduled.hand_over_deferred schedule=${scheduleId}: ${messageOf(err)}`,
        );
      }
    }
    if (waitSeconds !== null) await this.tellItWaits(owned, waitSeconds);
    if (holdSeconds !== null)
      for (const run of accepted) this.sendWhenHeld(run, holdSeconds);
    this.logger.log(
      `scheduled.approved schedule=${scheduleId} runs=${accepted.length}`,
    );
    return { approved: byRun.size };
  }

  /** The seconds the time lock makes `going` wait, or null when they may go. */
  private waitFor(
    tx: Parameters<SendLimitsService['waitFromApproval']>[0],
    schedule: ScheduleRow,
    {
      going,
      runs,
      usdValue,
      now,
    }: {
      going: RunRow[];
      runs: RunRow[];
      usdValue: string | null;
      now: Date;
    },
  ): Promise<number | null> {
    const since = now.getTime() - DAY_MS;
    // A failed run with a signature was broadcast and may still land.
    const committed = runs.filter(
      (r) =>
        !going.some((g) => g.id === r.id) &&
        (['approving', 'approved', 'sending'].includes(r.status) ||
          (r.updatedAt.getTime() > since &&
            (r.status === 'sent' ||
              (r.status === 'failed' && r.signature !== null)))),
    );
    return this.limits.waitFromApproval(
      tx,
      schedule.userId,
      `scheduled:${schedule.id}`,
      (ms) => {
        const soon = dueWithin(going, now, ms).length;
        if (soon === 0) return { fresh: 0, committed: 0 };
        if (usdValue === null) return null;
        return {
          fresh: Number(usdValue) * soon,
          committed: Number(usdValue) * dueWithin(committed, now, ms).length,
        };
      },
    );
  }

  private tell(
    {
      id,
      userId,
      holdSeconds,
    }: Pick<ScheduleRow, 'id' | 'userId' | 'holdSeconds'>,
    notice: { title: string; body: string },
  ): Promise<void> {
    return holdSeconds === null
      ? this.notifications.notifyScheduled(userId, {
          ...notice,
          scheduleId: id,
        })
      : this.notifications.notifyHeld(userId, notice);
  }

  private tellItWaits(schedule: ScheduleRow, waitSeconds: number) {
    return this.tell(schedule, {
      title: `Your payment to ${schedule.recipientLabel} is waiting`,
      body: `It goes out in ${waitPhrase(waitSeconds)}. If this was not you, open ${schedule.holdSeconds === null ? 'it' : 'Prydd'} and cancel.`,
    });
  }

  /**
   * Sends a held payment the moment its wait ends. The job ticks each minute,
   * which would leave a finished countdown standing for up to one more; it is
   * still what sends the payment if this process stops first.
   */
  private sendWhenHeld(run: RunRow, seconds: number): void {
    setTimeout(() => {
      this.sendHeld(run).catch((err) =>
        this.logger.warn(
          `scheduled.send_interrupted run=${run.id}: ${messageOf(err)}`,
        ),
      );
    }, seconds * 1000).unref();
  }

  private async sendHeld(
    run: Pick<RunRow, 'id' | 'scheduleId'>,
  ): Promise<void> {
    const claimed = await this.claimForSending(run);
    if (!claimed) return;
    await this.sendRun(claimed.run, claimed.schedule);
    for (let check = 0; check < HELD_CHECKS; check++) {
      await new Promise((resolve) =>
        setTimeout(resolve, HELD_CHECK_MS).unref(),
      );
      const [now] = await this.db.client
        .select()
        .from(scheduledTransferRuns)
        .where(eq(scheduledTransferRuns.id, run.id));
      if (now?.status !== 'sending' || !now.signature) return;
      await this.settle(now, claimed.schedule, new Date());
    }
  }

  /** Approves each run whose nonce the primary signer now holds. */
  private async handOver(
    runs: RunRow[],
    primarySigner: string,
  ): Promise<{ lost: string[] }> {
    const { held, lost } = await this.chain.handOver(
      runs.map((r) => r.nonceAddress!),
      primarySigner,
    );
    if (held.length > 0) {
      await this.db.client
        .update(scheduledTransferRuns)
        .set({ status: 'approved', updatedAt: new Date() })
        .where(
          and(
            inArray(
              scheduledTransferRuns.id,
              runs.map((r) => r.id),
            ),
            inArray(scheduledTransferRuns.nonceAddress, held),
            eq(scheduledTransferRuns.status, 'approving'),
          ),
        );
    }
    return { lost };
  }

  // ── cancel ─────────────────────────────────────────────────────────

  /**
   * Stops the schedule here at once, and returns a close for every nonce the
   * primary signer still holds. Signing those (silently, on the phone) is what
   * makes the cancellation final on chain, and returns the rent. Asking again
   * returns the closes that have not happened yet, and `settled` is false
   * while a signed payment could still get a nonce that has to be closed.
   *
   * A run already on its way to the network keeps its status: whether it or
   * its close lands first is for the chain to say.
   */
  async cancel(
    userId: string,
    scheduleId: string,
  ): Promise<{
    closes: { runId: string; unsignedTxBase64: string }[];
    settled: boolean;
  }> {
    await this.owned(userId, scheduleId);
    const account = await this.accounts.findByUserId(userId);
    const runs = await this.withSchedule(scheduleId, async (tx, schedule) => {
      if (schedule.status === 'ended') return [];
      const now = new Date();
      if (schedule.status === 'active') {
        await tx
          .update(scheduledTransfers)
          .set({ status: 'cancelled', cancelledAt: now })
          .where(eq(scheduledTransfers.id, scheduleId));
      }
      await tx
        .update(scheduledTransferRuns)
        .set({ status: 'cancelled', updatedAt: now })
        .where(
          and(
            eq(scheduledTransferRuns.scheduleId, scheduleId),
            inArray(scheduledTransferRuns.status, LIVE_STATUSES),
          ),
        );
      return this.runsOf(scheduleId, tx);
    });
    if (!account) return { closes: [], settled: true };

    const closes: { runId: string; unsignedTxBase64: string }[] = [];
    let settled = true;
    for (const run of runs) {
      if (
        !run.nonceAddress ||
        run.rentReclaimedAt ||
        !['cancelled', 'sending'].includes(run.status)
      ) {
        continue;
      }
      try {
        const prepare = () =>
          this.chain.prepareClose(run.nonceAddress!, account.primarySigner);
        let close = await prepare();
        // Signed, but its nonce was not handed over, or is being right now.
        // Closing it as the fee payer races that hand-over, and one of them wins.
        if (
          !close &&
          run.status === 'cancelled' &&
          !run.signature &&
          isSignedBy(run, account)
        ) {
          if (await this.closeUnheld(run)) continue;
          close = await prepare();
          if (!close) settled = false;
        }
        if (close) {
          closes.push({
            runId: run.id,
            unsignedTxBase64: close.unsignedTxBase64,
          });
        }
      } catch (err) {
        settled = false;
        this.logger.warn(
          `scheduled.close_unprepared run=${run.id}: ${messageOf(err)}`,
        );
      }
    }
    return { closes, settled };
  }

  private async closeUnheld(run: RunRow): Promise<boolean> {
    try {
      if ((await this.chain.reclaim(run.nonceAddress!)) === 'held')
        return false;
    } catch (err) {
      this.logger.warn(
        `scheduled.reclaim_failed run=${run.id}: ${messageOf(err)}`,
      );
      return false;
    }
    await this.markReclaimed(run);
    return true;
  }

  /**
   * Broadcasts the closes the phone signed, after checking each is one.
   * `closed` counts those the chain confirmed.
   */
  async confirmCancel(
    userId: string,
    scheduleId: string,
    signed: { runId: string; signedTxBase64: string }[],
  ): Promise<{ closed: number }> {
    const schedule = await this.owned(userId, scheduleId);
    if (schedule.status !== 'cancelled') return { closed: 0 };
    const runs = new Map(
      (await this.runsOf(schedule.id)).map((r) => [r.id, r]),
    );
    const closing = signed.flatMap((entry) => {
      const run = runs.get(entry.runId);
      if (
        !run?.nonceAddress ||
        run.rentReclaimedAt ||
        !['cancelled', 'sending'].includes(run.status)
      ) {
        return [];
      }
      assertIsClose(
        entry.signedTxBase64,
        run.nonceAddress,
        this.chain.feePayer,
      );
      return [{ run, signedTxBase64: entry.signedTxBase64 }];
    });
    const closed = await Promise.all(
      closing.map(async ({ run, signedTxBase64 }) => {
        try {
          if (!(await this.chain.close(signedTxBase64))) return false;
          await this.markReclaimed(run);
          return true;
        } catch (err) {
          this.logger.warn(
            `scheduled.close_failed run=${run.id}: ${messageOf(err)}`,
          );
          return false;
        }
      }),
    );
    return { closed: closed.filter(Boolean).length };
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
    if (row.run.status === 'sent' && row.run.fiatOrderId === fiatOrderId) {
      return;
    }
    // The money has already gone by the time this is called, so a run that was
    // marked missed or cancelled in the meantime was still paid.
    const [paid] =
      row.schedule.rail === 'bank'
        ? await this.db.client
            .update(scheduledTransferRuns)
            .set({ status: 'sent', fiatOrderId, updatedAt: new Date() })
            .where(
              and(
                eq(scheduledTransferRuns.id, runId),
                inArray(scheduledTransferRuns.status, [
                  'due',
                  'missed',
                  'cancelled',
                  'failed',
                ]),
              ),
            )
            .returning({ id: scheduledTransferRuns.id })
        : [];
    if (!paid) {
      throw new BadRequestException({
        code: 'RUN_NOT_DUE',
        message: 'this run is not waiting to be sent',
      });
    }
    await this.queueBankRuns(row.schedule);
  }

  /**
   * A payout can still fail after the Consumer approved it. Its run then goes
   * back to unpaid, and a one-off reopens so it can be sent again. An expired
   * order is left alone, because the partner may yet pay it.
   */
  private async reopenReturned(userId?: string): Promise<void> {
    const returned = await this.db.client
      .select({ run: scheduledTransferRuns })
      .from(scheduledTransferRuns)
      .innerJoin(
        scheduledTransfers,
        eq(scheduledTransfers.id, scheduledTransferRuns.scheduleId),
      )
      .innerJoin(
        fiatOrders,
        and(
          eq(fiatOrders.id, scheduledTransferRuns.fiatOrderId),
          eq(fiatOrders.userId, scheduledTransfers.userId),
        ),
      )
      .where(
        and(
          eq(scheduledTransferRuns.status, 'sent'),
          sql`${fiatOrders.payload}->>'status' IN ('failed', 'return_pending', 'returned')`,
          userId ? eq(scheduledTransfers.userId, userId) : undefined,
        ),
      );
    for (const { run } of returned) {
      await this.withSchedule(run.scheduleId, async (tx, schedule) => {
        const [moved] = await tx
          .update(scheduledTransferRuns)
          .set({ status: 'failed', updatedAt: new Date() })
          .where(
            and(
              eq(scheduledTransferRuns.id, run.id),
              eq(scheduledTransferRuns.status, 'sent'),
              eq(scheduledTransferRuns.fiatOrderId, run.fiatOrderId!),
            ),
          )
          .returning({ id: scheduledTransferRuns.id });
        if (moved && schedule.status === 'ended') {
          await tx
            .update(scheduledTransfers)
            .set({ status: 'active' })
            .where(eq(scheduledTransfers.id, schedule.id));
        }
      });
    }
  }

  // ── read ───────────────────────────────────────────────────────────

  async list(userId: string) {
    await this.reopenReturned(userId);
    return {
      schedules: await this.viewsOf(
        and(
          eq(scheduledTransfers.userId, userId),
          isNull(scheduledTransfers.holdSeconds),
          inArray(scheduledTransfers.status, ['active', 'ended']),
        ),
      ),
    };
  }

  /**
   * Sends waiting out a hold, and any that just went out. `now` is this
   * server's clock, for a phone whose own is off.
   */
  async held(userId: string) {
    const now = new Date();
    return {
      now: now.toISOString(),
      payments: await this.viewsOf(
        and(
          eq(scheduledTransfers.userId, userId),
          isNotNull(scheduledTransfers.holdSeconds),
          or(
            eq(scheduledTransfers.status, 'active'),
            and(
              eq(scheduledTransfers.status, 'ended'),
              gt(
                scheduledTransfers.startsAt,
                new Date(now.getTime() - HELD_DONE_FOR_MS),
              ),
            ),
          ),
        ),
      ),
    };
  }

  private async viewsOf(where: SQL | undefined) {
    const schedules = await this.db.client
      .select()
      .from(scheduledTransfers)
      .where(where)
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
    return (
      schedules
        // Abandoned before approval: nothing the Consumer set up.
        .filter((s) => s.rail === 'bank' || s.primarySigner !== null)
        .map((s) =>
          view(
            s,
            runs.filter((r) => r.scheduleId === s.id),
          ),
        )
    );
  }

  async get(userId: string, scheduleId: string) {
    await this.reopenReturned(userId);
    const schedule = await this.owned(userId, scheduleId);
    return view(schedule, await this.runsOf(schedule.id));
  }

  // ── the job ────────────────────────────────────────────────────────

  /** One pass of everything time moves forward. Each step stands alone. */
  async tick(now = new Date()): Promise<JobPass> {
    const dueBefore = await this.nextDueAt();
    let failed = false;
    const steps: [string, () => Promise<void>][] = [
      ['settle', () => this.settleBroadcasts(now)],
      ['hand_over', () => this.finishHandOvers(now)],
      ['send_due', () => this.sendDue(now)],
      ['bank_due', () => this.openBankDue(now)],
      ['bank_returned', () => this.reopenReturned()],
      ['reclaim', () => this.reclaimRent(now)],
      ['top_up', () => this.askForTopUps()],
      ['end', () => this.endFinished()],
    ];
    for (const [name, step] of steps) {
      try {
        await step();
      } catch (err) {
        failed = true;
        this.logger.error(
          `scheduled.tick_failed step=${name}`,
          err instanceof Error ? err.stack : String(err),
        );
      }
    }
    return {
      acted: failed || (dueBefore !== null && dueBefore <= now),
      nextDueAt: failed ? now : await this.nextDueAt(),
    };
  }

  /**
   * When a run next has to move on. Reclaiming rent is left out: it waits a
   * minute behind a run that just moved, and nobody is kept waiting by it.
   */
  private async nextDueAt(): Promise<Date | null> {
    const { status, dueAt, updatedAt } = scheduledTransferRuns;
    const [row] = await this.db.client
      .select({
        at: sql<Date | null>`min(CASE ${status}
          WHEN 'sending' THEN ${updatedAt}
          WHEN 'approved' THEN ${dueAt}
          WHEN 'due' THEN ${dueAt} + make_interval(secs => ${BANK_DUE_WINDOW_MS / 1000})
          WHEN 'approving' THEN ${updatedAt} + make_interval(secs => ${HAND_OVER_LEASE_MS / 1000})
          WHEN 'awaiting_approval' THEN ${updatedAt} + make_interval(secs => ${UNAPPROVED_TTL_MS / 1000})
        END)`.mapWith(dueAt),
      })
      .from(scheduledTransferRuns)
      .innerJoin(
        scheduledTransfers,
        eq(scheduledTransfers.id, scheduledTransferRuns.scheduleId),
      )
      .where(
        or(eq(scheduledTransfers.status, 'active'), eq(status, 'sending')),
      );
    return row?.at ?? null;
  }

  /**
   * Asks the chain what became of each run that was broadcast. Only its answer
   * makes a run sent; until then the same signed transaction is broadcast
   * again, which is safe because its nonce lets it land at most once.
   */
  private async settleBroadcasts(now: Date): Promise<void> {
    const stale = new Date(now.getTime() - SENDING_STALE_MS);
    const unsigned = await this.db.client
      .select()
      .from(scheduledTransferRuns)
      .where(
        and(
          eq(scheduledTransferRuns.status, 'sending'),
          isNull(scheduledTransferRuns.signature),
          lte(scheduledTransferRuns.updatedAt, stale),
        ),
      )
      .limit(50);
    for (const run of unsigned) {
      // Claimed by a pass that died before it broadcast anything.
      await this.moveRun(run, 'approved');
    }

    const broadcast = await this.db.client
      .select({ run: scheduledTransferRuns, schedule: scheduledTransfers })
      .from(scheduledTransferRuns)
      .innerJoin(
        scheduledTransfers,
        eq(scheduledTransfers.id, scheduledTransferRuns.scheduleId),
      )
      .where(
        and(
          inArray(scheduledTransferRuns.status, ['sending', 'failed']),
          isNotNull(scheduledTransferRuns.signature),
        ),
      )
      .orderBy(asc(scheduledTransferRuns.updatedAt))
      .limit(100);
    for (const { run, schedule } of broadcast) {
      try {
        await this.settle(run, schedule, now);
      } catch (err) {
        this.logger.warn(
          `scheduled.settle_failed run=${run.id}: ${messageOf(err)}`,
        );
      }
    }
  }

  private async settle(
    run: RunRow,
    schedule: ScheduleRow,
    now: Date,
  ): Promise<void> {
    const outcome = await this.outcomeOf(run);
    if (outcome === 'landed') return this.markSent(run, schedule);
    if (run.status !== 'sending') {
      await this.touch(run, now);
      return;
    }
    if (outcome === 'dead') return this.markDead(run, schedule);
    if (outcome === 'landing') return;

    if (schedule.status !== 'active') {
      if (run.updatedAt.getTime() <= now.getTime() - SENDING_STALE_MS) {
        await this.moveRun(run, 'cancelled');
      }
      return;
    }
    if (run.updatedAt.getTime() > now.getTime() - REBROADCAST_MS) return;
    const claimed = await this.touch(run, now);
    if (claimed) await this.sendRun(claimed, schedule);
  }

  private outcomeOf(run: RunRow) {
    return this.chain.outcome({
      signedTxBase64: run.signedTxBase64!,
      signature: run.signature!,
      nonce: run.nonceAddress!,
    });
  }

  private async finishHandOvers(now: Date): Promise<void> {
    const rows = await this.db.client
      .select({ run: scheduledTransferRuns, schedule: scheduledTransfers })
      .from(scheduledTransferRuns)
      .innerJoin(
        scheduledTransfers,
        eq(scheduledTransfers.id, scheduledTransferRuns.scheduleId),
      )
      .where(
        and(
          eq(scheduledTransferRuns.status, 'approving'),
          eq(scheduledTransfers.status, 'active'),
          lte(
            scheduledTransferRuns.updatedAt,
            new Date(now.getTime() - HAND_OVER_LEASE_MS),
          ),
        ),
      )
      .orderBy(asc(scheduledTransferRuns.updatedAt))
      .limit(100);
    const bySchedule = new Map<string, typeof rows>();
    for (const row of rows) {
      const group = bySchedule.get(row.schedule.id) ?? [];
      bySchedule.set(row.schedule.id, [...group, row]);
    }
    for (const group of bySchedule.values()) {
      const { schedule } = group[0];
      try {
        const account = await this.accounts.findByUserId(schedule.userId);
        const runs = group.map((row) => row.run);
        if (!account || !runs.every((r) => isSignedBy(r, account))) {
          await this.askToReapprove(schedule, account);
          continue;
        }
        for (const run of runs) await this.touch(run, now);
        const { lost } = await this.handOver(runs, account.primarySigner);
        for (const run of runs) {
          if (lost.includes(run.nonceAddress!)) {
            await this.markDead(run, schedule);
          }
        }
      } catch (err) {
        this.logger.warn(
          `scheduled.hand_over_failed schedule=${schedule.id}: ${messageOf(err)}`,
        );
      }
    }
  }

  private async sendDue(now: Date): Promise<void> {
    const due = await this.db.client
      .select({ run: scheduledTransferRuns })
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

    for (const { run } of due) {
      try {
        const claimed = await this.claimForSending(run);
        if (claimed) await this.sendRun(claimed.run, claimed.schedule);
      } catch (err) {
        this.logger.warn(
          `scheduled.send_interrupted run=${run.id}: ${messageOf(err)}`,
        );
      }
    }
  }

  /**
   * Null when the run or its schedule moved on before it could be claimed. A
   * run approved again waits anew, so an earlier wait's timer finds it not due.
   */
  private claimForSending(
    run: Pick<RunRow, 'id' | 'scheduleId'>,
  ): Promise<{ run: RunRow; schedule: ScheduleRow } | null> {
    return this.withSchedule(run.scheduleId, async (tx, schedule) => {
      if (schedule.status !== 'active') return null;
      const [claimed] = await tx
        .update(scheduledTransferRuns)
        .set({ status: 'sending', updatedAt: new Date() })
        .where(
          and(
            eq(scheduledTransferRuns.id, run.id),
            eq(scheduledTransferRuns.status, 'approved'),
            lte(scheduledTransferRuns.dueAt, new Date()),
          ),
        )
        .returning();
      return claimed ? { run: claimed, schedule } : null;
    });
  }

  /**
   * Broadcasts a claimed run. Its signature is written down first, so whatever
   * happens after this point the chain can be asked about it. An error leaves
   * the run claimed for {@link settleBroadcasts} to pick up.
   */
  private async sendRun(run: RunRow, schedule: ScheduleRow): Promise<void> {
    const account = await this.accounts.findByUserId(schedule.userId);
    if (!account || !isSignedBy(run, account)) {
      await this.askToReapprove(schedule, account, run);
      return;
    }

    const complete = await this.chain.complete(run.signedTxBase64!);
    const sending = await this.withSchedule(schedule.id, async (tx, locked) => {
      const live = locked.status === 'active';
      const [written] = await tx
        .update(scheduledTransferRuns)
        .set(
          live
            ? { ...complete, updatedAt: new Date() }
            : {
                status: run.signature ? 'sending' : 'cancelled',
                updatedAt: new Date(),
              },
        )
        .where(
          and(
            eq(scheduledTransferRuns.id, run.id),
            eq(scheduledTransferRuns.status, 'sending'),
          ),
        )
        .returning();
      return live ? written : undefined;
    });
    if (!sending) return;

    const closed =
      sending.openingFeeRaw === null &&
      !(await this.openRecipientAccount(schedule));
    const result: BroadcastResult = closed
      ? { kind: 'refused', reason: 'refused' }
      : await this.chain.broadcast(sending.signedTxBase64!);
    if (result.kind === 'broadcast') {
      this.logger.log(
        `scheduled.run_broadcast run=${run.id} signature=${sending.signature}`,
      );
      return;
    }

    // A refusal can also mean an earlier broadcast of it already went through.
    const outcome = await this.outcomeOf(sending);
    if (outcome === 'landed') return this.markSent(sending, schedule);
    if (outcome === 'dead') return this.markDead(sending, schedule);
    if (outcome === 'landing') return;

    // Not retried: a short balance on the day is the Consumer's to fix, and
    // trying again until it fits would send the payment at a time they did
    // not choose. The signed run stays valid if they want to send it.
    const next = closed ? 'needs_reapproval' : 'failed';
    const moved = await this.moveRun(sending, next, {
      failureReason: result.reason,
      // Kept only when something was broadcast that could still land.
      signature: run.signature,
    });
    if (moved !== next) return;
    const held = schedule.holdSeconds !== null;
    const where = held ? 'Prydd' : 'Scheduled transfers';
    await this.tell(schedule, {
      title: `Your payment to ${schedule.recipientLabel} did not go out`,
      body:
        result.reason === 'insufficient_balance'
          ? `There was not enough in your account. Add money, then send it from ${where}.`
          : closed
            ? held
              ? 'Their account for this token was closed. No money moved. Open Prydd to send it again.'
              : 'Their account for this token was closed. Approve it again and we will open a new one.'
            : `Open ${where} to see what happened.`,
    });
    this.logger.warn(
      `scheduled.run_failed run=${run.id} reason=${result.reason}`,
    );
  }

  /**
   * For a recipient who closed their account after the payment was signed.
   * False past what Prydd covers in a day: the payment then has to be approved
   * again with the opening fee in it.
   */
  private async openRecipientAccount(schedule: ScheduleRow): Promise<boolean> {
    const { id, userId, mint, toAddress } = schedule;
    if (mint === WRAPPED_SOL_MINT.toBase58()) return true;
    try {
      await this.chain.openTokenAccount(mint!, toAddress!, () =>
        this.limits.reserveOpening(userId, {
          intentId: `scheduled-rent:${createId()}`,
          destination: toAddress!,
          setupIntentId: setupIntent(id),
        }),
      );
      return true;
    } catch (err) {
      if (err instanceof SendRefusedError) return false;
      throw err;
    }
  }

  /** The chain says it landed, whatever was thought of it here. */
  private async markSent(run: RunRow, schedule: ScheduleRow): Promise<void> {
    const [sent] = await this.db.client
      .update(scheduledTransferRuns)
      .set({ status: 'sent', failureReason: null, updatedAt: new Date() })
      .where(
        and(
          eq(scheduledTransferRuns.id, run.id),
          eq(scheduledTransferRuns.signature, run.signature!),
          inArray(scheduledTransferRuns.status, [
            'sending',
            'failed',
            'needs_reapproval',
            'cancelled',
          ]),
        ),
      )
      .returning({ id: scheduledTransferRuns.id });
    if (!sent) return;
    try {
      const transferId = await this.recordTransfer(
        run,
        schedule,
        run.signature!,
      );
      await this.db.client
        .update(scheduledTransferRuns)
        .set({ transferId })
        .where(eq(scheduledTransferRuns.id, run.id));
    } catch (err) {
      // The webhook writes the row from the chain anyway; this one only
      // gets there first.
      this.logger.warn(
        `scheduled.record_failed run=${run.id}: ${messageOf(err)}`,
      );
    }
    this.reconciler?.armPendingCheck();
    this.logger.log(
      `scheduled.run_sent run=${run.id} signature=${run.signature}`,
    );
  }

  /** What was signed can never land now, so only a new signature can pay it. */
  private async markDead(run: RunRow, schedule: ScheduleRow): Promise<void> {
    const status = await this.moveRun(run, 'needs_reapproval', {
      failureReason: 'refused',
    });
    if (status !== 'needs_reapproval') return;
    const held = schedule.holdSeconds !== null;
    await this.tell(schedule, {
      title: `Your payment to ${schedule.recipientLabel} did not go out`,
      body: held
        ? 'No money moved. Open Prydd to send it again.'
        : 'No money moved. Open Scheduled transfers to approve it again.',
    });
    this.logger.warn(`scheduled.run_dead run=${run.id}`);
  }

  /**
   * Moves a run out of the state it was read in, to `next` while its schedule
   * is active and to cancelled once it is not.
   */
  private moveRun(
    run: RunRow,
    next: RunRow['status'],
    set: Partial<RunRow> = {},
  ): Promise<RunRow['status'] | null> {
    return this.withSchedule(run.scheduleId, async (tx, schedule) => {
      const status = schedule.status === 'active' ? next : 'cancelled';
      const [moved] = await tx
        .update(scheduledTransferRuns)
        .set({
          ...(status === next ? set : {}),
          status,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(scheduledTransferRuns.id, run.id),
            eq(scheduledTransferRuns.status, run.status),
          ),
        )
        .returning({ id: scheduledTransferRuns.id });
      return moved ? status : null;
    });
  }

  /** Null when another pass got to the run first. */
  private async touch(run: RunRow, now: Date): Promise<RunRow | null> {
    const [touched] = await this.db.client
      .update(scheduledTransferRuns)
      .set({ updatedAt: now })
      .where(
        and(
          eq(scheduledTransferRuns.id, run.id),
          eq(scheduledTransferRuns.status, run.status),
          eq(scheduledTransferRuns.updatedAt, run.updatedAt),
        ),
      )
      .returning();
    return touched ?? null;
  }

  /**
   * Sends a failed run now, at the Consumer's request: the same signed Spend,
   * which is still valid because a refused simulation moved nothing. The
   * status is `sending` until the chain confirms it. A time lock it has not
   * waited out since it was approved puts it back to `approved`, to go out when
   * the wait is over.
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
    assertActive(row.schedule);
    if (row.run.status !== 'failed' || !row.run.signedTxBase64) {
      throw new BadRequestException({
        code: 'RUN_NOT_FAILED',
        message: 'only a failed run can be sent again',
      });
    }
    const { mint, amountRaw, decimals } = row.schedule;
    const usdValue =
      row.schedule.holdSeconds === null && mint && amountRaw
        ? await this.valueOf(mint, amountRaw, decimals)
        : null;
    // Counted and claimed at once: an approval in between would not see this
    // run as going out, and would count the day without it.
    const next = await this.withSchedule(
      row.schedule.id,
      async (tx, schedule) => {
        if (schedule.status !== 'active') return null;
        const runs = await this.runsOf(schedule.id, tx);
        const run = runs.find((r) => r.id === runId && r.status === 'failed');
        if (!run) return null;
        const now = new Date();
        const waited = now.getTime() - (run.approvedAt ?? now).getTime();
        const wait =
          schedule.holdSeconds === null
            ? await this.waitFor(tx, schedule, {
                // As if approved now, less the time it has waited already.
                going: [{ ...run, dueAt: new Date(now.getTime() + waited) }],
                runs,
                usdValue,
                now,
              })
            : null;
        const goesOutAt =
          wait === null
            ? undefined
            : new Date(now.getTime() + wait * 1000 - waited);
        const [claimed] = await tx
          .update(scheduledTransferRuns)
          .set(
            goesOutAt
              ? {
                  status: 'approved',
                  failureReason: null,
                  dueAt: goesOutAt,
                  updatedAt: now,
                }
              : { status: 'sending', updatedAt: now },
          )
          .where(eq(scheduledTransferRuns.id, runId))
          .returning();
        if (goesOutAt && schedule.repeat === 'once')
          await tx
            .update(scheduledTransfers)
            .set({ startsAt: goesOutAt })
            .where(eq(scheduledTransfers.id, schedule.id));
        return {
          run: claimed,
          schedule,
          waitSeconds: wait === null ? null : wait - waited / 1000,
        };
      },
    );
    if (next && next.waitSeconds !== null) {
      await this.tellItWaits(next.schedule, next.waitSeconds);
    } else if (next) {
      try {
        await this.sendRun(next.run, next.schedule);
      } catch (err) {
        this.logger.warn(
          `scheduled.send_interrupted run=${runId}: ${messageOf(err)}`,
        );
      }
    }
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
    const usdValue = await this.valueOf(
      schedule.mint!,
      schedule.amountRaw!,
      schedule.decimals,
    );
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

  /**
   * Marks every run waiting on a signature the Account can no longer use, and
   * `claimed` with them. A run already broadcast is left alone: the chain
   * decides that one.
   */
  private async flagUnsendable(
    schedule: ScheduleRow,
    account: Signers | null,
    claimed?: RunRow,
  ): Promise<number> {
    const unsendable = (await this.runsOf(schedule.id)).filter(
      (run) =>
        ['approving', 'approved'].includes(run.status) &&
        !(account && isSignedBy(run, account)),
    );
    const ids = unsendable.map((run) => run.id);
    if (claimed) ids.push(claimed.id);
    if (ids.length === 0) return 0;
    const flagged = await this.withSchedule(schedule.id, (tx, locked) =>
      tx
        .update(scheduledTransferRuns)
        .set({
          status: locked.status === 'active' ? 'needs_reapproval' : 'cancelled',
          failureReason: 'signer_changed',
          updatedAt: new Date(),
        })
        .where(
          and(
            inArray(scheduledTransferRuns.id, ids),
            or(
              inArray(scheduledTransferRuns.status, ['approving', 'approved']),
              claimed
                ? and(
                    eq(scheduledTransferRuns.id, claimed.id),
                    eq(scheduledTransferRuns.status, 'sending'),
                  )
                : undefined,
            ),
          ),
        )
        .returning({ id: scheduledTransferRuns.id }),
    );
    return flagged.length;
  }

  private async askToReapprove(
    schedule: ScheduleRow,
    account: Signers | null,
    claimed?: RunRow,
  ): Promise<void> {
    const flagged = await this.flagUnsendable(schedule, account, claimed);
    if (flagged === 0) return;
    const held = schedule.holdSeconds !== null;
    await this.tell(schedule, {
      ...(held
        ? {
            title: `Your payment to ${schedule.recipientLabel} did not go out`,
            body: 'Your keys changed while it waited. No money moved. Open Prydd to send it again.',
          }
        : {
            title: `Approve your payments to ${schedule.recipientLabel} again`,
            body: 'Your keys changed, so the payments you set up need approving once more.',
          }),
    });
    this.logger.warn(
      `scheduled.needs_reapproval schedule=${schedule.id} runs=${flagged}`,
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
      if ((await this.moveRun(run, 'due')) !== 'due') continue;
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
    const abandoned = await this.db.client
      .update(scheduledTransferRuns)
      .set({
        // Approved once under keys that changed, so still owed an approval.
        status: sql`CASE WHEN ${scheduledTransferRuns.failureReason} IS NULL
          THEN 'cancelled' ELSE 'needs_reapproval' END`,
        updatedAt: now,
      })
      .where(
        and(
          eq(scheduledTransferRuns.status, 'awaiting_approval'),
          lte(
            scheduledTransferRuns.updatedAt,
            new Date(now.getTime() - UNAPPROVED_TTL_MS),
          ),
        ),
      )
      .returning({ id: scheduledTransferRuns.id });
    if (abandoned.length) {
      this.logger.log(`scheduled.abandoned runs=${abandoned.length}`);
    }

    const done = await this.db.client
      .select({ run: scheduledTransferRuns, schedule: scheduledTransfers })
      .from(scheduledTransferRuns)
      .innerJoin(
        scheduledTransfers,
        eq(scheduledTransfers.id, scheduledTransferRuns.scheduleId),
      )
      .where(
        and(
          inArray(scheduledTransferRuns.status, ['sent', 'cancelled']),
          isNotNull(scheduledTransferRuns.nonceAddress),
          isNull(scheduledTransferRuns.rentReclaimedAt),
          // Not in the blockhash the nonce last moved under, which the runtime
          // refuses to close.
          lte(
            scheduledTransferRuns.updatedAt,
            new Date(now.getTime() - 60_000),
          ),
        ),
      )
      .orderBy(asc(scheduledTransferRuns.updatedAt))
      .limit(50);
    for (const { run, schedule } of done) {
      try {
        // Cancelled while it was in flight, so it may have been paid after all.
        if (
          run.status === 'cancelled' &&
          run.signature &&
          (await this.outcomeOf(run)) === 'landed'
        ) {
          await this.markSent(run, schedule);
          continue;
        }
        if ((await this.chain.reclaim(run.nonceAddress!)) !== 'held') {
          await this.markReclaimed(run);
          continue;
        }
      } catch (err) {
        this.logger.warn(
          `scheduled.reclaim_failed run=${run.id}: ${messageOf(err)}`,
        );
      }
      // To the back of the queue, so one that cannot be closed yet does not
      // hold up the rest.
      await this.touch(run, now);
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
          isNull(scheduledTransfers.topUpRequestedAt),
          isNotNull(scheduledTransfers.primarySigner),
        ),
      );
    for (const schedule of schedules) {
      const runs = await this.runsOf(schedule.id);
      if (!needsTopUp(schedule, runs)) continue;
      const left = approvedLeft(runs);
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
        AND EXISTS (
          SELECT 1 FROM ${scheduledTransferRuns}
          WHERE ${scheduledTransferRuns.scheduleId} = ${scheduledTransfers.id}
        )
        AND NOT EXISTS (
          SELECT 1 FROM ${scheduledTransferRuns}
          WHERE ${scheduledTransferRuns.scheduleId} = ${scheduledTransfers.id}
            AND ${scheduledTransferRuns.status} NOT IN ('sent', 'cancelled', 'missed')
        )
    `);
  }

  private async queueBankRuns(
    schedule: ScheduleRow,
    db: Tx | DbService['client'] = this.db.client,
  ): Promise<void> {
    if (schedule.status !== 'active') return;
    const runs = await this.runsOf(schedule.id, db);
    if (schedule.repeat === 'once' && runs.length > 0) return;
    const waiting = runs.filter((r) =>
      ['approved', 'due'].includes(r.status),
    ).length;
    const target = schedule.repeat === 'once' ? 1 : BANK_RUNS_AHEAD;
    let next = Math.max(-1, ...runs.map((r) => r.sequence)) + 1;
    const now = new Date();
    for (let i = waiting; i < target; i++, next++) {
      await db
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

  /** Every change of a run that depends on its schedule goes through here. */
  private withSchedule<T>(
    scheduleId: string,
    work: (tx: Tx, schedule: ScheduleRow) => Promise<T>,
  ): Promise<T> {
    return this.db.client.transaction(async (tx) => {
      const [schedule] = await tx
        .select()
        .from(scheduledTransfers)
        .where(eq(scheduledTransfers.id, scheduleId))
        .for('update');
      return work(tx, schedule);
    });
  }

  private runsOf(
    scheduleId: string,
    db: Tx | DbService['client'] = this.db.client,
  ): Promise<RunRow[]> {
    return db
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

  /** Null when nothing can price it right now. */
  private async valueOf(
    mint: string,
    amountRaw: string,
    decimals: number | null,
  ): Promise<string | null> {
    try {
      return await usdValueOf(this.prices, mint, BigInt(amountRaw), decimals);
    } catch {
      return null;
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

  /** Only for the nonce that was closed: the run may have moved to another. */
  private async markReclaimed(run: RunRow): Promise<void> {
    await this.db.client
      .update(scheduledTransferRuns)
      .set({ rentReclaimedAt: new Date() })
      .where(
        and(
          eq(scheduledTransferRuns.id, run.id),
          eq(scheduledTransferRuns.nonceAddress, run.nonceAddress!),
        ),
      );
  }
}

const setupIntent = (scheduleId: string) => `scheduled:${scheduleId}`;

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function dueWithin(runs: RunRow[], now: Date, ms: number): RunRow[] {
  return runs.filter((r) => r.dueAt.getTime() < now.getTime() + ms);
}

function assertActive(schedule: ScheduleRow): void {
  if (schedule.status !== 'active') {
    throw new BadRequestException({
      code: 'SCHEDULE_NOT_ACTIVE',
      message: `this schedule is ${schedule.status}`,
    });
  }
}

function assertExtendable(schedule: ScheduleRow): void {
  if (schedule.rail !== 'wallet' || schedule.status !== 'active') {
    throw notExtendable('only an active wallet schedule takes more runs');
  }
}

function notExtendable(message: string): BadRequestException {
  return new BadRequestException({ code: 'NOT_EXTENDABLE', message });
}

function stillPreparing(): ConflictException {
  return new ConflictException({
    code: 'STILL_PREPARING',
    message: 'these payments are still being prepared',
  });
}

function sequencesFrom(first: number, repeat: Repeat): number[] {
  return Array.from({ length: RUNS_PER_APPROVAL[repeat] }, (_, i) => first + i);
}

function approvedLeft(runs: RunRow[]): number {
  return runs.filter((r) => ['approving', 'approved'].includes(r.status))
    .length;
}

/** Whether few enough approved runs are left to ask the Consumer for more. */
function needsTopUp(schedule: ScheduleRow, runs: RunRow[]): boolean {
  return (
    schedule.rail === 'wallet' &&
    schedule.status === 'active' &&
    schedule.repeat !== 'once' &&
    !runs.some((r) => r.status === 'needs_reapproval') &&
    approvedLeft(runs) <= TOP_UP_WHEN_LEFT[schedule.repeat]
  );
}

/**
 * What the next approval covers: runs already waiting for it, or the sequences
 * to prepare. In order: a preparation that did not finish, runs whose
 * signatures died, then the dates after the last one set up.
 */
function planExtension(
  schedule: ScheduleRow,
  runs: RunRow[],
  now: Date,
):
  | { waiting: RunRow[]; sequences?: undefined }
  | {
      waiting?: undefined;
      sequences: number[];
    } {
  const awaiting = runs.filter((r) => r.status === 'awaiting_approval');
  const unfinished = awaiting.filter((r) => !r.unsignedTxBase64);
  if (unfinished.length > 0) {
    const leaseFrom = now.getTime() - PREPARING_LEASE_MS;
    if (unfinished.some((r) => r.updatedAt.getTime() > leaseFrom)) {
      throw stillPreparing();
    }
    // The ones already prepared come too, or their dates would go unsigned.
    return { sequences: awaiting.map((r) => r.sequence) };
  }
  if (awaiting.length > 0) return { waiting: awaiting };

  const batch = RUNS_PER_APPROVAL[schedule.repeat];
  const dead = runs.filter((r) => r.status === 'needs_reapproval');
  if (dead.length > 0) {
    return { sequences: dead.slice(0, batch).map((r) => r.sequence) };
  }
  if (schedule.repeat === 'once') {
    throw notExtendable('a one-off payment has nothing more to approve');
  }
  if (!needsTopUp(schedule, runs)) {
    throw notExtendable('enough payments are approved already');
  }
  // While a schedule is active, a cancelled run is one nobody signed, so its
  // date is still open.
  let next =
    Math.max(
      -1,
      ...runs.filter((r) => r.status !== 'cancelled').map((r) => r.sequence),
    ) + 1;
  // A date that passed with nothing approved for it is not paid late.
  while (
    runDueAt(schedule.startsAt, schedule.timeZone, schedule.repeat, next) <= now
  ) {
    next++;
  }
  return { sequences: sequencesFrom(next, schedule.repeat) };
}

function parseAddress(raw: string): string {
  try {
    return new PublicKey(raw).toBase58();
  } catch {
    throw new BadRequestException({
      code: 'INVALID_RECIPIENT',
      message: 'toAddress is not a valid Solana address',
    });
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
    openingFeeRaw: run.openingFeeRaw,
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
  if (!carriesSignatures(tx, signers)) {
    throw new BadRequestException({
      code: 'INTENT_MISMATCH',
      message: 'a run is missing one of the Account’s signatures',
    });
  }
}

function carriesSignatures(
  tx: VersionedTransaction,
  signers: string[],
): boolean {
  const required = tx.message.staticAccountKeys
    .slice(0, tx.message.header.numRequiredSignatures)
    .map((key) => key.toBase58());
  return signers.every((signer) => {
    const index = required.indexOf(signer);
    return index >= 0 && tx.signatures[index].some((byte) => byte !== 0);
  });
}

/** Whether the Account's present keys are the ones that signed the run. */
function isSignedBy(run: RunRow, account: Signers): boolean {
  return (
    run.signedTxBase64 !== null &&
    carriesSignatures(
      readTransaction(Buffer.from(run.signedTxBase64, 'base64')),
      [account.primarySigner, account.approvalSigner],
    )
  );
}

/**
 * A cancellation is one System Program instruction: this nonce closed into the
 * fee payer. The fee payer signs whatever passes, so the program is checked as
 * strictly as the data: another program could read the same bytes as a drain.
 */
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
    tx.message.addressTableLookups.length > 0 ||
    !only ||
    !keys[only.programIdIndex]?.equals(SystemProgram.programId) ||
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
    held: schedule.holdSeconds !== null,
    createdAt: schedule.createdAt.toISOString(),
    approvedLeft: approvedLeft(runs),
    canApproveMore: needsTopUp(schedule, runs),
    needsReapproval: runs.some((r) => r.status === 'needs_reapproval'),
    nextRunAt:
      runs
        .filter((r) => ['approving', 'approved', 'due'].includes(r.status))
        .map((r) => r.dueAt.toISOString())
        .sort()[0] ?? null,
    runs: runs
      .filter(
        (r) =>
          r.status !== 'awaiting_approval' &&
          // Nobody signed it, so there is nothing to show as cancelled.
          !(r.status === 'cancelled' && schedule.status !== 'cancelled'),
      )
      .map((r) => ({
        id: r.id,
        sequence: r.sequence,
        dueAt: r.dueAt.toISOString(),
        status: r.status === 'approving' ? 'approved' : r.status,
        failureReason: r.failureReason,
        signature: r.signature,
        transferId: r.transferId,
        openingFeeRaw: r.openingFeeRaw,
      })),
  };
}
