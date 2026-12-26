import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNotNull,
  isNull,
  min,
  or,
  sql,
} from 'drizzle-orm';
import { DbService } from '../../db/db.service';
import {
  fiatNamedAccountConversions,
  fiatNamedAccountEntries,
  fiatNamedAccounts,
} from '../../db/schema';
import {
  PajClient,
  PajRequestError,
  isPajRefusal,
  usdcConversion,
  type PajConversion,
  type PajVirtualAccount,
  type PajVirtualAccountTransaction,
} from '../../settlement/providers/paj/paj.client';
import { consumerIds, listsConsumer } from '../consumer-list';
import { FiatError } from '../fiat.errors';
import { decimalToMinor } from '../fiat-money';
import { FIAT_STORE } from '../fiat.repository';
import type { FiatStore } from '../fiat.repository';
import { bankLogoKeyForName } from '../providers/bank-logos';
import { numberToDecimal } from '../rate-math';
import { FiatVerificationService } from '../verification/verification.service';
import {
  NamedAccountConversionsService,
  couldNotConvert,
} from './conversions.service';
import type {
  NamedAccountEntryView,
  NamedAccountView,
} from './named-accounts.types';

const PROVIDER = 'paj';
const NAIRA_DECIMALS = 2;
const PAGE_SIZE = 30;
/** Pages read for one account in one go; a longer catch-up resumes next hour. */
const MAX_PAGES = 20;
/**
 * How far before its last complete pass the hourly catch-up reads again, to
 * pick up payments whose status changed since, such as a reversal.
 */
const RECHECK_MS = 7 * 24 * 60 * 60_000;
/** How far either side of a payment's time a webhook looks for it. */
const LOCATE_MS = 60_000;
/** A balance read this recently is shown without asking PAJ again. */
const BALANCE_FRESH_MS = 30_000;
const CATCH_UP_BATCH = 500;
const RECENT_ENTRIES = 20;

type AccountRow = typeof fiatNamedAccounts.$inferSelect;
type ShownEntry = typeof fiatNamedAccountEntries.$inferSelect & {
  /** Set on the withdrawal behind a conversion the Consumer asked for. */
  conversionId: string | null;
};

/**
 * A Consumer's own naira account at PAJ, in their verified name. PAJ holds
 * the naira; this records the account, PAJ's latest figures for it and each
 * payment in or out. Every figure comes from PAJ's API, never from a webhook
 * body. New deposits become dollars at PAJ when the Consumer asks for that;
 * naira already held is moved by NamedAccountConversionsService.
 */
@Injectable()
export class NamedAccountsService {
  private readonly logger = new Logger(NamedAccountsService.name);

  constructor(
    private readonly db: DbService,
    private readonly config: ConfigService,
    private readonly paj: PajClient,
    private readonly verification: FiatVerificationService,
    private readonly conversions: NamedAccountConversionsService,
    @Inject(FIAT_STORE) private readonly store: FiatStore,
  ) {}

  private testers(): string | undefined {
    return this.config.get<string>('FIAT_NAMED_ACCOUNTS_TESTERS');
  }

  /** On for someone. Accounts already open are kept up to date while it is. */
  private enabled(): boolean {
    return consumerIds(this.testers()).length > 0;
  }

  private openTo(userId: string): boolean {
    return listsConsumer(this.testers(), userId);
  }

  async view(userId: string): Promise<NamedAccountView> {
    if (!this.openTo(userId)) {
      return {
        available: false,
        convertAvailable: false,
        verified: false,
        account: null,
        entries: [],
      };
    }
    const verified = (await this.verifiedExternalUserId(userId)) !== null;
    let row = await this.row(userId);
    if (row?.status === 'opening' && verified) {
      row = await this.finishOpening(row);
    } else if (row && row.status !== 'closed' && stale(row)) {
      const known = row;
      await this.follow(known);
      row = await this.refresh(known).catch((error: unknown) => {
        this.logger.warn(
          `named_account.refresh_failed account=${known.id} error=${describe(error)}`,
        );
        return known;
      });
    }
    return this.present(verified, row);
  }

  /**
   * Opens the Consumer's account, or returns the one they have. Only an
   * account still opening takes the choice given here; an open one changes it
   * through setAutoConvert.
   */
  async open(userId: string, autoConvert: boolean): Promise<NamedAccountView> {
    this.assertOpenTo(userId);
    const externalUserId = await this.verifiedExternalUserId(userId);
    if (!externalUserId) {
      throw new FiatError(
        'VERIFICATION_REQUIRED',
        'Verify your identity to open a naira account.',
        403,
      );
    }
    if (autoConvert) await this.wanted({ userId, autoConvert });
    await this.db.client
      .insert(fiatNamedAccounts)
      .values({
        userId,
        provider: PROVIDER,
        externalUserId,
        status: 'opening',
        autoConvert,
      })
      .onConflictDoUpdate({
        target: [fiatNamedAccounts.userId, fiatNamedAccounts.provider],
        set: { autoConvert, updatedAt: new Date() },
        setWhere: eq(fiatNamedAccounts.status, 'opening'),
      });
    let row = (await this.row(userId))!;
    if (row.status === 'opening') row = (await this.finishOpening(row, true))!;
    return this.present(true, row);
  }

  /** PAJ is told first, so a choice it did not take is never shown as made. */
  async setAutoConvert(
    userId: string,
    autoConvert: boolean,
  ): Promise<NamedAccountView> {
    this.assertOpenTo(userId);
    const held = await this.row(userId);
    if (!held) throw noAccount();
    if (held.status === 'enabled' || held.status === 'disabled') {
      const conversion = await this.wanted({ userId, autoConvert });
      try {
        await this.paj.setVirtualAccountConversion(
          held.externalUserId,
          conversion,
        );
      } catch (error) {
        this.logger.warn(
          `named_account.auto_convert_failed account=${held.id} error=${describe(error)}`,
        );
        throw new FiatError(
          'NAMED_ACCOUNT_CHOICE_FAILED',
          "We couldn't change auto-convert. Try again in a moment.",
          503,
        );
      }
    }
    const [row] = await this.db.client
      .update(fiatNamedAccounts)
      .set({ autoConvert, updatedAt: new Date() })
      .where(eq(fiatNamedAccounts.id, held.id))
      .returning();
    const verified = (await this.verifiedExternalUserId(userId)) !== null;
    return this.present(verified, row);
  }

  /** Moves the naira already in the account to dollars, all that can go now. */
  async convert(userId: string): Promise<NamedAccountView> {
    this.assertOpenTo(userId);
    const held = await this.row(userId);
    if (!held || held.status === 'opening' || held.status === 'closed') {
      throw noAccount();
    }
    const row = await this.refresh(held).catch((error: unknown) => {
      this.logger.warn(
        `named_account.refresh_failed account=${held.id} error=${describe(error)}`,
      );
      throw new FiatError(
        'NAMED_ACCOUNT_UNREACHABLE',
        "We couldn't check your naira balance. Try again in a moment.",
        503,
      );
    });
    const withdrawal = await this.conversions.start(row);
    if (withdrawal) await this.recordEntries(row.id, [withdrawal]);
    if (withdrawal?.status === 'FAILED') {
      await this.conversions.settle(row);
      throw couldNotConvert();
    }
    const after = await this.refresh(row).catch(() => row);
    const verified = (await this.verifiedExternalUserId(userId)) !== null;
    return this.present(verified, after);
  }

  /**
   * Acts on a PAJ payment webhook that has already proved itself. The body
   * only names whose account to look at again and which payment to look for;
   * false means it named no account of ours.
   */
  async applyHook(body: Record<string, unknown>): Promise<boolean> {
    if (!this.enabled()) return false;
    const event = typeof body.event === 'string' ? body.event : '';
    const externalUserId =
      typeof body.externalUserId === 'string' ? body.externalUserId : null;
    if (!event.startsWith('virtual_account.') || !externalUserId) return false;
    const [row] = await this.db.client
      .select()
      .from(fiatNamedAccounts)
      .where(
        and(
          eq(fiatNamedAccounts.provider, PROVIDER),
          eq(fiatNamedAccounts.externalUserId, externalUserId),
        ),
      );
    if (!row || row.status === 'opening' || row.status === 'closed') {
      return false;
    }
    const transactionId =
      typeof body.transactionId === 'string' ? body.transactionId : null;
    const sentAt = typeof body.time === 'string' ? new Date(body.time) : null;
    await this.recordUntilSeen(
      row,
      transactionId,
      sentAt && !Number.isNaN(sentAt.getTime()) ? sentAt : null,
    );
    await this.conversions.settle(row);
    await this.refresh(row);
    return true;
  }

  /**
   * Webhooks are retried only five times, so this reads every open account
   * once an hour for anything they missed, in batches that walk the whole
   * table.
   */
  @Cron(CronExpression.EVERY_HOUR)
  async scheduledCatchUp(): Promise<void> {
    if (!this.enabled()) return;
    let after = '';
    for (;;) {
      const rows = await this.db.client
        .select()
        .from(fiatNamedAccounts)
        .where(
          and(
            eq(fiatNamedAccounts.provider, PROVIDER),
            inArray(fiatNamedAccounts.status, [
              'opening',
              'enabled',
              'disabled',
            ]),
            gt(fiatNamedAccounts.id, after),
          ),
        )
        .orderBy(asc(fiatNamedAccounts.id))
        .limit(CATCH_UP_BATCH);
      for (const row of rows) {
        try {
          if (row.status !== 'opening') await this.catchUp(row);
          else if (this.openTo(row.userId)) await this.finishOpening(row);
        } catch (error) {
          this.logger.warn(
            `named_account.catch_up_failed account=${row.id} error=${describe(error)}`,
          );
        }
      }
      if (rows.length < CATCH_UP_BATCH) return;
      after = rows[rows.length - 1].id;
    }
  }

  /** Records any payment not yet recorded, then PAJ's figures after them. */
  async catchUp(row: AccountRow): Promise<AccountRow> {
    await this.recordSinceLastPass(row);
    await this.follow(row);
    return this.refresh(row);
  }

  /**
   * Moves on whatever is turning into dollars. Never fatal: the account still
   * shows, and the next look tries again.
   */
  private async follow(row: AccountRow): Promise<void> {
    try {
      const withdrawal = await this.conversions.resume(row);
      if (withdrawal === 'lapsed') {
        await this.readUntilFound(row, {}, null, 1);
        await this.conversions.close(row);
      } else if (withdrawal) {
        await this.recordEntries(row.id, [withdrawal]);
      }
      await this.conversions.settle(row);
    } catch (error) {
      this.logger.warn(
        `named_account.follow_failed account=${row.id} error=${describe(error)}`,
      );
    }
  }

  /**
   * Reads every payment since the last complete pass, less RECHECK_MS, or
   * since the oldest payment still pending here if that is older. The range
   * ends at a fixed `to`, so its pages hold still while new payments arrive;
   * a range longer than MAX_PAGES resumes from the next page an hour later,
   * and only a finished range moves the starting point on.
   */
  async recordSinceLastPass(row: AccountRow): Promise<void> {
    const until = row.entriesSyncUntil ?? new Date();
    const from = await this.rangeStart(row);
    const first = row.entriesSyncNextPage ?? 1;
    for (let page = first; page < first + MAX_PAGES; page++) {
      const list = await this.paj.listVirtualAccountTransactions(
        row.externalUserId,
        { page, size: PAGE_SIZE, from, to: until },
      );
      await this.recordEntries(row.id, list.data);
      if (list.data.length === 0 || page * PAGE_SIZE >= list.total) {
        await this.saveProgress(row.id, {
          entriesSyncedThrough: until,
          entriesSyncUntil: null,
          entriesSyncNextPage: null,
        });
        return;
      }
    }
    await this.saveProgress(row.id, {
      entriesSyncUntil: until,
      entriesSyncNextPage: first + MAX_PAGES,
    });
    this.logger.warn(
      `named_account.catch_up_continues account=${row.id} next_page=${first + MAX_PAGES}`,
    );
  }

  /**
   * Finds the payment a webhook named, however far back it is: first in the
   * minute around the time held for it here, or failing that the time the
   * webhook gave, then newest first. The time only says where to look; what
   * is recorded still comes from PAJ's list. With no payment named it reads
   * one page; the hourly pass covers anything else.
   */
  async recordUntilSeen(
    row: AccountRow,
    transactionId: string | null,
    sentAt: Date | null = null,
  ): Promise<void> {
    if (!transactionId) {
      await this.readUntilFound(row, {}, null, 1);
      return;
    }
    const at = (await this.heldAt(row.id, transactionId)) ?? sentAt;
    const around = at && {
      from: new Date(at.getTime() - LOCATE_MS),
      to: new Date(at.getTime() + LOCATE_MS),
    };
    if (around && (await this.readUntilFound(row, around, transactionId))) {
      return;
    }
    await this.readUntilFound(row, {}, transactionId);
  }

  /** True once the named payment turned up. */
  private async readUntilFound(
    row: AccountRow,
    range: { from?: Date; to?: Date },
    transactionId: string | null,
    pages = MAX_PAGES,
  ): Promise<boolean> {
    for (let page = 1; page <= pages; page++) {
      const list = await this.paj.listVirtualAccountTransactions(
        row.externalUserId,
        { page, size: PAGE_SIZE, ...range },
      );
      await this.recordEntries(row.id, list.data);
      if (list.data.some((tx) => tx.id === transactionId)) return true;
      if (list.data.length === 0 || page * PAGE_SIZE >= list.total) break;
    }
    return false;
  }

  private async heldAt(
    accountId: string,
    transactionId: string,
  ): Promise<Date | null> {
    const [held] = await this.db.client
      .select({ occurredAt: fiatNamedAccountEntries.occurredAt })
      .from(fiatNamedAccountEntries)
      .where(
        and(
          eq(fiatNamedAccountEntries.accountId, accountId),
          eq(fiatNamedAccountEntries.providerTransactionId, transactionId),
        ),
      );
    return held?.occurredAt ?? null;
  }

  /**
   * Moving the start mid-range only trims the oldest end of a newest-first
   * list, so the pages a resumed range has not read yet stay where they were.
   */
  private async rangeStart(row: AccountRow): Promise<Date | undefined> {
    if (!row.entriesSyncedThrough) return undefined;
    const recheck = new Date(row.entriesSyncedThrough.getTime() - RECHECK_MS);
    const [held] = await this.db.client
      .select({ oldestPending: min(fiatNamedAccountEntries.occurredAt) })
      .from(fiatNamedAccountEntries)
      .where(
        and(
          eq(fiatNamedAccountEntries.accountId, row.id),
          eq(fiatNamedAccountEntries.status, 'pending'),
        ),
      );
    const oldestPending = held?.oldestPending ?? null;
    return oldestPending && oldestPending < recheck ? oldestPending : recheck;
  }

  private async saveProgress(
    id: string,
    progress: Partial<
      Pick<
        AccountRow,
        'entriesSyncedThrough' | 'entriesSyncUntil' | 'entriesSyncNextPage'
      >
    >,
  ): Promise<void> {
    await this.db.client
      .update(fiatNamedAccounts)
      .set({ ...progress, updatedAt: new Date() })
      .where(eq(fiatNamedAccounts.id, id));
  }

  /**
   * One statement per page; a payment already held only changes status, its
   * own or its conversion's.
   */
  private async recordEntries(
    accountId: string,
    transactions: PajVirtualAccountTransaction[],
  ): Promise<void> {
    const byId = new Map(transactions.map((tx) => [tx.id, tx]));
    if (byId.size === 0) return;
    const entry = fiatNamedAccountEntries;
    await this.db.client
      .insert(fiatNamedAccountEntries)
      .values(
        [...byId.values()].map((tx) => ({
          accountId,
          providerTransactionId: tx.id,
          direction:
            tx.type === 'CREDIT' ? ('credit' as const) : ('debit' as const),
          status: ENTRY_STATUS[tx.status],
          amountMinor: toMinor(tx.amount),
          feeMinor: toMinor(tx.fee),
          counterpartyName: tx.counterparty?.accountName ?? null,
          counterpartyBank: tx.counterparty?.bankName ?? null,
          autoConvertStatus: tx.conversionStatus
            ? AUTO_CONVERT_STATUS[tx.conversionStatus]
            : null,
          autoConvertReason: tx.conversionReason ?? null,
          onrampOrderId: tx.onrampOrderId ?? null,
          occurredAt: new Date(tx.time),
        })),
      )
      .onConflictDoUpdate({
        target: [
          fiatNamedAccountEntries.accountId,
          fiatNamedAccountEntries.providerTransactionId,
        ],
        set: {
          status: sql`excluded.status`,
          autoConvertStatus: sql`excluded.auto_convert_status`,
          autoConvertReason: sql`excluded.auto_convert_reason`,
          onrampOrderId: sql`excluded.onramp_order_id`,
          updatedAt: new Date(),
        },
        setWhere: sql`(${entry.status}, ${entry.autoConvertStatus}, ${entry.autoConvertReason}, ${entry.onrampOrderId}) IS DISTINCT FROM (excluded.status, excluded.auto_convert_status, excluded.auto_convert_reason, excluded.onramp_order_id)`,
      });
  }

  /**
   * PAJ's open call is idempotent, so a row left opening by a timeout or a
   * crash is finished by calling it again. A 409 means another call is still
   * opening it; the row stays opening for the next try. A refusal that a
   * retry would not change removes the row, so only the Consumer tapping
   * Create again asks PAJ again.
   */
  private async finishOpening(
    row: AccountRow,
    rethrow = false,
  ): Promise<AccountRow | null> {
    try {
      return await this.save(
        row,
        await this.paj.openVirtualAccount(
          row.externalUserId,
          row.autoConvert ? await this.wanted(row) : undefined,
        ),
      );
    } catch (error) {
      if (error instanceof PajRequestError && error.status === 409) return row;
      this.logger.warn(
        `named_account.open_failed account=${row.id} error=${describe(error)}`,
      );
      if (isPajRefusal(error)) {
        await this.db.client
          .delete(fiatNamedAccounts)
          .where(
            and(
              eq(fiatNamedAccounts.id, row.id),
              eq(fiatNamedAccounts.status, 'opening'),
            ),
          );
        if (!rethrow) return null;
        throw error.status === 403
          ? new FiatError(
              'VERIFICATION_REQUIRED',
              'Verify your identity to open a naira account.',
              403,
            )
          : new FiatError(
              'NAMED_ACCOUNT_OPEN_REFUSED',
              "Our naira partner couldn't open this account.",
              422,
            );
      }
      if (!rethrow) return row;
      throw new FiatError(
        'NAMED_ACCOUNT_OPEN_FAILED',
        "We couldn't open your naira account. Try again in a moment.",
        503,
      );
    }
  }

  /** PAJ answers 404 for an account it has closed. */
  private async refresh(row: AccountRow): Promise<AccountRow> {
    const account = await this.paj.getVirtualAccount(row.externalUserId);
    if (account) return this.save(row, account);
    const [closed] = await this.db.client
      .update(fiatNamedAccounts)
      .set({ status: 'closed', updatedAt: new Date() })
      .where(eq(fiatNamedAccounts.id, row.id))
      .returning();
    this.logger.warn(`named_account.closed account=${row.id}`);
    return closed;
  }

  private async save(
    held: AccountRow,
    account: PajVirtualAccount,
  ): Promise<AccountRow> {
    const now = new Date();
    const [row] = await this.db.client
      .update(fiatNamedAccounts)
      .set({
        status: account.status === 'ENABLED' ? 'enabled' : 'disabled',
        accountNumber: account.accountNumber,
        accountName: account.accountName,
        bankName: account.bankName ?? null,
        balanceMinor: toMinor(account.balance),
        availableMinor: toMinor(account.availableBalance),
        withdrawalFeeMinor:
          account.withdrawalFee === undefined || account.withdrawalFee === null
            ? null
            : toMinor(account.withdrawalFee),
        observedAt: now,
        updatedAt: now,
      })
      .where(eq(fiatNamedAccounts.id, held.id))
      .returning();
    await this.align(row, account);
    return row;
  }

  /**
   * The Consumer's choice is the one held here. PAJ can differ after a save
   * that timed out, when the account was already open and so ignored the
   * choice sent with it, or when the daily allowance ran out or came back.
   */
  private async align(
    row: AccountRow,
    account: PajVirtualAccount,
  ): Promise<void> {
    try {
      const wanted = await this.wanted(row);
      if (sameConversion(wanted, account.conversion)) return;
      await this.paj.setVirtualAccountConversion(row.externalUserId, wanted);
    } catch (error) {
      this.logger.warn(
        `named_account.align_failed account=${row.id} error=${describe(error)}`,
      );
    }
  }

  /**
   * What PAJ should be doing now. Dollars only ever go to the Consumer's own
   * vault, read here each time. PAJ converts a payment as it lands and knows
   * nothing of our daily allowance, so with none left it is told to stop and
   * later payments stay naira until there is room again.
   */
  private async wanted(
    row: Pick<AccountRow, 'userId' | 'autoConvert'>,
  ): Promise<PajConversion> {
    if (!row.autoConvert) return { enabled: false };
    const vault = await this.store.vault(row.userId);
    if (!vault) {
      throw new FiatError(
        'ACCOUNT_NOT_READY',
        'Your Account is still being set up.',
        409,
      );
    }
    return (await this.conversions.hasAllowance(row.userId))
      ? usdcConversion(vault)
      : { enabled: false };
  }

  private assertOpenTo(userId: string): void {
    if (this.openTo(userId)) return;
    throw new FiatError(
      'NAMED_ACCOUNTS_UNAVAILABLE',
      'Naira accounts are not open yet.',
      503,
    );
  }

  private async present(
    verified: boolean,
    row: AccountRow | null,
  ): Promise<NamedAccountView> {
    if (!row) {
      return {
        available: true,
        convertAvailable: true,
        verified,
        account: null,
        entries: [],
      };
    }
    const [entries, convertible, moving] = await Promise.all([
      this.recentEntries(row.id),
      this.conversions.convertibleMinor(row),
      this.conversions.movingMinor(row.id),
    ]);
    return {
      available: true,
      convertAvailable: true,
      verified,
      account: accountView(row, convertible, moving),
      entries: entries.map(entryView),
    };
  }

  /**
   * The latest payments, leaving out the debits PAJ makes to pay for its own
   * conversions: the credit each one converted already says so.
   */
  private async recentEntries(accountId: string): Promise<ShownEntry[]> {
    const conversions = fiatNamedAccountConversions;
    return this.db.client
      .select({
        ...getTableColumns(fiatNamedAccountEntries),
        conversionId: conversions.id,
      })
      .from(fiatNamedAccountEntries)
      .leftJoin(
        conversions,
        and(
          eq(conversions.accountId, fiatNamedAccountEntries.accountId),
          eq(
            conversions.withdrawalId,
            fiatNamedAccountEntries.providerTransactionId,
          ),
        ),
      )
      .where(
        and(
          eq(fiatNamedAccountEntries.accountId, accountId),
          or(
            eq(fiatNamedAccountEntries.direction, 'credit'),
            isNull(fiatNamedAccountEntries.onrampOrderId),
            isNotNull(conversions.id),
          ),
        ),
      )
      .orderBy(
        desc(fiatNamedAccountEntries.occurredAt),
        desc(fiatNamedAccountEntries.id),
      )
      .limit(RECENT_ENTRIES);
  }

  private async row(userId: string): Promise<AccountRow | null> {
    const [row] = await this.db.client
      .select()
      .from(fiatNamedAccounts)
      .where(
        and(
          eq(fiatNamedAccounts.userId, userId),
          eq(fiatNamedAccounts.provider, PROVIDER),
        ),
      );
    return row ?? null;
  }

  private verifiedExternalUserId(userId: string): Promise<string | null> {
    return this.verification.verifiedExternalUserId(userId);
  }
}

function noAccount(): FiatError {
  return new FiatError(
    'NAMED_ACCOUNT_NOT_FOUND',
    "You don't have a naira account yet.",
    404,
  );
}

function sameConversion(
  wanted: PajConversion,
  set: PajVirtualAccount['conversion'],
): boolean {
  if (!wanted.enabled) return !set?.enabled;
  return (
    set?.enabled === true &&
    set.chain === wanted.chain &&
    set.mint === wanted.mint &&
    set.recipient === wanted.recipient
  );
}

const ENTRY_STATUS = {
  PENDING: 'pending',
  SUCCESSFUL: 'successful',
  FAILED: 'failed',
  REVERSED: 'reversed',
} as const;

const AUTO_CONVERT_STATUS = {
  PENDING: 'pending',
  PROCESSING: 'processing',
  COMPLETED: 'completed',
  FAILED: 'failed',
} as const;

function toMinor(naira: number): bigint {
  return BigInt(decimalToMinor(numberToDecimal(naira), NAIRA_DECIMALS));
}

function stale(row: AccountRow): boolean {
  return (
    !row.observedAt || Date.now() - row.observedAt.getTime() > BALANCE_FRESH_MS
  );
}

function accountView(
  row: AccountRow,
  convertible: bigint | null,
  moving: bigint | null,
): NonNullable<NamedAccountView['account']> {
  return {
    status: row.status,
    accountNumber: row.accountNumber,
    accountName: row.accountName,
    bankName: row.bankName,
    balanceMinor: row.balanceMinor?.toString() ?? null,
    availableMinor: row.availableMinor?.toString() ?? null,
    withdrawalFeeMinor: row.withdrawalFeeMinor?.toString() ?? null,
    convertibleMinor: convertible?.toString() ?? null,
    movingMinor: moving?.toString() ?? null,
    observedAt: row.observedAt?.toISOString() ?? null,
    autoConvert: row.autoConvert,
  };
}

function entryView(entry: ShownEntry): NamedAccountEntryView {
  const conversion = entry.conversionId !== null;
  // The bank finishing its part is not the end of it: the dollars are.
  const arriving =
    conversion && entry.status === 'successful' && entry.usdcMinor === null;
  return {
    id: entry.id,
    direction: entry.direction,
    status: arriving ? 'pending' : entry.status,
    conversion,
    amountMinor: entry.amountMinor.toString(),
    feeMinor: entry.feeMinor.toString(),
    counterpartyName: entry.counterpartyName,
    counterpartyBank: entry.counterpartyBank,
    logoKey: entry.counterpartyBank
      ? bankLogoKeyForName(entry.counterpartyBank)
      : null,
    usdcMinor: entry.usdcMinor?.toString() ?? null,
    signature: entry.settlementSignature,
    occurredAt: entry.occurredAt.toISOString(),
  };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
