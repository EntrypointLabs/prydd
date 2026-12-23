import { readTransaction, serializePacket } from "@prydd/smart-account";
import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEmbeddedSolanaWallet } from "@privy-io/expo";
import * as Sentry from "@sentry/react-native";
import { Buffer } from "buffer";
import { fromByteArray, toByteArray } from "base64-js";

import { useAccount } from "@/hooks/useAccount";
import { signManyWithApprovalSigner } from "@/modules/hardware-key/src/turnkeySign";
import { SIGN_PROMPT } from "@/modules/hardware-key/src";
import { apiClient } from "@/utils/apiClient";
import { isUserCanceledSign } from "@/utils/signing";
import { WRAPPED_SOL_MINT } from "@/utils/swap";
import {
  checkNonceClose,
  checkScheduledBatch,
  MISMATCH_MESSAGE,
} from "@/utils/verifyTransaction";
import { IS_MAINNET } from "@/utils/cluster";
import { SEED_DEMO } from "@/utils/devSeed";
import { PRYDD_FEE_WALLET } from "@/utils/swapTerms";
import { sendUntilAnswered } from "@/utils/scheduledRequests";
import { openingFeeOf, type UnsignedRuns } from "@/utils/scheduled";

const SENDING_POLL_MS = 10_000;
/** The most closes one request takes. */
const CLOSES_PER_REQUEST = 30;

const FEE_PAYER = IS_MAINNET ? PRYDD_FEE_WALLET : null;

export const SCHEDULES_KEY = ["scheduled-transfers"] as const;

export function useSchedules() {
  return useQuery({
    queryKey: SCHEDULES_KEY,
    queryFn: () => apiClient.scheduledTransfers(),
  });
}

export function useSchedule(id: string | undefined) {
  return useQuery({
    queryKey: [...SCHEDULES_KEY, id],
    queryFn: () => apiClient.scheduledTransfer(id!),
    enabled: !!id,
    refetchInterval: (query) =>
      query.state.data?.runs.some((run) => run.status === "sending")
        ? SENDING_POLL_MS
        : false,
  });
}

export type ApproveOutcome =
  | { status: "approved" }
  | { status: "cancelled" }
  | { status: "failed"; reason: string }
  /** It may have been approved. Approving the same runs again is safe. */
  | { status: "unconfirmed"; reason: string };

/** What the Consumer reviewed: every run has to pay exactly this. */
export interface ReviewedPayment {
  toAddress: string;
  mint: string;
  amountRaw: string;
  feeRaw: string;
  /** What they agreed to pay once to open the recipient's account. */
  openingFeeRaw: string;
  /** How many payments they were told this approves. */
  count: number;
}

const SOMETHING_WRONG = "Something went wrong. Nothing has been scheduled.";
const UNCONFIRMED =
  "We could not confirm that. Check your connection and try again.";

export function useScheduleSigning() {
  const queryClient = useQueryClient();
  const embeddedSolana = useEmbeddedSolanaWallet();
  const { data: account } = useAccount();

  /**
   * Reads every payment back, then signs them all: the device key behind one
   * biometric, then the primary silently. Nothing is handed over unless every
   * one of them is the payment on screen.
   */
  const approve = useCallback(
    async (
      prepared: UnsignedRuns,
      reviewed: ReviewedPayment
    ): Promise<ApproveOutcome> => {
      if (SEED_DEMO) return { status: "approved" };
      const wallet = embeddedSolana.wallets?.[0];
      if (!wallet || !account) {
        return { status: "failed", reason: "Your Account is not ready yet." };
      }
      if (
        prepared.feeRaw !== reviewed.feeRaw ||
        openingFeeOf(prepared.runs) > BigInt(reviewed.openingFeeRaw)
      ) {
        return {
          status: "failed",
          reason: "The fee changed. Check it and try again.",
        };
      }
      const mismatch = checkScheduledBatch(prepared.runs, reviewed.count, {
        vault: account.address,
        destination: reviewed.toAddress,
        mint: reviewed.mint === WRAPPED_SOL_MINT ? "SOL" : reviewed.mint,
        amountRaw: reviewed.amountRaw,
        feeRaw: reviewed.feeRaw,
        primarySigner: account.signers.primary,
        feePayer: FEE_PAYER,
      });
      if (mismatch) {
        Sentry.captureException(
          new Error(`scheduled run mismatch: ${mismatch}`),
          { tags: { surface: "scheduled.approve" } }
        );
        return { status: "failed", reason: MISMATCH_MESSAGE };
      }

      try {
        const approvedHex = await signManyWithApprovalSigner({
          organizationId: account.approvalSubOrgId,
          signWith: account.signers.approval,
          unsignedTransactions: prepared.runs.map((run) =>
            Buffer.from(toByteArray(run.unsignedTxBase64)).toString("hex")
          ),
          prompt: SIGN_PROMPT.schedule,
        });
        const provider = await wallet.getProvider();
        const signed: { runId: string; signedTxBase64: string }[] = [];
        for (let i = 0; i < prepared.runs.length; i++) {
          const { signedTransaction } = await provider.request({
            method: "signTransaction",
            params: {
              transaction: readTransaction(Buffer.from(approvedHex[i], "hex")),
            },
          });
          signed.push({
            runId: prepared.runs[i].id,
            signedTxBase64: fromByteArray(serializePacket(signedTransaction)),
          });
        }
        const sent = await sendUntilAnswered(() =>
          apiClient.approveScheduledRuns(prepared.scheduleId, signed)
        );
        if (sent.status === "refused") throw sent.error;
        if (sent.status === "unconfirmed") {
          Sentry.captureException(sent.error, {
            tags: { surface: "scheduled.approve" },
          });
          return { status: "unconfirmed", reason: UNCONFIRMED };
        }
      } catch (error) {
        if (isUserCanceledSign(error)) return { status: "cancelled" };
        Sentry.captureException(error, {
          tags: { surface: "scheduled.approve" },
        });
        return { status: "failed", reason: SOMETHING_WRONG };
      }
      void queryClient.invalidateQueries({ queryKey: SCHEDULES_KEY });
      return { status: "approved" };
    },
    [account, embeddedSolana.wallets, queryClient]
  );

  /**
   * Stops a schedule. The backend stops it at once; closing each payment's
   * nonce with the primary key makes it final on chain, and asks nothing of
   * the Consumer. False when a payment could not be closed yet, in which case
   * cancelling again carries on from there.
   */
  const cancel = useCallback(
    async (scheduleId: string): Promise<boolean> => {
      let { closes, settled } = await apiClient.cancelSchedule(scheduleId);
      void queryClient.invalidateQueries({ queryKey: SCHEDULES_KEY });
      const wallet = embeddedSolana.wallets?.[0];
      try {
        for (let attempt = 0; closes.length && attempt < 2; attempt++) {
          if (!wallet || !account) return false;
          const provider = await wallet.getProvider();
          const signed: { runId: string; signedTxBase64: string }[] = [];
          for (const close of closes) {
            const mismatch = checkNonceClose(
              close.unsignedTxBase64,
              account.address,
              {
                primarySigner: account.signers.primary,
                feePayer: FEE_PAYER,
              }
            );
            if (mismatch) throw new Error(`nonce close mismatch: ${mismatch}`);
            const { signedTransaction } = await provider.request({
              method: "signTransaction",
              params: {
                transaction: readTransaction(
                  toByteArray(close.unsignedTxBase64)
                ),
              },
            });
            signed.push({
              runId: close.runId,
              signedTxBase64: fromByteArray(serializePacket(signedTransaction)),
            });
          }
          for (let i = 0; i < signed.length; i += CLOSES_PER_REQUEST) {
            await apiClient.confirmScheduleCancel(
              scheduleId,
              signed.slice(i, i + CLOSES_PER_REQUEST)
            );
          }
          ({ closes, settled } = await apiClient.cancelSchedule(scheduleId));
        }
      } catch (error) {
        Sentry.captureException(error, {
          tags: { surface: "scheduled.cancel" },
        });
        return false;
      }
      return settled && closes.length === 0;
    },
    [account, embeddedSolana.wallets, queryClient]
  );

  return { approve, cancel };
}
