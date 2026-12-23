import AsyncStorage from "@react-native-async-storage/async-storage";
import { useQuery } from "@tanstack/react-query";

import { apiClient } from "@/utils/apiClient";
import { loadNotices, runningNotices, type HomeNotice } from "@/utils/notices";

const NONE: HomeNotice[] = [];

/**
 * The notices the server is running. Read at launch and again when the app
 * returns to the foreground after a minute away, as the feature switches are.
 */
export function useNotices(): HomeNotice[] {
  const { data } = useQuery({
    queryKey: ["notices"],
    queryFn: () => loadNotices(() => apiClient.getNotices(), AsyncStorage),
    staleTime: 60_000,
    // Checked on every read, not only on fetch: the last answer may be hours
    // old by the time Home draws again.
    select: (notices) => runningNotices(notices, Date.now()),
  });
  return data ?? NONE;
}
