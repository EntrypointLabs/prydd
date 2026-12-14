import { useEmbeddedSolanaWallet } from "@privy-io/expo";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useAuth } from "@/contexts/AuthContext";
import { useAccount } from "@/hooks/useAccount";
import { PENDING_CHANGE_KEY } from "@/hooks/usePendingAccountChange";
import { SIGN_PROMPT } from "@/modules/hardware-key/src";
import { apiClient, type AccountResponse } from "@/utils/apiClient";
import {
  runPolicyUpgrade,
  WAITING_POLL_MS,
  type PolicyUpgrade,
  type SolanaProvider,
} from "@/utils/policyUpgrade";
import { checkSwapAccess } from "@/utils/verifyTransaction";

export const SWAP_ACCESS_KEY = ["account", "swap-access"] as const;

const SWAP_UPGRADE: PolicyUpgrade = {
  name: "Swap",
  prompt: SIGN_PROMPT.swapAccess,
  next: () => apiClient.nextSwapAccessStep(),
  submit: (signed) => apiClient.submitSwapAccessStep(signed),
  mismatch: checkSwapAccess,
};

/**
 * Whether a change that adds Swap to this Account's spending rules is still
 * waiting. Nothing depends on it to swap any more, and no new one is started:
 * this is only read so a change already under way is seen through.
 */
export function useSwapAccess() {
  const { user } = useAuth();

  return useQuery({
    queryKey: SWAP_ACCESS_KEY,
    queryFn: () => apiClient.getSwapAccess(),
    enabled: !!user,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    retry: 1,
  });
}

/**
 * Lands the change once its delay has run out.
 *
 * The execute is signed by the key on this phone, so nothing on the server
 * can do it. Whether the delay is over is the server's call, read off the
 * chain: asking early gets `waiting` back and signs nothing.
 */
export function useFinishSwapAccess() {
  const queryClient = useQueryClient();
  const embeddedSolana = useEmbeddedSolanaWallet();
  const { data: account } = useAccount();
  const { data: access } = useSwapAccess();

  const wallet = embeddedSolana.wallets?.[0];
  const pending = access?.state === "pending";

  return useQuery({
    queryKey: ["swap-access", "finish", access?.executableAt ?? "none"],
    queryFn: async () => {
      const outcome = await runPolicyUpgrade(
        SWAP_UPGRADE,
        account as AccountResponse,
        (await wallet!.getProvider()) as SolanaProvider,
        { unattended: true }
      );
      if (outcome.finished) {
        queryClient.invalidateQueries({ queryKey: SWAP_ACCESS_KEY });
        queryClient.invalidateQueries({ queryKey: PENDING_CHANGE_KEY });
      }
      return outcome;
    },
    enabled: !!account && !!wallet && pending,
    refetchInterval: pending ? WAITING_POLL_MS : false,
    staleTime: 30_000,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: true,
    refetchOnReconnect: false,
  });
}
