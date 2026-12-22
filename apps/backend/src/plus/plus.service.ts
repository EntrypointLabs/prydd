import { Injectable } from '@nestjs/common';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { DbService } from '../db/db.service';
import { earnOperations, smartAccounts, swaps, transfers } from '../db/schema';
import { plusStatus, type PlusSpend, type PlusStatus } from './plus';

@Injectable()
export class PlusService {
  constructor(private readonly db: DbService) {}

  async status(userId: string): Promise<PlusStatus> {
    return plusStatus(await this.spends(userId));
  }

  async isMember(userId: string): Promise<boolean> {
    return (await this.status(userId)).member;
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
   */
  private async spends(userId: string): Promise<PlusSpend[]> {
    const rows = await this.db.client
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
        ),
      )
      .groupBy(transfers.signature);
    return rows;
  }
}
