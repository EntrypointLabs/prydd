import { Injectable } from '@nestjs/common';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { DbService } from '../db/db.service';
import {
  earnOperations,
  fiatOrders,
  paymentAttempts,
  smartAccounts,
  squadsAccounts,
  swaps,
  transfers,
} from '../db/schema';
import {
  PLUS_THRESHOLD_USD,
  plusStatus,
  type PlusSpend,
  type PlusStatus,
} from './plus';

/** Where to read from: the pool, or a transaction already holding a connection. */
type Reader = Pick<DbService['client'], 'select'>;

@Injectable()
export class PlusService {
  /**
   * Plus never lapses, so once someone is seen to be a member they need not
   * be looked up again. Swap quotes ask on every refresh.
   */
  private readonly members = new Set<string>();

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
    if (this.members.has(userId)) return true;
    const spends = this.spendsQuery(db, userId).as('spends');
    const [row] = await db
      .select({
        cents:
          sql<number>`round(coalesce(sum(${spends.usd}), 0) * 100)`.mapWith(
            Number,
          ),
      })
      .from(spends);
    const member = (row?.cents ?? 0) >= PLUS_THRESHOLD_USD * 100;
    if (member) this.members.add(userId);
    return member;
  }

  /**
   * What the Consumer has paid out to someone else, one entry per transaction.
   *
   * Moving their own money is not spending it. A send into their own wallet
   * or vault, an Earn deposit and a swap all leave it theirs, so all are left
   * out.
   *
   * A sale paid on to a bank counts only the leg that reached the bank's
   * deposit address. The swap itself can be far larger than the payout, with
   * the rest kept in the vault.
   *
   * A swap's own label can fail to save after it has been broadcast, so a
   * transaction that also paid the Account something back is left out too,
   * unless it is a checkout paid with a held token, which swaps into USDC on
   * its way to the Merchant.
   *
   * A transaction can carry several outgoing legs (a fee beside a send, the
   * route and the Merchant in a checkout), so it counts once, at its largest
   * leg.
   */
  private async spends(db: Reader, userId: string): Promise<PlusSpend[]> {
    return this.spendsQuery(db, userId);
  }

  private spendsQuery(db: Reader, userId: string) {
    return db
      .select({
        usd: sql<number>`max(${transfers.usdValue})`.mapWith(Number).as('usd'),
        at: sql<Date>`min(coalesce(${transfers.confirmedAt}, ${transfers.createdAt}))`
          .mapWith(transfers.createdAt)
          .as('at'),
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
          sql`not exists (select 1 from ${smartAccounts} as "own" where "own"."user_id" = ${userId} and "own"."wallet_address" = ${transfers.toAddress})`,
          sql`not exists (select 1 from ${squadsAccounts} where ${squadsAccounts.userId} = ${userId} and ${squadsAccounts.vaultAddress} = ${transfers.toAddress})`,
          sql`not exists (select 1 from ${earnOperations} where ${earnOperations.signature} = ${transfers.signature})`,
          sql`(
            exists (
              select 1 from ${swaps}
              join ${fiatOrders} on ${fiatOrders.id} = ${swaps.payoutOrderId}
              where ${swaps.signature} = ${transfers.signature}
                and ${fiatOrders.userId} = ${userId}
                and ${fiatOrders.payload}->'instructions'->>'depositAddress' = ${transfers.toAddress}
            )
            or (
              not exists (select 1 from ${swaps} where ${swaps.signature} = ${transfers.signature})
              and (
                not exists (select 1 from ${transfers} as "received" where "received"."signature" = ${transfers.signature} and "received"."smart_account_id" = ${transfers.smartAccountId} and "received"."direction" = 'RECEIVE')
                or exists (select 1 from ${paymentAttempts} where ${paymentAttempts.txSignature} = ${transfers.signature})
              )
            )
          )`,
        ),
      )
      .groupBy(transfers.signature);
  }
}
