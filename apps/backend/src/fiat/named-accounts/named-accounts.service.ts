import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { and, eq, inArray, min, sql } from 'drizzle-orm';
import { DbService } from '../../db/db.service';
import { fiatNamedAccountEntries, fiatNamedAccounts } from '../../db/schema';
import {
  PajClient,
  PajRequestError,
  type PajVirtualAccount,
  type PajVirtualAccountTransaction,
} from '../../settlement/providers/paj/paj.client';
import { FiatError } from '../fiat.errors';
import { decimalToMinor } from '../fiat-money';
import { numberToDecimal } from '../rate-math';
import { FiatVerificationService } from '../verification/verification.service';
import type { NamedAccountView } from './named-accounts.types';

const PROVIDER = 'paj';
const NAIRA_DECIMALS = 2;
const PAGE_SIZE = 30;
/** A catch-up stops here even if PAJ keeps returning pages. */
const MAX_PAGES = 20;
/** A balance read this recently is shown without asking PAJ again. */
const BALANCE_FRESH_MS = 30_000;
const CATCH_UP_BATCH = 500;

type AccountRow = typeof fiatNamedAccounts.$inferSelect;

/**
 * A Consumer's own naira account at PAJ, in their verified name. PAJ holds
 * the naira; this records the account, PAJ's latest figures for it and each
 * payment in or out. Nothing here moves money, and every figure comes from
 * PAJ's API, never from a webhook body.
 */
@Injectable()
export class NamedAccountsService {
  private readonly logger = new Logger(NamedAccountsService.name);

  constructor(
    private readonly db: DbService,
    private readonly config: ConfigService,
    private readonly paj: PajClient,
    private readonly verification: FiatVerificationService,
  ) {}

  enabled(): boolean {
    return this.config.get<boolean>('FIAT_NAMED_ACCOUNTS_ENABLED') === true;
  }

  async view(userId: string): Promise<NamedAccountView> {
    if (!this.enabled()) {
      return { available: false, verified: false, account: null };
    }
    const verified = (await this.verifiedExternalUserId(userId)) !== null;
    let row = await this.row(userId);
    if (row?.status === 'opening' && verified) {
      row = await this.finishOpening(row);
    } else if (row && row.status !== 'closed' && stale(row)) {
      row = await this.refresh(row).catch((error: unknown) => {
        this.logger.warn(
          `named_account.refresh_failed account=${row!.id} error=${describe(error)}`,
        );
        return row!;
      });
    }
    return {
      available: true,
      verified,
      account: row ? accountView(row) : null,
    };
  }

  /** Opens the Consumer's account, or returns the one they have. */
  async open(userId: string): Promise<NamedAccountView> {
    if (!this.enabled()) {
      throw new FiatError(
        'NAMED_ACCOUNTS_UNAVAILABLE',
        'Naira accounts are not open yet.',
        503,
      );
    }
    const externalUserId = await this.verifiedExternalUserId(userId);
    if (!externalUserId) {
      throw new FiatError(
        'VERIFICATION_REQUIRED',
        'Verify your identity to open a naira account.',
        403,
      );
    }
    await this.db.client
      .insert(fiatNamedAccounts)
      .values({ userId, provider: PROVIDER, externalUserId, status: 'opening' })
      .onConflictDoNothing({
        target: [fiatNamedAccounts.userId, fiatNamedAccounts.provider],
      });
    let row = (await this.row(userId))!;
    if (row.status === 'opening') row = await this.finishOpening(row, true);
    return { available: true, verified: true, account: accountView(row) };
  }

  /**
   * Acts on a PAJ payment webhook that has already proved itself. The body
   * only names whose account to look at again; false means it named no
   * account of ours.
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
    await this.catchUp(row);
    return true;
  }

  /**
   * Webhooks are retried only five times, so this reads every open account
   * once an hour for anything they missed.
   */
  @Cron(CronExpression.EVERY_HOUR)
  async scheduledCatchUp(): Promise<void> {
    if (!this.enabled()) return;
    const rows = await this.db.client
      .select()
      .from(fiatNamedAccounts)
      .where(
        and(
          eq(fiatNamedAccounts.provider, PROVIDER),
          inArray(fiatNamedAccounts.status, ['opening', 'enabled', 'disabled']),
        ),
      )
      .limit(CATCH_UP_BATCH);
    for (const row of rows) {
      try {
        if (row.status === 'opening') await this.finishOpening(row);
        else await this.catchUp(row);
      } catch (error) {
        this.logger.warn(
          `named_account.catch_up_failed account=${row.id} error=${describe(error)}`,
        );
      }
    }
  }

  /** Records any payment not yet recorded, then PAJ's figures after them. */
  async catchUp(row: AccountRow): Promise<AccountRow> {
    await this.recordEntries(row);
    return this.refresh(row);
  }

  /**
   * PAJ lists newest first. Paging stops at a page that changed nothing,
   * unless a payment still pending here is older than that page.
   */
  async recordEntries(row: AccountRow): Promise<number> {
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
    let changed = 0;
    for (let page = 1; page <= MAX_PAGES; page++) {
      const list = await this.paj.listVirtualAccountTransactions(
        row.externalUserId,
        page,
        PAGE_SIZE,
      );
      let changedOnPage = 0;
      for (const tx of list.data) {
        if (await this.recordEntry(row.id, tx)) changedOnPage++;
      }
      changed += changedOnPage;
      if (list.data.length === 0 || page * PAGE_SIZE >= list.total) break;
      const oldestOnPage = Math.min(
        ...list.data.map((tx) => Date.parse(tx.time)),
      );
      if (
        changedOnPage === 0 &&
        (!oldestPending || oldestPending.getTime() >= oldestOnPage)
      ) {
        break;
      }
    }
    return changed;
  }

  private async recordEntry(
    accountId: string,
    tx: PajVirtualAccountTransaction,
  ): Promise<boolean> {
    const status = ENTRY_STATUS[tx.status];
    const written = await this.db.client
      .insert(fiatNamedAccountEntries)
      .values({
        accountId,
        providerTransactionId: tx.id,
        direction: tx.type === 'CREDIT' ? 'credit' : 'debit',
        status,
        amountMinor: toMinor(tx.amount),
        feeMinor: toMinor(tx.fee),
        counterpartyName: tx.counterparty?.accountName ?? null,
        counterpartyBank: tx.counterparty?.bankName ?? null,
        occurredAt: new Date(tx.time),
      })
      .onConflictDoUpdate({
        target: [
          fiatNamedAccountEntries.accountId,
          fiatNamedAccountEntries.providerTransactionId,
        ],
        set: { status, updatedAt: new Date() },
        setWhere: sql`${fiatNamedAccountEntries.status} <> ${status}`,
      })
      .returning({ id: fiatNamedAccountEntries.id });
    return written.length > 0;
  }

  /**
   * PAJ's open call is idempotent, so a row left opening by a timeout or a
   * crash is finished by calling it again. A 409 means another call is still
   * opening it; the row stays opening for the next try.
   */
  private async finishOpening(
    row: AccountRow,
    rethrow = false,
  ): Promise<AccountRow> {
    try {
      return await this.save(
        row.id,
        await this.paj.openVirtualAccount(row.externalUserId),
      );
    } catch (error) {
      if (error instanceof PajRequestError && error.status === 409) return row;
      this.logger.warn(
        `named_account.open_failed account=${row.id} error=${describe(error)}`,
      );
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
    if (account) return this.save(row.id, account);
    const [closed] = await this.db.client
      .update(fiatNamedAccounts)
      .set({ status: 'closed', updatedAt: new Date() })
      .where(eq(fiatNamedAccounts.id, row.id))
      .returning();
    this.logger.warn(`named_account.closed account=${row.id}`);
    return closed;
  }

  private async save(
    id: string,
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
      .where(eq(fiatNamedAccounts.id, id))
      .returning();
    return row;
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

const ENTRY_STATUS = {
  PENDING: 'pending',
  SUCCESSFUL: 'successful',
  FAILED: 'failed',
  REVERSED: 'reversed',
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
): NonNullable<NamedAccountView['account']> {
  return {
    status: row.status,
    accountNumber: row.accountNumber,
    accountName: row.accountName,
    bankName: row.bankName,
    balanceMinor: row.balanceMinor?.toString() ?? null,
    availableMinor: row.availableMinor?.toString() ?? null,
    withdrawalFeeMinor: row.withdrawalFeeMinor?.toString() ?? null,
    observedAt: row.observedAt?.toISOString() ?? null,
  };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
