import { and, eq, isNotNull, ne } from 'drizzle-orm';
import type { DbService } from '../db/db.service';
import { transfers } from '../db/schema';

/**
 * Every address this Account has sent to from Prydd.
 *
 * Only sends made here count. What the chain reports includes movements nobody
 * chose, such as the legs of a swap, and an address must not become familiar
 * that way.
 */
export async function paidAddresses(
  db: Pick<DbService['client'], 'selectDistinct'>,
  smartAccountId: string,
): Promise<string[]> {
  const rows = await db
    .selectDistinct({ toAddress: transfers.toAddress })
    .from(transfers)
    .where(
      and(
        eq(transfers.smartAccountId, smartAccountId),
        eq(transfers.direction, 'SEND'),
        eq(transfers.kind, 'transfer'),
        ne(transfers.status, 'FAILED'),
        isNotNull(transfers.intentId),
      ),
    );
  return rows.map((row) => row.toAddress);
}
