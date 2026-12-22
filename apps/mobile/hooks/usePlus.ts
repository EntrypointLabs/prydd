import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { router, useIsFocused } from "expo-router";
import * as Haptics from "expo-haptics";

import { useAuth } from "@/contexts/AuthContext";
import { analytics } from "@/utils/analytics";
import { apiClient } from "@/utils/apiClient";
import { PLUS_QUERY_KEY } from "@/utils/plus";
import { markPlusUnlockSeen, usePlusUnlockSeen } from "@/utils/plusSeen";

/**
 * The Consumer's Prydd Plus standing. The server works it out from what they
 * have spent, so it changes only when a spend confirms; a minute is fresh.
 */
export function usePlus() {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: PLUS_QUERY_KEY,
    queryFn: () => apiClient.getPlus(),
    enabled: isAuthenticated === true,
    staleTime: 60_000,
  });
}

/**
 * Opens the Plus welcome the first time the screen that calls this finds the
 * Consumer a member, once per person per install. `clear` is false while
 * something of the screen's own is open over it.
 */
export function usePlusWelcome(clear: boolean) {
  const { user, sessionTier } = useAuth();
  const userId: string | null = user?.id ?? null;
  const { data } = usePlus();
  const seen = usePlusUnlockSeen(userId);
  const focused = useIsFocused();
  const due =
    clear &&
    focused &&
    sessionTier === "full" &&
    data?.member === true &&
    seen === false;

  // The membership arrives from the server whenever a spend confirms, so the
  // moment follows the data rather than any one tap.
  useEffect(() => {
    if (!due || !userId) return;
    void markPlusUnlockSeen(userId);
    analytics.track("plus_unlocked_shown", {});
    router.push("/plus/welcome" as never);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  }, [due, userId]);
}
