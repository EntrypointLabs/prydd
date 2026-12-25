import { Injectable, Logger } from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import { DbService } from '../../db/db.service';
import {
  fiatNamedAccountConversions,
  fiatNamedAccountEntries,
  fiatNamedAccounts,
  fiatOrders,
} from '../../db/schema';
import {
  PajClient,
  PajRequestError,
  isPajRefusal,
  type PajVirtualAccountTransaction,
} from '../../settlement/providers/paj/paj.client';
import { FiatError } from '../fiat.errors';
import { FiatService } from '../fiat.service';
import type { FiatOrder } from '../fiat.types';
import {
  PAJ_DEPOSIT_ROUTE_ID,
  PAJ_MAX_DEPOSIT_NAIRA,
  PAJ_MIN_DEPOSIT_NAIRA,
  pajStatus,
} from '../providers/paj-fiat.provider';
import { PajPayoutBanksService } from '../providers/paj-payout-banks.service';
import { decimalToMinorFloor, numberToDecimal } from '../rate-math';

type AccountRow = typeof fiatNamedAccounts.$inferSelect;
type ConversionRow = typeof fiatNamedAccountConversions.$inferSelect;

const KOBO = 100n;
const USDC_DECIMALS = 6;
const NARRATION = 'Prydd naira to dollars';
/** Longer than opening an order takes, so one still `opening` was abandoned. */
const OPENING_ABANDONED_MS = 5 * 60_000;
/** The bank's clock and ours can disagree about when a withdrawal happened. */
const CLOCK_SLACK_MS = 60_000;
/** After this the app stops waiting; Activity still shows how it ended. */
const SHOWN_MOVING_MS = 60 * 60_000;
/** How long PAJ is asked what a converted payment became. */
const SETTLE_WATCH_MS = 7 * 24 * 60 * 60_000;
const SETTLE_BATCH = 50;

/**
 * What converting everything in the account would move now: whole naira, after
 * the bank's fee, up to the largest order PAJ takes. Null when that is less
 * than the smallest one, or PAJ is not taking withdrawals.
 */
function convertibleMinor(
  account: Pick<AccountRow, 'status' | 'availableMinor' | 'withdrawalFeeMinor'>,
): bigint | null {
  const { status, availableMinor, withdrawalFeeMinor } = account;
  if (status !== 'enabled') return null;
  if (availableMinor === null || withdrawalFeeMinor === null) return null;
  const naira = (availableMinor - withdrawalFeeMinor) / KOBO;
  if (naira < PAJ_MIN_DEPOSIT_NAIRA) return null;
  return (naira < PAJ_MAX_DEPOSIT_NAIRA ? naira : PAJ_MAX_DEPOSIT_NAIRA) * KOBO;
}

/**
 * Turns naira already sitting in a named account into dollars. PAJ converts
 * only new deposits by itself, so this opens a deposit order for the Consumer
 * and pays it from their naira, and PAJ delivers the USDC to their vault.
 */
@Injectable()
export class NamedAccountConversionsService {
  private readonly logger = new Logger(NamedAccountConversionsService.name);

  constructor(
    private readonly db: DbService,
    private readonly paj: PajClient,
    private readonly fiat: FiatService,
    private readonly banks: PajPayoutBanksService,
  ) {}

  /**
   * Returns the withdrawal that paid for it, or null when PAJ did not say
   * whether it went through; `resume` finds out.
   */
  async start(
    account: AccountRow,
    balanceAskedAt: Date,
  ): Promise<PajVirtualAccountTransaction | null> {
    const most = await this.mostMinor(account);
    if (most === null) {
      throw new FiatError(
        'NAMED_ACCOUNT_BALANCE_TOO_SMALL',
        "There isn't enough naira to move to dollars yet.",
      );
    }
    const amountMinor = await this.withinAllowance(account.userId, most);
    const conversion = await this.claim(
      account.id,
      amountMinor,
      balanceAskedAt,
    );
    if (!conversion) {
      throw new FiatError(
        'NAMED_ACCOUNT_CONVERT_IN_PROGRESS',
        'Your naira is already moving to dollars.',
        409,
      );
    }
    const { order, ...payment } = await this.openOrder(account, conversion);
    const paying = await this.move(conversion.id, 'opening', {
      status: 'paying',
      orderId: order.id,
      ...payment,
    });
    if (!paying) {
      await this.dropOrder(account.userId, order.id);
      throw couldNotConvert();
    }
    return this.pay(account, paying, order);
  }

  /**
   * Finishes a conversion whose withdrawal went unanswered. Asking again under
   * its key returns the first withdrawal if there was one, and is safe only
   * while the order's account still takes money. `lapsed` means that is over,
   * and the payments PAJ lists decide.
   */
  async resume(
    account: AccountRow,
  ): Promise<PajVirtualAccountTransaction | 'lapsed' | null> {
    const conversion = await this.live(account.id);
    if (conversion?.status !== 'paying') return null;
    const order = await this.fiat.order(account.userId, conversion.orderId!);
    const open =
      order.status === 'awaiting_payment'
        ? Date.parse(order.instructions.expiresAt ?? '') > Date.now()
        : order.status === 'processing' || order.status === 'completed';
    return open ? this.pay(account, conversion, order) : 'lapsed';
  }

  /** Settles a lapsed conversion from the payments already recorded. */
  async close(account: AccountRow): Promise<void> {
    const conversion = await this.live(account.id);
    if (conversion?.status !== 'paying') return;
    const entries = fiatNamedAccountEntries;
    const [withdrawal] = await this.db.client
      .select({ id: entries.providerTransactionId })
      .from(entries)
      .where(
        and(
          eq(entries.accountId, account.id),
          eq(entries.direction, 'debit'),
          eq(entries.amountMinor, conversion.amountMinor),
          isNull(entries.onrampOrderId),
          gte(
            entries.occurredAt,
            new Date(conversion.createdAt.getTime() - CLOCK_SLACK_MS),
          ),
          notExists(
            this.db.client
              .select({ id: fiatNamedAccountConversions.id })
              .from(fiatNamedAccountConversions)
              .where(
                and(
                  eq(fiatNamedAccountConversions.accountId, account.id),
                  eq(
                    fiatNamedAccountConversions.withdrawalId,
                    entries.providerTransactionId,
                  ),
                ),
              ),
          ),
        ),
      )
      .orderBy(asc(entries.occurredAt))
      .limit(1);
    if (withdrawal) {
      await this.move(conversion.id, 'paying', {
        status: 'paid',
        withdrawalId: withdrawal.id,
      });
      return;
    }
    this.logger.warn(
      `named_account.convert_lapsed conversion=${conversion.id}`,
    );
    await this.fail(account.userId, conversion);
  }

  /**
   * Records the dollars each converted payment became, whether PAJ converted
   * it or the Consumer did, and gives up on a conversion whose withdrawal the
   * bank turned down or sent back.
   */
  async settle(account: AccountRow): Promise<void> {
    const entries = fiatNamedAccountEntries;
    const conversions = fiatNamedAccountConversions;
    const since = new Date(Date.now() - SETTLE_WATCH_MS);
    const automatic = await this.db.client
      .select({ id: entries.id, reference: entries.onrampOrderId })
      .from(entries)
      .where(
        and(
          eq(entries.accountId, account.id),
          eq(entries.direction, 'credit'),
          eq(entries.autoConvertStatus, 'completed'),
          isNull(entries.settlementSignature),
          gt(entries.occurredAt, since),
        ),
      )
      .limit(SETTLE_BATCH);
    const paid = await this.db.client
      .select({
        id: entries.id,
        status: entries.status,
        reference: fiatOrders.providerReference,
        conversion: conversions,
      })
      .from(conversions)
      .innerJoin(
        entries,
        and(
          eq(entries.accountId, conversions.accountId),
          eq(entries.providerTransactionId, conversions.withdrawalId),
        ),
      )
      .innerJoin(fiatOrders, eq(fiatOrders.id, conversions.orderId))
      .where(
        and(
          eq(conversions.accountId, account.id),
          eq(conversions.status, 'paid'),
          isNull(entries.settlementSignature),
          gt(conversions.createdAt, since),
        ),
      )
      .limit(SETTLE_BATCH);
    for (const row of paid) {
      if (row.status === 'failed' || row.status === 'reversed') {
        await this.fail(account.userId, row.conversion);
      } else if (row.reference) {
        await this.recordDollars(row.id, row.reference);
      }
    }
    for (const row of automatic) {
      if (row.reference) await this.recordDollars(row.id, row.reference);
    }
  }

  /** What `start` would move now, or null when it would refuse. */
  async convertibleMinor(account: AccountRow): Promise<bigint | null> {
    const live = await this.live(account.id);
    if (live && !abandoned(live)) return null;
    return this.mostMinor(account);
  }

  private async mostMinor(account: AccountRow): Promise<bigint | null> {
    if (account.availableMinor === null) return null;
    const converting = await this.convertingMinor(account.id);
    return convertibleMinor({
      ...account,
      availableMinor: account.availableMinor - converting,
    });
  }

  /**
   * The naira on its way to dollars now, whoever sent it, for the app to show
   * as moving.
   */
  async movingMinor(accountId: string): Promise<bigint | null> {
    const [paid, converting] = await Promise.all([
      this.payingMinor(accountId),
      this.convertingMinor(accountId),
    ]);
    return paid + converting || null;
  }

  /**
   * Recent deposits PAJ is still converting. Its balance can count them until
   * it is done, and moving the same naira twice would fail one of the two.
   */
  private async convertingMinor(accountId: string): Promise<bigint> {
    const entries = fiatNamedAccountEntries;
    const [row] = await this.db.client
      .select({
        minor: sql<string>`coalesce(sum(${entries.amountMinor} - ${entries.feeMinor}), 0)`,
      })
      .from(entries)
      .where(
        and(
          eq(entries.accountId, accountId),
          eq(entries.direction, 'credit'),
          inArray(entries.autoConvertStatus, ['pending', 'processing']),
          gt(entries.occurredAt, new Date(Date.now() - SHOWN_MOVING_MS)),
        ),
      );
    return BigInt(row.minor);
  }

  private async payingMinor(accountId: string): Promise<bigint> {
    const conversions = fiatNamedAccountConversions;
    const entries = fiatNamedAccountEntries;
    const [moving] = await this.db.client
      .select({ amountMinor: conversions.amountMinor })
      .from(conversions)
      .leftJoin(
        entries,
        and(
          eq(entries.accountId, conversions.accountId),
          eq(entries.providerTransactionId, conversions.withdrawalId),
        ),
      )
      .where(
        and(
          eq(conversions.accountId, accountId),
          gt(conversions.createdAt, new Date(Date.now() - SHOWN_MOVING_MS)),
          or(
            inArray(conversions.status, ['opening', 'paying']),
            and(
              eq(conversions.status, 'paid'),
              isNull(entries.usdcMinor),
              or(
                isNull(entries.status),
                inArray(entries.status, ['pending', 'successful']),
              ),
            ),
          ),
        ),
      )
      .orderBy(desc(conversions.createdAt))
      .limit(1);
    return moving?.amountMinor ?? 0n;
  }

  /** The amount, cut to what is left of the Consumer's daily allowance. */
  private async withinAllowance(
    userId: string,
    amountMinor: bigint,
  ): Promise<bigint> {
    const { limitMinor, used } = await this.fiat.limits(userId);
    const left = ((BigInt(limitMinor) - BigInt(used.receive)) / KOBO) * KOBO;
    if (amountMinor <= left) return amountMinor;
    if (left >= PAJ_MIN_DEPOSIT_NAIRA * KOBO) return left;
    throw new FiatError(
      'LIMIT_REACHED',
      "You've reached today's limit for adding naira. Try again tomorrow.",
      403,
    );
  }

  /**
   * The database allows an account one live conversion; null means it has one,
   * or had one paid since the balance was asked for. That balance can still
   * count the naira the other conversion took.
   */
  private async claim(
    accountId: string,
    amountMinor: bigint,
    balanceAskedAt: Date,
  ): Promise<ConversionRow | null> {
    await this.db.client
      .update(fiatNamedAccountConversions)
      .set({ status: 'failed', updatedAt: new Date() })
      .where(
        and(
          eq(fiatNamedAccountConversions.accountId, accountId),
          eq(fiatNamedAccountConversions.status, 'opening'),
          lt(
            fiatNamedAccountConversions.createdAt,
            new Date(Date.now() - OPENING_ABANDONED_MS),
          ),
        ),
      );
    return this.db.client.transaction(async (tx) => {
      const [row] = await tx
        .insert(fiatNamedAccountConversions)
        .values({
          accountId,
          status: 'opening',
          amountMinor,
          createdAt: new Date(),
        })
        .onConflictDoNothing()
        .returning();
      if (!row) return null;
      const [paidSince] = await tx
        .select({ id: fiatNamedAccountConversions.id })
        .from(fiatNamedAccountConversions)
        .where(
          and(
            eq(fiatNamedAccountConversions.accountId, accountId),
            eq(fiatNamedAccountConversions.status, 'paid'),
            gte(fiatNamedAccountConversions.updatedAt, balanceAskedAt),
          ),
        )
        .limit(1);
      if (!paidSince) return row;
      await tx
        .delete(fiatNamedAccountConversions)
        .where(eq(fiatNamedAccountConversions.id, row.id));
      return null;
    });
  }

  private async openOrder(
    account: AccountRow,
    conversion: ConversionRow,
  ): Promise<{ order: FiatOrder; bankCode: string; amountMinor: bigint }> {
    let order: FiatOrder | null = null;
    try {
      const quote = await this.fiat.quote(account.userId, {
        routeId: PAJ_DEPOSIT_ROUTE_ID,
        amountMinor: conversion.amountMinor.toString(),
      });
      order = await this.fiat.create(
        account.userId,
        { quoteId: quote.id, idempotencyKey: conversion.id, fields: {} },
        'naira_account',
      );
      const { accountNumber, bankName, transferAmount } = order.instructions;
      const amountMinor = BigInt(transferAmount?.amountMinor ?? 0);
      if (
        order.status !== 'awaiting_payment' ||
        !accountNumber ||
        !bankName ||
        amountMinor <= 0n ||
        amountMinor > conversion.amountMinor
      ) {
        throw new Error(`order ${order.id} cannot be paid from the account`);
      }
      const bankCode = await this.banks.codeForName(bankName);
      if (!bankCode) throw new Error(`no single bank is called "${bankName}"`);
      return { order, bankCode, amountMinor };
    } catch (error) {
      this.logger.warn(
        `named_account.convert_not_opened conversion=${conversion.id} error=${describe(error)}`,
      );
      await this.move(conversion.id, 'opening', { status: 'failed' });
      if (order) await this.dropOrder(account.userId, order.id);
      throw error instanceof FiatError && error.getStatus() < 500
        ? error
        : couldNotConvert();
    }
  }

  private async pay(
    account: AccountRow,
    conversion: ConversionRow,
    order: FiatOrder,
  ): Promise<PajVirtualAccountTransaction | null> {
    let sent: PajVirtualAccountTransaction;
    try {
      sent = await this.paj.withdrawFromVirtualAccount(account.externalUserId, {
        amount: Number(conversion.amountMinor) / Number(KOBO),
        bankCode: conversion.bankCode!,
        accountNumber: order.instructions.accountNumber!,
        narration: NARRATION,
        idempotencyKey: conversion.id,
      });
    } catch (error) {
      this.logger.warn(
        `named_account.convert_not_paid conversion=${conversion.id} error=${describe(error)}`,
      );
      if (!nothingSent(error)) return null;
      await this.fail(account.userId, conversion);
      throw couldNotConvert();
    }
    await this.move(conversion.id, 'paying', {
      status: 'paid',
      withdrawalId: sent.id,
    });
    return sent;
  }

  private async recordDollars(
    entryId: string,
    reference: string,
  ): Promise<void> {
    const order = await this.paj.getTransaction(reference);
    const usdc = order?.usdcAmount ?? order?.amount;
    if (!order || usdc == null || pajStatus(order) !== 'completed') return;
    await this.db.client
      .update(fiatNamedAccountEntries)
      .set({
        usdcMinor: decimalToMinorFloor(numberToDecimal(usdc), USDC_DECIMALS),
        settlementSignature: order.signature ?? null,
        updatedAt: new Date(),
      })
      .where(eq(fiatNamedAccountEntries.id, entryId));
  }

  private async live(accountId: string): Promise<ConversionRow | null> {
    const [row] = await this.db.client
      .select()
      .from(fiatNamedAccountConversions)
      .where(
        and(
          eq(fiatNamedAccountConversions.accountId, accountId),
          inArray(fiatNamedAccountConversions.status, ['opening', 'paying']),
        ),
      );
    return row ?? null;
  }

  private async fail(userId: string, conversion: ConversionRow): Promise<void> {
    await this.move(conversion.id, conversion.status, { status: 'failed' });
    if (conversion.orderId) await this.dropOrder(userId, conversion.orderId);
  }

  /** An unpaid order would hold the daily allowance until its window ends. */
  private async dropOrder(userId: string, orderId: string): Promise<void> {
    try {
      await this.fiat.expireUnpaid(userId, orderId);
    } catch (error) {
      this.logger.warn(
        `named_account.convert_order_kept order=${orderId} error=${describe(error)}`,
      );
    }
  }

  /** Null when something else moved it first. */
  private async move(
    id: string,
    from: ConversionRow['status'],
    change: Partial<ConversionRow>,
  ): Promise<ConversionRow | null> {
    const [row] = await this.db.client
      .update(fiatNamedAccountConversions)
      .set({ ...change, updatedAt: new Date() })
      .where(
        and(
          eq(fiatNamedAccountConversions.id, id),
          eq(fiatNamedAccountConversions.status, from),
        ),
      )
      .returning();
    return row ?? null;
  }
}

function abandoned(conversion: ConversionRow): boolean {
  return (
    conversion.status === 'opening' &&
    conversion.createdAt.getTime() < Date.now() - OPENING_ABANDONED_MS
  );
}

/** PAJ answers 503 while it is not taking withdrawals. */
function nothingSent(error: unknown): boolean {
  return (
    isPajRefusal(error) ||
    (error instanceof PajRequestError && error.status === 503)
  );
}

export function couldNotConvert(): FiatError {
  return new FiatError(
    'NAMED_ACCOUNT_CONVERT_FAILED',
    "We couldn't move your naira to dollars. It's still in your account.",
    503,
  );
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
