import { useCallback, useState } from "react";
import { useEmbeddedSolanaWallet } from "@privy-io/expo";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Buffer } from "buffer";
import { PublicKey, type AccountInfo } from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  checkGroupMessage,
  deriveGroupPaymentAddress,
  deriveGroupPolicies,
  deriveSettingsTransactionAddress,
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
  seedGroupLeave,
  seedGroupLeaveConfirm,
  seedGroupPayment,
  seedGroups,
} from "@/utils/devSeed";
import type { GroupDetail, GroupInput } from "@/utils/groups";
import { sendRefusal } from "@/utils/sendRefusal";
import { isUserCanceledSign } from "@/utils/signing";
import { withRetry } from "@/utils/withRetry";

const GROUPS = ["groups"] as const;
const NOT_WHAT_YOU_APPROVED = "This request did not match what you approved";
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

/** An empty group of two closes at once rather than waiting for anyone. */
export type LeaveOutcome = GroupOutcome | { status: "closed" };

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
        seats: group.seats,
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
          group.seats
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

  /** Asks to leave, or closes an empty group of two outright. */
  const leave = useCallback(
    (group: GroupDetail) =>
      track(async (): Promise<LeaveOutcome> => {
        if (SEED_DEMO) return seedGroupLeave(group);
        let prepared;
        try {
          prepared = await apiClient.prepareGroupLeave(group.id);
        } catch (error) {
          return {
            status: "failed",
            message: apiErrorMessage(error) ?? "Try again in a moment.",
          };
        }
        if (prepared.closed) return { status: "closed" };
        let chain;
        try {
          chain = await readLeaveChain(
            group,
            group.members.find((m) => m.isMe)?.position
          );
        } catch {
          return { status: "failed", message: NOT_WHAT_YOU_APPROVED };
        }
        return run(
          group,
          prepared.transactionBase64,
          (base) => ({
            ...base,
            kind: "leave",
            members: seatsOf(group),
            leaver: base.signer,
            mint: usdc().mint,
            transactionIndex: BigInt(prepared.transactionIndex),
            settingsAccount: chain.settingsAccount,
            policyAccounts: chain.policyAccounts,
          }),
          false
        );
      }),
    [run, track]
  );

  const settleLeave = useCallback(
    async (
      group: GroupDetail,
      kind: "confirm-leave" | "finish-leave",
      /** The transaction to sign, or null when the leave already took effect. */
      prepare: () => Promise<string | null>
    ): Promise<GroupOutcome> => {
      const leaving = group.leaving;
      const leaver = leaving
        ? group.members.find((m) => m.userId === leaving.member.userId)
        : undefined;
      if (!leaving || !leaver)
        return { status: "failed", message: "That has moved on." };
      const transactionIndex = BigInt(leaving.transactionIndex);
      let transactionBase64;
      try {
        transactionBase64 = await prepare();
      } catch (error) {
        return {
          status: "failed",
          message: apiErrorMessage(error) ?? "Try again in a moment.",
        };
      }
      if (transactionBase64 === null) return { status: "sent" };
      // Approving or carrying out a staged change does whatever is staged, so
      // the phone checks what the chain holds, not what the server says.
      let chain;
      try {
        chain = await readLeaveChain(group, leaver.position, transactionIndex);
      } catch {
        return { status: "failed", message: NOT_WHAT_YOU_APPROVED };
      }
      return run(
        group,
        transactionBase64,
        (base) => ({
          ...base,
          kind,
          members: seatsOf(group),
          leaver: new PublicKey(leaver.signer),
          mint: usdc().mint,
          transactionIndex,
          settingsAccount: chain.settingsAccount,
          policyAccounts: chain.policyAccounts,
          staged: chain.staged,
        }),
        false
      );
    },
    [run]
  );

  const confirmLeave = useCallback(
    (group: GroupDetail) =>
      track(async (): Promise<GroupOutcome> => {
        if (SEED_DEMO) return seedGroupLeaveConfirm(group);
        return settleLeave(
          group,
          "confirm-leave",
          async () =>
            (await apiClient.prepareGroupLeaveConfirm(group.id))
              .transactionBase64
        );
      }),
    [settleLeave, track]
  );

  const finishLeave = useCallback(
    (group: GroupDetail) =>
      track(async (): Promise<GroupOutcome> => {
        if (SEED_DEMO) return { status: "sent" };
        return settleLeave(group, "finish-leave", async () => {
          try {
            const next = await apiClient.prepareGroupLeaveFinish(group.id);
            return next.done ? null : next.transactionBase64;
          } catch (error) {
            // My own leave, already finished from another phone.
            if (apiErrorCode(error) === "GROUP_NOT_FOUND") return null;
            throw error;
          }
        });
      }),
    [settleLeave, track]
  );

  return {
    busy,
    finishSetup,
    pay,
    decide,
    leave,
    confirmLeave,
    finishLeave,
  };
}

/**
 * Lands every confirmed leave whose wait has run out, with no tap. The last
 * step needs a member's signature, and any member's phone will do, so
 * whichever gets there first finishes it.
 */
export function useFinishGroupLeaves() {
  const queries = useQueryClient();
  const { data } = useGroups();
  const userId = useUserId();
  const { data: account } = useAccount();
  const signer = useGroupSigner();
  const waiting = (data?.groups ?? []).filter((g) => g.leavingReadyAt);
  return useQuery({
    // Outside the groups key: finishing invalidates the groups, and that must
    // not cancel and restart this pass halfway through.
    queryKey: [
      "group-leaves",
      "finish",
      userId,
      waiting.map((g) => `${g.id}@${g.leavingReadyAt}`).join(","),
    ],
    queryFn: async () => {
      const now = Date.now();
      const due = waiting.filter((g) => Date.parse(g.leavingReadyAt!) <= now);
      let finished = 0;
      for (const summary of due) {
        try {
          const group = await apiClient.getGroup(summary.id);
          const outcome = await signer.finishLeave(group);
          if (outcome.status === "sent") finished++;
        } catch (error) {
          // My own leave, already finished from another phone. Any other
          // refusal is not the Consumer's to see: the next pass, or another
          // member's phone, tries again.
          if (apiErrorCode(error) === "GROUP_NOT_FOUND") finished++;
        }
      }
      if (due.length > 0) void queries.invalidateQueries({ queryKey: GROUPS });
      return finished;
    },
    enabled: !SEED_DEMO && !!account && waiting.length > 0,
    refetchInterval: 30_000,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: true,
    refetchOnReconnect: false,
  });
}

/**
 * The group's signers and the two policies a leave changes, as the chain holds
 * them, and for a leave already asked for, the change staged for it. Read
 * together, right before the check.
 */
async function readLeaveChain(
  group: GroupDetail,
  leaverPosition: number | undefined,
  transactionIndex?: bigint
) {
  const settings = new PublicKey(group.settingsAddress);
  const { limits, shared } = deriveGroupPolicies(settings, group.seats);
  const limit = limits[leaverPosition ?? -1];
  if (!limit) throw new Error("the member leaving has no seat");
  const [settingsAccount, leaver, sharedAccount, staged] =
    await getSolanaConnection().getMultipleAccountsInfo(
      transactionIndex === undefined
        ? [settings, limit, shared]
        : [
            settings,
            limit,
            shared,
            deriveSettingsTransactionAddress(settings, transactionIndex),
          ],
      "confirmed"
    );
  return {
    settingsAccount: asBuffer(settingsAccount),
    policyAccounts: {
      leaver: asBuffer(leaver),
      shared: asBuffer(sharedAccount),
    },
    staged: asBuffer(staged),
  };
}

function asBuffer(info: AccountInfo<Buffer | Uint8Array> | null | undefined) {
  return info ? { ...info, data: Buffer.from(info.data) } : null;
}

/** The members as the chain seats them. */
function seatsOf(group: GroupDetail) {
  return group.members.map((m) => ({
    signer: new PublicKey(m.signer),
    position: m.position,
  }));
}

function usdc() {
  return {
    mint: new PublicKey(getUsdcMint()),
    tokenProgram: TOKEN_PROGRAM_ID,
    decimals: 6,
  };
}
