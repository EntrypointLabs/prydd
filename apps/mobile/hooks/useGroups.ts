import { useCallback, useState } from "react";
import { useEmbeddedSolanaWallet } from "@privy-io/expo";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Buffer } from "buffer";
import { PublicKey } from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  checkGroupMessage,
  deriveGroupPaymentAddress,
  deriveGroupPolicies,
  readGroupPaymentMessage,
  readTransaction,
  serializePacket,
  type GroupCheck,
  type GroupCheckBase,
} from "@prydd/smart-account";

import { useAuth } from "@/contexts/AuthContext";
import { useAccount } from "@/hooks/useAccount";
import { useUserId } from "@/hooks/useUserId";
import { SIGN_PROMPT } from "@/modules/hardware-key/src";
import { signPresenceProof } from "@/modules/hardware-key/src/presence";
import { apiClient, apiErrorCode, apiErrorMessage } from "@/utils/apiClient";
import { getSolanaConnection } from "@/utils/chainReads";
import { getUsdcMint } from "@/utils/cluster";
import {
  SEED_DEMO,
  seedCreateGroup,
  seedGroup,
  seedGroupDecision,
  seedGroupPayment,
  seedGroups,
} from "@/utils/devSeed";
import type { GroupDetail, GroupInput } from "@/utils/groups";
import { sendRefusal } from "@/utils/sendRefusal";
import { isUserCanceledSign } from "@/utils/signing";
import { withRetry } from "@/utils/withRetry";

const GROUPS = ["groups"] as const;
const STILL_CONFIRMING =
  "This was sent and is still being confirmed. Check the group in a minute before trying again.";

export function useGroups() {
  const { isAuthenticated } = useAuth();
  const userId = useUserId();
  return useQuery({
    queryKey: [...GROUPS, userId],
    queryFn: () => (SEED_DEMO ? seedGroups() : apiClient.getGroups()),
    enabled: !!isAuthenticated,
    staleTime: 15_000,
    // Other members spend and ask for approvals at any moment, and Home's
    // total includes what each group holds.
    refetchInterval: (query) =>
      query.state.data?.groups.some((g) => g.waitingCount > 0)
        ? 15_000
        : 30_000,
  });
}

export function useGroup(id: string | undefined) {
  const { isAuthenticated } = useAuth();
  const userId = useUserId();
  return useQuery({
    queryKey: [...GROUPS, userId, id],
    queryFn: () => (SEED_DEMO ? seedGroup(id!) : apiClient.getGroup(id!)),
    enabled: !!isAuthenticated && !!id,
    staleTime: 10_000,
    // Someone else can ask for an approval, or settle one, at any moment.
    refetchInterval: (query) =>
      query.state.data?.waiting.length ? 15_000 : 30_000,
  });
}

export function useCreateGroup() {
  const queries = useQueryClient();
  return useMutation({
    mutationFn: (input: GroupInput) =>
      SEED_DEMO ? seedCreateGroup(input) : apiClient.createGroup(input),
    onSuccess: () => queries.invalidateQueries({ queryKey: GROUPS }),
  });
}

export type GroupOutcome =
  | { status: "sent"; route?: "alone" | "shared"; paymentId?: string }
  | { status: "cancelled" }
  | { status: "failed"; message: string };

type Terms = {
  amount: bigint;
  destination: PublicKey;
};

/**
 * Every group transaction goes through here: rebuilt and checked on the
 * phone, a face or fingerprint when money moves, the passkey's signature,
 * then the backend adds the fee payer's and sends it.
 */
export function useGroupSigner() {
  const queries = useQueryClient();
  const embedded = useEmbeddedSolanaWallet();
  const { data: account } = useAccount();
  const [busy, setBusy] = useState(false);

  const run = useCallback(
    async (
      group: GroupDetail,
      transactionBase64: string,
      check: (base: GroupCheckBase) => GroupCheck,
      presence: boolean
    ): Promise<GroupOutcome> => {
      if (SEED_DEMO) return { status: "sent" };
      const wallet = embedded.wallets?.find(
        (w) => w.address === account?.signers.primary
      );
      if (!account || !wallet)
        return { status: "failed", message: "Your Account is not ready yet" };
      let tx;
      try {
        tx = readTransaction(Buffer.from(transactionBase64, "base64"));
      } catch {
        return {
          status: "failed",
          message: "This request did not match what you approved",
        };
      }
      const base: GroupCheckBase = {
        feePayer: tx.message.staticAccountKeys[0]!,
        signer: new PublicKey(account.signers.primary),
        settings: new PublicKey(group.settingsAddress),
        personalVault: new PublicKey(account.address),
        memberCount: group.memberCount,
      };
      const reason = checkGroupMessage(transactionBase64, check(base));
      if (reason)
        return {
          status: "failed",
          message: "This request did not match what you approved",
        };
      try {
        const presenceProof = presence
          ? await signPresenceProof(transactionBase64, SIGN_PROMPT.payment)
          : undefined;
        const provider = await wallet.getProvider();
        const { signedTransaction } = await provider.request({
          method: "signTransaction",
          params: { transaction: tx },
        });
        const body = {
          signedTransactionBase64: Buffer.from(
            serializePacket(signedTransaction)
          ).toString("base64"),
          ...(presenceProof ? { presenceProof } : {}),
        };
        // Sending the same signed transaction again is safe: once it has
        // landed the backend only saves it, so nothing is paid twice.
        const result = await withRetry(() =>
          apiClient.submitGroup(group.id, body)
        );
        return { status: "sent", paymentId: result.paymentId };
      } catch (error) {
        if (isUserCanceledSign(error)) return { status: "cancelled" };
        // It went out and may yet land: asking again could pay twice. The
        // server keeps checking and the group shows it once it is known.
        if (apiErrorCode(error) === "GROUP_STILL_CONFIRMING")
          return { status: "failed", message: STILL_CONFIRMING };
        return {
          status: "failed",
          message: sendRefusal(error) ?? "That did not go through. Try again.",
        };
      }
    },
    [account, embedded.wallets]
  );

  const track = useCallback(
    async <T>(work: () => Promise<T>) => {
      setBusy(true);
      try {
        return await work();
      } finally {
        setBusy(false);
        void queries.invalidateQueries({ queryKey: GROUPS });
      }
    },
    [queries]
  );

  /** Signs each setup step in turn until the group is ready. */
  const finishSetup = useCallback(
    (group: GroupDetail) =>
      track(async (): Promise<GroupOutcome> => {
        if (SEED_DEMO) return { status: "sent" };
        for (let i = 0; i < 8; i++) {
          let next;
          try {
            next = await apiClient.prepareGroupSetup(group.id);
          } catch (error) {
            return {
              status: "failed",
              message:
                apiErrorMessage(error) ?? "Setup did not finish. Try again.",
            };
          }
          if (next.done) {
            void queries.invalidateQueries({ queryKey: GROUPS });
            return { status: "sent" };
          }
          const outcome = await run(
            group,
            next.transactionBase64,
            (base) => ({
              ...base,
              kind: "setup",
              members: [...group.members]
                .sort((a, b) => a.position - b.position)
                .map((m) => ({ signer: new PublicKey(m.signer) })),
              dailyLimit: BigInt(group.dailyLimitRaw),
              mint: usdc().mint,
            }),
            false
          );
          if (outcome.status !== "sent") return outcome;
        }
        return {
          status: "failed",
          message: "Setup did not finish. Try again.",
        };
      }),
    [queries, run, track]
  );

  const pay = useCallback(
    (
      group: GroupDetail,
      input: {
        recipientName?: string;
        recipientAddress?: string;
        expectedAddress?: string;
        amountRaw: string;
        note?: string;
      }
    ) =>
      track(async (): Promise<GroupOutcome> => {
        if (SEED_DEMO) return seedGroupPayment(group, input.amountRaw);
        let prepared;
        try {
          prepared = await apiClient.prepareGroupPayment(group.id, {
            recipientName: input.recipientName,
            recipientAddress: input.recipientAddress,
            amountRaw: input.amountRaw,
            note: input.note,
          });
        } catch (error) {
          return {
            status: "failed",
            message:
              sendRefusal(error) ??
              (error instanceof Error ? error.message : "Try again."),
          };
        }
        const shown = input.expectedAddress ?? input.recipientAddress;
        if (shown && prepared.destination !== shown)
          return {
            status: "failed",
            message: "This request did not match what you approved",
          };
        const me = group.members.find((m) => m.isMe);
        const terms: Terms = {
          amount: BigInt(input.amountRaw),
          destination: new PublicKey(prepared.destination),
        };
        const outcome = await run(
          group,
          prepared.transactionBase64,
          (base) =>
            prepared.route === "alone"
              ? {
                  ...base,
                  ...usdc(),
                  ...terms,
                  kind: "alone",
                  memberIndex: me?.position ?? -1,
                }
              : {
                  ...base,
                  ...usdc(),
                  ...terms,
                  kind: "propose",
                  transactionIndex: BigInt(prepared.transactionIndex ?? "0"),
                },
          true
        );
        return outcome.status === "sent"
          ? { ...outcome, route: prepared.route }
          : outcome;
      }),
    [run, track]
  );

  const decide = useCallback(
    (group: GroupDetail, paymentId: string, decision: "approve" | "decline") =>
      track(async (): Promise<GroupOutcome> => {
        if (SEED_DEMO) return seedGroupDecision(group, paymentId, decision);
        const payment = group.waiting.find((p) => p.id === paymentId);
        if (!payment)
          return { status: "failed", message: "That payment has moved on." };
        const transactionIndex = BigInt(payment.transactionIndex);
        let prepared;
        try {
          prepared = await apiClient.prepareGroupDecision(
            group.id,
            paymentId,
            decision
          );
        } catch (error) {
          return {
            status: "failed",
            message: sendRefusal(error) ?? "Try again in a moment.",
          };
        }
        if (decision === "decline")
          return run(
            group,
            prepared.transactionBase64,
            (base) => ({ ...base, kind: "decline", transactionIndex }),
            false
          );
        // What the second person approves is what the chain holds, not what
        // the server says is waiting.
        const shared = deriveGroupPolicies(
          new PublicKey(group.settingsAddress),
          group.memberCount
        ).shared;
        let proposed: Uint8Array | null;
        try {
          const info = await getSolanaConnection().getAccountInfo(
            deriveGroupPaymentAddress(shared, transactionIndex),
            "confirmed"
          );
          proposed = info
            ? readGroupPaymentMessage({ ...info, data: Buffer.from(info.data) })
            : null;
        } catch {
          return {
            status: "failed",
            message: "Could not check this payment. Try again.",
          };
        }
        if (!proposed)
          return { status: "failed", message: "That payment has moved on." };
        return run(
          group,
          prepared.transactionBase64,
          (base) => ({
            ...base,
            ...usdc(),
            amount: BigInt(payment.amountRaw),
            destination: new PublicKey(payment.destination),
            kind: "approve",
            transactionIndex,
            proposed,
          }),
          true
        );
      }),
    [run, track]
  );

  return { busy, finishSetup, pay, decide };
}

function usdc() {
  return {
    mint: new PublicKey(getUsdcMint()),
    tokenProgram: TOKEN_PROGRAM_ID,
    decimals: 6,
  };
}
