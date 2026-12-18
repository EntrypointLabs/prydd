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
  checkScheduledRun,
  MISMATCH_MESSAGE,
} from "@/utils/verifyTransaction";
import type { UnsignedRuns } from "@/utils/scheduled";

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
  });
}

export type ApproveOutcome =
  | { status: "approved" }
  | { status: "cancelled" }
  | { status: "failed"; reason: string };

/** What the Consumer reviewed: every run has to pay exactly this. */
export interface ReviewedPayment {
  toAddress: string;
  mint: string;
  amountRaw: string;
  feeRaw: string;
}

const SOMETHING_WRONG = "Something went wrong. Nothing has been scheduled.";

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
      const wallet = embeddedSolana.wallets?.[0];
      if (!wallet || !account) {
        return { status: "failed", reason: "Your Account is not ready yet." };
      }
      if (prepared.feeRaw !== reviewed.feeRaw) {
        return {
          status: "failed",
          reason: "The fee changed. Check it and try again.",
        };
      }
      for (const run of prepared.runs) {
        const mismatch = checkScheduledRun(run.unsignedTxBase64, {
          vault: account.address,
          destination: reviewed.toAddress,
          mint: reviewed.mint === WRAPPED_SOL_MINT ? "SOL" : reviewed.mint,
          amountRaw: reviewed.amountRaw,
          feeRaw: reviewed.feeRaw,
          primarySigner: account.signers.primary,
        });
        if (mismatch) {
          Sentry.captureException(
            new Error(`scheduled run mismatch: ${mismatch}`),
            { tags: { surface: "scheduled.approve" } }
          );
          return { status: "failed", reason: MISMATCH_MESSAGE };
        }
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
        await apiClient.approveScheduledRuns(prepared.scheduleId, signed);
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
   * the Consumer.
   */
  const cancel = useCallback(
    async (scheduleId: string): Promise<void> => {
      const closes = await apiClient.cancelSchedule(scheduleId);
      void queryClient.invalidateQueries({ queryKey: SCHEDULES_KEY });
      const wallet = embeddedSolana.wallets?.[0];
      if (!closes.length || !wallet || !account) return;
      const provider = await wallet.getProvider();
      const signed: { runId: string; signedTxBase64: string }[] = [];
      for (const close of closes) {
        if (
          checkNonceClose(
            close.unsignedTxBase64,
            account.address,
            account.signers.primary
          )
        ) {
          continue;
        }
        const { signedTransaction } = await provider.request({
          method: "signTransaction",
          params: {
            transaction: readTransaction(toByteArray(close.unsignedTxBase64)),
          },
        });
        signed.push({
          runId: close.runId,
          signedTxBase64: fromByteArray(serializePacket(signedTransaction)),
        });
      }
      if (signed.length) {
        await apiClient.confirmScheduleCancel(scheduleId, signed);
      }
    },
    [account, embeddedSolana.wallets, queryClient]
  );

  return { approve, cancel };
}
