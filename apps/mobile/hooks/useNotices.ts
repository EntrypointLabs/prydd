import AsyncStorage from "@react-native-async-storage/async-storage";
import { useQuery } from "@tanstack/react-query";

import { apiClient } from "@/utils/apiClient";
import { loadNotices, type HomeNotice } from "@/utils/notices";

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
  });
  return data ?? NONE;
}
