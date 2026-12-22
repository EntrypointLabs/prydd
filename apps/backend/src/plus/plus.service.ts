import { Injectable } from '@nestjs/common';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { DbService } from '../db/db.service';
import {
  earnOperations,
  paymentAttempts,
  smartAccounts,
  swaps,
  transfers,
} from '../db/schema';
import { plusStatus, type PlusSpend, type PlusStatus } from './plus';

/** Where to read from: the pool, or a transaction already holding a connection. */
type Reader = Pick<DbService['client'], 'select'>;

@Injectable()
export class PlusService {
  constructor(private readonly db: DbService) {}

  async status(
    userId: string,
    db: Reader = this.db.client,
  ): Promise<PlusStatus> {
    return plusStatus(await this.spends(db, userId));
  }

  async isMember(
    userId: string,
    db: Reader = this.db.client,
  ): Promise<boolean> {
    return (await this.status(userId, db)).member;
  }

  /**
   * What the Consumer has paid out to someone else, one entry per transaction.
   *
   * Moving their own money is not spending it: an Earn deposit stays theirs
   * and a swap only changes what they hold, so both are left out. A swap that
   * pays a bank is a spend, since the money leaves.
   *
   * A transaction can carry several outgoing legs (a sale paid on to a bank,
   * a fee beside a send), each valued at the whole movement or a sliver of
   * it, so a transaction counts once, at its largest leg.
   *
   * A swap's own label can fail to save after it has been broadcast, so a
   * transaction that also paid the Account something back is left out too,
   * unless it is known to pay someone: a sale paid on to a bank, or a checkout
   * paid with a held token, which swaps into USDC on its way to the Merchant.
   */
  private async spends(db: Reader, userId: string): Promise<PlusSpend[]> {
    const rows = await db
      .select({
        usd: sql<number>`max(${transfers.usdValue})`.mapWith(Number),
        at: sql<Date>`min(coalesce(${transfers.confirmedAt}, ${transfers.createdAt}))`.mapWith(
          transfers.createdAt,
        ),
      })
      .from(transfers)
      .innerJoin(smartAccounts, eq(smartAccounts.id, transfers.smartAccountId))
      .where(
        and(
          eq(smartAccounts.userId, userId),
          eq(transfers.direction, 'SEND'),
          eq(transfers.status, 'CONFIRMED'),
          isNotNull(transfers.signature),
          isNotNull(transfers.usdValue),
          sql`not exists (select 1 from ${earnOperations} where ${earnOperations.signature} = ${transfers.signature})`,
          sql`not exists (select 1 from ${swaps} where ${swaps.signature} = ${transfers.signature} and ${swaps.payoutOrderId} is null)`,
          sql`(not exists (select 1 from ${transfers} as "received" where "received"."signature" = ${transfers.signature} and "received"."smart_account_id" = ${transfers.smartAccountId} and "received"."direction" = 'RECEIVE') or exists (select 1 from ${swaps} where ${swaps.signature} = ${transfers.signature} and ${swaps.payoutOrderId} is not null) or exists (select 1 from ${paymentAttempts} where ${paymentAttempts.txSignature} = ${transfers.signature}))`,
        ),
      )
      .groupBy(transfers.signature);
    return rows;
  }
}
