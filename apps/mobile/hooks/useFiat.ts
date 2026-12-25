import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { useUserId } from "@/hooks/useUserId";
import { apiClient } from "@/utils/apiClient";

/** The server picks each Account's bank-send partner; it rarely changes. */
export function useBankSendRoute() {
  const { isAuthenticated } = useAuth();
  const userId = useUserId();
  return useQuery({
    queryKey: ["fiat", "bank-send-route", userId],
    queryFn: () => apiClient.fiatBankSendRoute(),
    enabled: Boolean(isAuthenticated),
    staleTime: 5 * 60_000,
  });
}
