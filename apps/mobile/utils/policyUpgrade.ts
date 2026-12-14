import { fetchStagedSettingsChange } from "@prydd/smart-account";
import type { StagedSettingsChange } from "@prydd/smart-account";
import { VersionedTransaction } from "@solana/web3.js";
import { fromByteArray, toByteArray } from "base64-js";
import { Buffer } from "buffer";

import type { SignPrompt } from "@/modules/hardware-key/src";
import { signWithApprovalSigner } from "@/modules/hardware-key/src/turnkeySign";
import type { AccountResponse, PolicyUpgradeStep } from "@/utils/apiClient";
import { getSolanaConnection } from "@/utils/chainReads";
import {
  proposalVotedOn,
  TransactionMismatchError,
  type ExpectedPolicyUpgrade,
} from "@/utils/verifyTransaction";

/** Staging, a re-signature if a blockhash lapses, and the execute. */
const MAX_STEPS = 4;

/** How often a waiting change is asked about while the app stays open. */
export const WAITING_POLL_MS = 60_000;

export type SolanaProvider = {
  request: (args: {
    method: "signTransaction";
    params: { transaction: VersionedTransaction };
  }) => Promise<{ signedTransaction: VersionedTransaction }>;
};

/** One thing an Account set up without it can be given, with one approval. */
export interface PolicyUpgrade {
  /** Said in the error when the server never stops asking. */
  name: string;
  prompt: SignPrompt;
  next: () => Promise<PolicyUpgradeStep>;
  submit: (signedTxBase64: string) => Promise<unknown>;
  /** Why this phone must not sign a step, or null when it may. */
  mismatch: (
    unsignedTxBase64: string,
    expected: ExpectedPolicyUpgrade,
    staged: StagedSettingsChange | null
  ) => string | null;
}

export interface PolicyUpgradeOutcome {
  finished: boolean;
  /** ISO-8601, once the change is approved and only waiting. */
  waitingUntil: string | null;
}

/**
 * Walks the change as far as this phone can take it right now.
 *
 * `unattended` is the walk that runs on its own once the delay is over. It
 * lands the execute, which the primary signs from its session, and stops
 * rather than raise a biometric prompt nobody asked for.
 */
export async function runPolicyUpgrade(
  upgrade: PolicyUpgrade,
  account: AccountResponse,
  provider: SolanaProvider,
  options: {
    first?: PolicyUpgradeStep;
    unattended?: boolean;
    onStaged?: (changeIndex: string) => void;
  } = {}
): Promise<PolicyUpgradeOutcome> {
  let plan = options.first;

  for (let steps = 0; ; steps++) {
    plan = plan ?? (await upgrade.next());
    if (plan.done) return { finished: true, waitingUntil: null };
    if (plan.changeIndex) options.onStaged?.(plan.changeIndex);
    if (plan.step === "waiting") {
      return { finished: false, waitingUntil: plan.executableAt ?? null };
    }
    if (plan.needsApprovalSignature && options.unattended) {
      return { finished: false, waitingUntil: null };
    }
    if (!plan.unsignedTxBase64 || steps >= MAX_STEPS) {
      throw new Error(`Turning ${upgrade.name} on stalled at ${plan.step}`);
    }

    // An approval or the execute does not say what it acts on, so the
    // change is read from this phone's own RPC: the backend is the party
    // being checked and cannot also be the one describing it.
    const voted = proposalVotedOn(plan.unsignedTxBase64, account.address);
    const staged = voted
      ? await fetchStagedSettingsChange(
          getSolanaConnection(),
          voted.settings,
          voted.proposal
        )
      : null;
    const mismatch = upgrade.mismatch(
      plan.unsignedTxBase64,
      {
        vault: account.address,
        primary: account.signers.primary,
        approval: account.signers.approval,
      },
      staged
    );
    if (mismatch) throw new TransactionMismatchError(mismatch);

    let tx = VersionedTransaction.deserialize(
      toByteArray(plan.unsignedTxBase64)
    );
    // The approval signer first: Turnkey takes a transaction unsigned and
    // returns it signed, and the primary then fills its own slot.
    if (plan.needsApprovalSignature) {
      const signedHex = await signWithApprovalSigner({
        organizationId: account.approvalSubOrgId,
        signWith: account.signers.approval,
        unsignedTransaction: Buffer.from(
          toByteArray(plan.unsignedTxBase64)
        ).toString("hex"),
        prompt: upgrade.prompt,
      });
      tx = VersionedTransaction.deserialize(Buffer.from(signedHex, "hex"));
    }
    const { signedTransaction } = await provider.request({
      method: "signTransaction",
      params: { transaction: tx },
    });
    await upgrade.submit(fromByteArray(signedTransaction.serialize()));
    plan = undefined;
  }
}
