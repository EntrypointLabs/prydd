import type { BalancePoint } from "@/components/ui/organisms/BalanceChart";
import type { TransferRow } from "@/utils/apiClient";

export interface HistoryInputs {
  /** Today's portfolio value: the anchor the walk starts from. */
  currentTotal: number | null;
  /** USD per whole token, by mint. A mint absent here cannot be valued. */
  pricesByMint: Record<string, number>;
  decimalsByMint: Record<string, number>;
  now: number;
  /**
   * The Consumer's groups, whose `mint` is already inside `currentTotal`. A
   * transfer of it to or from one moves money within the total, not in or out
   * of it. Any other asset sent to a group does leave the total.
   */
  internal?: { accounts: ReadonlySet<string>; mint: string };
  /**
   * Changes to `currentTotal` that no transfer row records, signed and dated
   * in ms: what moved the money in the Consumer's groups.
   */
  moves?: readonly { at: number; delta: number }[];
  /**
   * Where the history starts, in ms. Everything from here on must be in
   * `rows` and `moves`, so the walk never undoes one change while missing
   * another that came after it.
   */
  from?: number;
}

/** Decimals for a mint the balance read never returned. USDC's, the common case. */
const FALLBACK_DECIMALS = 6;

/**
 * Portfolio value over time, reconstructed by walking confirmed transfers
 * backwards from what the Consumer holds now.
 *
 * Derived rather than fetched: the backend stores transfers, not balance
 * snapshots. History reaches only as far back as the rows it is given.
 *
 * Every mint is valued at TODAY's price, so the line tracks money moving in
 * and out rather than the market moving underneath it: a holding that doubled
 * while untouched draws flat. Mark-to-market would need a price per mint per
 * point in time, which no read here has.
 */
export function selectBalanceHistory(
  rows: TransferRow[],
  {
    currentTotal,
    pricesByMint,
    decimalsByMint,
    now,
    internal,
    moves = [],
    from = -Infinity,
  }: HistoryInputs
): BalancePoint[] {
  if (currentTotal === null || (rows.length === 0 && moves.length === 0))
    return [];

  const confirmed = rows
    .filter((row) => row.status === "CONFIRMED")
    .filter(
      (row) =>
        row.mint !== internal?.mint ||
        !internal.accounts.has(
          row.direction === "SEND" ? row.toAddress : row.fromAddress
        )
    )
    .map((row) => {
      // The row's own frozen value first. It is stored precisely so history
      // survives the Consumer selling the asset: the holdings-derived price and
      // decimals know nothing about a mint they no longer hold, which dropped
      // those movements from the line or mis-scaled them.
      const value =
        rowUsdValue(row) ?? holdingsUsdValue(row, pricesByMint, decimalsByMint);
      // Nothing could value it. Leaving its step out of the line beats
      // inventing a cliff the Consumer never experienced.
      if (value === null) return null;
      return {
        at: Date.parse(row.confirmedAt ?? row.createdAt),
        // Signed by direction so the walk-back can undo it.
        delta: value * (row.direction === "SEND" ? -1 : 1),
      };
    })
    .filter((row): row is { at: number; delta: number } => row !== null)
    .concat(moves)
    .filter((row) => Number.isFinite(row.at) && row.at >= from)
    .sort((a, b) => b.at - a.at);

  if (confirmed.length === 0) return [];

  // Walk backwards from today's value, undoing each transfer to recover the
  // value immediately before it.
  const points: BalancePoint[] = [{ at: now, value: currentTotal }];
  let running = currentTotal;
  for (const row of confirmed) {
    points.push({ at: row.at, value: running });
    // Clamped because a balance cannot go negative. Undoing the loaded
    // transfers can drive it below zero when the set is incomplete: an outflow
    // with no confirmed transfer row to replay (a swap, an Earn deposit, a
    // card spend) leaves its inflow unmatched.
    running = Math.max(0, running - row.delta);
  }
  points.push({ at: confirmed[confirmed.length - 1]!.at - 1, value: running });

  return points.reverse();
}

/** What the backend froze for this row, if anything. */
function rowUsdValue(row: TransferRow): number | null {
  if (row.usdValue == null) return null;
  const parsed = Number(row.usdValue);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Fallback for rows indexed before the value was stored: price the amount from
 * what the Consumer currently holds. Only works while they still hold it.
 */
function holdingsUsdValue(
  row: TransferRow,
  pricesByMint: Record<string, number>,
  decimalsByMint: Record<string, number>
): number | null {
  const price = pricesByMint[row.mint];
  if (price == null) return null;
  const decimals =
    row.decimals ?? decimalsByMint[row.mint] ?? FALLBACK_DECIMALS;
  return (Number(row.amountRaw) / 10 ** decimals) * price;
}
