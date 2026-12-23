import { useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";

import { useAuth } from "@/contexts/AuthContext";
import { useBalances } from "@/hooks/useBalances";
import { useUserId } from "@/hooks/useUserId";
import { useWalletAddress } from "@/hooks/useWalletAddress";
import { mapTransferRowsToActivityEntries } from "@/utils/activity";
import { apiClient, type TransferRow } from "@/utils/apiClient";
import { SEED_DEMO, seedWrapped } from "@/utils/devSeed";
import {
  buildWrapped,
  wrappedYearOnOffer,
  type WrappedStats,
} from "@/utils/wrapped";

const PAGE_SIZE = 100;
/** A ceiling on one read of the year, far above any Account seen so far. */
const MAX_PAGES = 60;

const neverChanges = () => () => undefined;
const yearOnOffer = () => wrappedYearOnOffer(new Date());

/**
 * The year whose Wrapped is on offer today. The clock is read as a store so
 * that every render reads it again: a date built in a component's body is
 * kept from its first render, and Home stays mounted across midnight.
 */
export function useWrappedYearOnOffer(enabled: boolean): number | null {
  const year = useSyncExternalStore(neverChanges, yearOnOffer);
  return enabled ? year : null;
}

/**
 * The Consumer's year, read once from their own Activity. The feed is newest
 * first, so it is walked back until a page reaches the year before.
 */
export function useWrapped(year: number | null) {
  const { isAuthenticated, sessionTier } = useAuth();
  const userId = useUserId();
  const address = useWalletAddress();
  const { decimalsByMint, iconsByMint } = useBalances();

  return useQuery<WrappedStats>({
    queryKey: ["wrapped", userId, year],
    enabled:
      year !== null &&
      isAuthenticated === true &&
      sessionTier === "full" &&
      !!address,
    // The year behind them changes slowly; the story should not shift mid-read.
    staleTime: 6 * 60 * 60 * 1000,
    queryFn: async () => {
      if (year === null || !address) throw new Error("No year to read");
      if (SEED_DEMO) return seedWrapped(year);
      const yearStart = new Date(year, 0, 1).getTime();
      const rows: TransferRow[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const res = await apiClient.listTransfers({ cursor, limit: PAGE_SIZE });
        rows.push(...res.transfers);
        const oldest = res.transfers[res.transfers.length - 1];
        if (
          !res.nextCursor ||
          !oldest ||
          new Date(oldest.createdAt).getTime() < yearStart
        ) {
          break;
        }
        cursor = res.nextCursor;
      }
      return buildWrapped(
        mapTransferRowsToActivityEntries(rows, {
          selfAddress: address,
          decimalsByMint,
          iconsByMint,
        }),
        year
      );
    },
  });
}
