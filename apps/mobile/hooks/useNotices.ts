import { useSyncExternalStore } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useQuery } from "@tanstack/react-query";

import { apiClient } from "@/utils/apiClient";
import {
  lastEndBy,
  loadNotices,
  runningNotices,
  type HomeNotice,
} from "@/utils/notices";

const NONE: HomeNotice[] = [];
const neverChanges = () => () => undefined;

/**
 * The notices the server is running. Read at launch and again when the app
 * returns to the foreground after a minute away, as the feature switches are.
 */
export function useNotices(): HomeNotice[] {
  const { data = NONE } = useQuery({
    queryKey: ["notices"],
    queryFn: () => loadNotices(() => apiClient.getNotices(), AsyncStorage),
    staleTime: 60_000,
  });
  // Checked on every read, not only on fetch: the last answer may be hours
  // old by the time Home draws again. The clock is read as a store so that
  // every render reads it. A `select` that read it would run once and have
  // its answer kept, because React Compiler makes it one function for good.
  const lastEnd = useSyncExternalStore(neverChanges, () =>
    lastEndBy(data, Date.now())
  );
  return runningNotices(data, lastEnd);
}
