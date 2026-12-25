import { useMemo, useState } from "react";

import type { BalancePoint } from "@/components/ui/organisms/BalanceChart";
import { useAccount } from "@/hooks/useAccount";
import { useBalances } from "@/hooks/useBalances";
import { useGroups } from "@/hooks/useGroups";
import { useTransfersInfinite } from "@/hooks/useTransfers";
import { selectBalanceDelta } from "@/utils/balanceDelta";
import { selectBalanceHistory } from "@/utils/balanceHistory";
import type { BalanceDelta } from "@/utils/balanceDelta";
import { getUsdcMint } from "@/utils/cluster";
import { groupMoves, groupMovesFrom } from "@/utils/groups";

export interface BalanceHistory {
  points: BalancePoint[];
  /** Where `points` starts being complete, in ms. */
  from: number;
}

/**
 * Portfolio value over time for the chart. The walk itself is
 * `selectBalanceHistory`; this supplies it with what the Consumer holds now.
 *
 * @param currentTotal today's portfolio value, passed in rather than
 *   recomputed so the chart's right-hand end is the same number as the
 *   headline above it, Earn included.
 */
export function useBalanceHistory(currentTotal: number | null): BalanceHistory {
  const { decimalsByMint, pricesByMint } = useBalances();
  // Stable per mount: Date.now() inside the memo is an impure render.
  const [now] = useState(() => Date.now());
  const { data, hasNextPage } = useTransfersInfinite();
  const { data: groups } = useGroups();
  const { data: account } = useAccount();

  return useMemo(() => {
    const rows = data?.pages.flatMap((page) => page.transfers) ?? [];
    const personalFrom = !data
      ? Infinity
      : hasNextPage
        ? Math.min(...rows.map((r) => Date.parse(r.confirmedAt ?? r.createdAt)))
        : -Infinity;
    const from = Math.max(personalFrom, groupMovesFrom(groups));
    const points = selectBalanceHistory(rows, {
      currentTotal,
      pricesByMint,
      decimalsByMint,
      now,
      internal: {
        accounts: new Set(groups?.groups.map((g) => g.vaultAddress)),
        mint: getUsdcMint(),
      },
      moves: groupMoves(groups, { self: account?.address }),
      from,
    });
    return { points, from };
  }, [
    data,
    hasNextPage,
    groups,
    account?.address,
    currentTotal,
    decimalsByMint,
    pricesByMint,
    now,
  ]);
}

export function useBalanceDelta(history: BalanceHistory): BalanceDelta | null {
  const [now] = useState(() => Date.now());
  return useMemo(
    () => selectBalanceDelta(history.points, now, history.from),
    [history, now]
  );
}
