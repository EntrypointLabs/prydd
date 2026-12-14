import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { toByteArray, fromByteArray } from "base64-js";
import type { PublicKey } from "@solana/web3.js";
import { Buffer } from "buffer";

import { ACCOUNT_QUERY_KEY, useAccount } from "@/hooks/useAccount";
import { PENDING_CHANGE_KEY } from "@/hooks/usePendingAccountChange";
import { useInitiatedChanges } from "@/hooks/useInitiatedChange";
import { signWithApprovalSigner } from "@/modules/hardware-key/src/turnkeySign";
import { getSolanaConnection } from "@/utils/chainReads";
import {
  assertSettings,
  assertStopsWaiting,
  checkoutSwapConfig,
  onlyRewrite,
  pairedProposals,
  rewrittenPolicy,
  stoppedProposals,
} from "@/utils/verifyTransaction";
import {
  fetchCheckoutSwapPolicy,
  fetchStagedSettingsChange,
  ROLE_PERMISSIONS,
} from "@prydd/smart-account";
import { SIGN_PROMPT } from "@/modules/hardware-key/src";
import { apiClient, type AccountResponse } from "@/utils/apiClient";
import { trackFlow } from "@/utils/analytics";

/**
 * Stop what was waiting, propose, approve, then execute a day later. Slack for
 * a re-signed step.
 */
const MAX_STEPS = 6;

export interface ReplacePasskeyOutcome {
  /** Set when the swap is serving out the time lock. ISO-8601. */
  waitingUntil: string | null;
  finished: boolean;
}

/**
 * Walks the swap that replaces the Account's passkey.
 *
 * Every step this device signs is the Device Key's: the passkey being
 * replaced is gone, so the pair meeting the threshold is this phone and the
 * recovery signer, whose approval the backend produces against the emailed
 * code and which never reaches this loop.
 */
export async function runPrimaryRotation(
  account: AccountResponse,
  grantId?: string
): Promise<ReplacePasskeyOutcome> {
  let steps = 0;

  for (;;) {
    const plan = await apiClient.nextPrimaryRotationStep(grantId);
    if (plan.done) return { waitingUntil: null, finished: true };

    if (plan.step === "waiting") {
      return { waitingUntil: plan.executableAt ?? null, finished: false };
    }

    if (!plan.unsignedTxBase64) {
      throw new Error(`Replacement step ${plan.step} carried no transaction`);
    }
    if (++steps > MAX_STEPS) {
      throw new Error(
        `Replacement did not finish in ${MAX_STEPS} steps; stuck on ${plan.step}`
      );
    }

    const signers = {
      primary: plan.newPrimarySigner ?? account.signers.primary,
      approval: account.signers.approval,
    };
    if (plan.step === "stop-waiting") {
      assertStopsWaiting(
        plan.unsignedTxBase64,
        { vault: account.address, approval: account.signers.approval },
        await readStopped(plan.unsignedTxBase64, account.address)
      );
    } else if (plan.step === "propose-checkout") {
      assertSettings(plan.unsignedTxBase64, {
        vault: account.address,
        signers,
        transactionIndex: plan.checkoutChangeIndex,
        checkoutSwapMove: checkoutSwapConfig() ?? undefined,
        heldCheckoutRule: await readCheckoutRule(
          rewrittenPolicy(plan.unsignedTxBase64, account.address)
        ),
      });
    } else {
      // Only the execute may land the move, and only beside the swap.
      const paired =
        plan.step === "execute" && plan.checkoutChangeIndex
          ? plan.checkoutChangeIndex
          : null;
      const move =
        paired === null
          ? null
          : await readMove(plan.unsignedTxBase64, account.address);
      assertSettings(plan.unsignedTxBase64, {
        vault: account.address,
        signers,
        addSigners: plan.newPrimarySigner ? [plan.newPrimarySigner] : [],
        addSignerPermissions: ROLE_PERMISSIONS.primary,
        removeSigners: [account.signers.primary],
        policyUpdates: 2,
        transactionIndex: plan.changeIndex,
        ...(paired && {
          checkoutSwapMove: checkoutSwapConfig() ?? undefined,
          heldCheckoutRule: await readCheckoutRule(
            move && onlyRewrite(move.actions)
          ),
          pairedMove: {
            transactionIndex: paired,
            staged: move,
          },
        }),
      });
    }

    const signedHex = await signWithApprovalSigner({
      organizationId: account.approvalSubOrgId,
      signWith: account.signers.approval,
      unsignedTransaction: Buffer.from(
        toByteArray(plan.unsignedTxBase64)
      ).toString("hex"),
      prompt: SIGN_PROMPT.replacePasskey,
    });

    await apiClient.submitPrimaryRotationStep({
      signedTxBase64: fromByteArray(Buffer.from(signedHex, "hex")),
    });
  }
}

/**
 * The move an execute lands beside the swap, read from this phone's own RPC:
 * the backend is the party being checked and cannot also describe it.
 */
async function readMove(unsignedTxBase64: string, vault: string) {
  const paired = pairedProposals(unsignedTxBase64, vault);
  if (!paired) return null;
  return fetchStagedSettingsChange(
    getSolanaConnection(),
    paired.settings,
    paired.proposals[0]
  );
}

/** The rule a move replaces, as the chain holds it now. */
async function readCheckoutRule(policy: PublicKey | null) {
  return policy && fetchCheckoutSwapPolicy(getSolanaConnection(), policy);
}

/** What each change a vote stops would have done, read the same way. */
async function readStopped(unsignedTxBase64: string, vault: string) {
  const stopped = stoppedProposals(unsignedTxBase64, vault);
  if (!stopped) return [];
  return Promise.all(
    stopped.proposals.map((proposal) =>
      fetchStagedSettingsChange(
        getSolanaConnection(),
        stopped.settings,
        proposal
      )
    )
  );
}

function invalidateAfterReplacement(queryClient: QueryClient) {
  queryClient.invalidateQueries({ queryKey: ACCOUNT_QUERY_KEY });
  queryClient.invalidateQueries({ queryKey: PENDING_CHANGE_KEY });
}

export function useReplacePasskey() {
  const queryClient = useQueryClient();
  const { data: account } = useAccount();
  const { recordStarted } = useInitiatedChanges();

  return useMutation({
    mutationFn: async (input: {
      grantId: string;
      privyIdToken: string;
    }): Promise<ReplacePasskeyOutcome> => {
      if (!account) throw new Error("Account not loaded");

      const staged = await apiClient.startPrimaryRotation(input);
      if (staged.done) return { waitingUntil: null, finished: true };
      // Written down before a step is signed, so the pending-change alarm
      // stays quiet on the phone that asked for this.
      recordStarted(
        ...[staged.checkoutChangeIndex, staged.changeIndex].filter(
          (index): index is string => !!index
        )
      );

      return runPrimaryRotation(account, input.grantId);
    },
    onSettled: () => invalidateAfterReplacement(queryClient),
  });
}

/**
 * Lands a staged replacement once its delay has run out.
 *
 * The execute step is signed by the Device Key on this phone, so nothing on
 * the server can finish it; it can only happen when Prydd is next opened.
 */
export function useFinishPrimaryRotation() {
  const queryClient = useQueryClient();
  const { data: account } = useAccount();

  useQuery({
    queryKey: ["primary-rotation", "finish", account?.pendingPrimarySigner],
    enabled: !!account?.pendingPrimarySigner,
    staleTime: Infinity,
    retry: false,
    queryFn: async () => {
      const flow = trackFlow("passkey_replace", { step: "finish" });
      let outcome: ReplacePasskeyOutcome;
      try {
        outcome = await runPrimaryRotation(account!);
      } catch (err) {
        flow.failed(err);
        throw err;
      }
      if (outcome.finished) {
        flow.succeeded();
        invalidateAfterReplacement(queryClient);
      }
      return outcome;
    },
  });
}
