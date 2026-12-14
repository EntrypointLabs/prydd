import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { useAuth } from "@/contexts/AuthContext";
import { useUserId } from "@/hooks/useUserId";
import { apiClient, type Beneficiary } from "@/utils/apiClient";

export const accountKey = (account: {
  bankCode: string | null;
  accountNumber: string;
}) => `${account.bankCode ?? ""}:${account.accountNumber}`;

export function useBeneficiaries() {
  const { isAuthenticated } = useAuth();
  const userId = useUserId();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["fiat", "beneficiaries", userId],
    queryFn: () => apiClient.beneficiaries(),
    enabled: Boolean(isAuthenticated),
  });

  // Not a mutation tied to the screen: the sheet that asks for it closes as
  // the send starts.
  const setSaved = useCallback(
    async (account: Beneficiary, saved: boolean) => {
      if (saved) await apiClient.saveBeneficiary(account);
      else await apiClient.removeBeneficiary(account);
      await queryClient.invalidateQueries({
        queryKey: ["fiat", "beneficiaries", userId],
      });
    },
    [queryClient, userId]
  );

  return { beneficiaries: query.data, setSaved };
}
