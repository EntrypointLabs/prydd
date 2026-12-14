import { useEmbeddedSolanaWallet } from "@privy-io/expo";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";

import { useAuth } from "@/contexts/AuthContext";
import { useAccount } from "@/hooks/useAccount";
import { useInitiatedChanges } from "@/hooks/useInitiatedChange";
import { PENDING_CHANGE_KEY } from "@/hooks/usePendingAccountChange";
import { SIGN_PROMPT } from "@/modules/hardware-key/src";
import { apiClient, type AccountResponse } from "@/utils/apiClient";
import {
  runPolicyUpgrade,
  WAITING_POLL_MS,
  type PolicyUpgrade,
  type PolicyUpgradeOutcome,
  type SolanaProvider,
} from "@/utils/policyUpgrade";
import {
  checkOtherAssets,
  checkoutSwapConfig,
} from "@/utils/verifyTransaction";

export const OTHER_ASSETS_KEY = ["account", "other-assets"] as const;

const OTHER_ASSETS_UPGRADE: PolicyUpgrade = {
  name: "paying with other assets",
  prompt: SIGN_PROMPT.otherAssets,
  next: () => apiClient.nextOtherAssetsStep(),
  submit: (signed) => apiClient.submitOtherAssetsStep(signed),
  mismatch: (unsigned, expected, staged) => {
    const rule = checkoutSwapConfig();
    return rule
      ? checkOtherAssets(unsigned, { ...expected, rule }, staged)
      : "this version of Prydd cannot check it";
  },
};

/**
 * Whether this Account can pay with other assets, and how far turning it on
 * has got. `unavailable` while the server has the feature switched off, which
 * is what keeps every trace of it out of the app until then.
 */
export function useOtherAssets() {
  const { user } = useAuth();

  return useQuery({
    queryKey: OTHER_ASSETS_KEY,
    queryFn: () => apiClient.getOtherAssets(),
    // A build that was never told which rule to agree to would refuse to sign
    // it, so it must not offer it either.
    enabled: !!user && checkoutSwapConfig() !== null,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    retry: 1,
  });
}

function invalidate(queryClient: QueryClient) {
  queryClient.invalidateQueries({ queryKey: OTHER_ASSETS_KEY });
  queryClient.invalidateQueries({ queryKey: PENDING_CHANGE_KEY });
}

/** Turning it on: one approval, after which it waits out the delay. */
export function useTurnOnOtherAssets() {
  const queryClient = useQueryClient();
  const embeddedSolana = useEmbeddedSolanaWallet();
  const { recordStarted } = useInitiatedChanges();

  return useMutation({
    mutationFn: async (
      account: AccountResponse
    ): Promise<PolicyUpgradeOutcome> => {
      const wallet = embeddedSolana.wallets?.[0];
      if (!wallet) throw new Error("Signing key not ready");
      // The provider before the staging call: a change is announced the
      // moment it is staged, and one this phone cannot sign would leave a
      // notice for something that never started.
      const provider = (await wallet.getProvider()) as SolanaProvider;
      const first = await apiClient.startOtherAssets();
      return runPolicyUpgrade(OTHER_ASSETS_UPGRADE, account, provider, {
        first,
        onStaged: recordStarted,
      });
    },
    onSettled: () => invalidate(queryClient),
  });
}

/**
 * Lands the change once its delay has run out.
 *
 * The execute is signed by the key on this phone, so nothing on the server
 * can do it. Whether the delay is over is the server's call, read off the
 * chain: asking early gets `waiting` back and signs nothing.
 */
export function useFinishOtherAssets() {
  const queryClient = useQueryClient();
  const embeddedSolana = useEmbeddedSolanaWallet();
  const { data: account } = useAccount();
  const { data: status } = useOtherAssets();

  const wallet = embeddedSolana.wallets?.[0];
  const pending = status?.state === "pending";

  return useQuery({
    queryKey: ["other-assets", "finish", status?.executableAt ?? "none"],
    queryFn: async () => {
      const outcome = await runPolicyUpgrade(
        OTHER_ASSETS_UPGRADE,
        account as AccountResponse,
        (await wallet!.getProvider()) as SolanaProvider,
        { unattended: true }
      );
      if (outcome.finished) invalidate(queryClient);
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
