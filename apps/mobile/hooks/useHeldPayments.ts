import { useState } from "react";
import { Alert } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { tokenAmount, useSymbolOf } from "@/components/scheduled/ScheduleParts";
import { useAuth } from "@/contexts/AuthContext";
import { useAccount } from "@/hooks/useAccount";
import { SCHEDULES_KEY, useScheduleSigning } from "@/hooks/useScheduled";
import { apiClient } from "@/utils/apiClient";
import {
  approvingHere,
  nextHeldRead,
  readHeldPayments,
  type HeldPayment,
} from "@/utils/heldPayments";
import { openingFeeOf } from "@/utils/scheduled";
import { sendRefusal } from "@/utils/sendRefusal";
import { showToast } from "@/utils/toast";

export const HELD_KEY = [...SCHEDULES_KEY, "held"] as const;

/** Sends waiting out a time lock, and one that just went out for a moment. */
export function useHeldPayments() {
  const queryClient = useQueryClient();
  const { isAuthenticated } = useAuth();
  const { data: account } = useAccount();
  const queryKey = [...HELD_KEY, account?.address ?? null];

  return useQuery({
    queryKey,
    queryFn: async () => {
      const response = await apiClient.heldPayments();
      const before = queryClient.getQueryData<HeldPayment[]>(queryKey) ?? [];
      const payments = readHeldPayments(response, before, Date.now());
      const wasSent = new Set(
        before.filter(({ state }) => state === "sent").map(({ id }) => id)
      );
      if (payments.some((p) => p.state === "sent" && !wasSent.has(p.id))) {
        void queryClient.invalidateQueries({ queryKey: ["transfers"] });
        void queryClient.invalidateQueries({ queryKey: ["balances"] });
      }
      return payments;
    },
    enabled: Boolean(isAuthenticated) && !!account,
    staleTime: 15_000,
    refetchOnWindowFocus: "always",
    refetchInterval: ({ state }) => nextHeldRead(state.data ?? [], Date.now()),
  });
}

const CANCEL_FAILED = "We could not cancel it. Check your connection.";
const SOMETHING_WRONG = "Something went wrong. Try again.";

function agreesToFee(fee: string): Promise<boolean> {
  return new Promise((resolve) =>
    Alert.alert(
      `Send with a ${fee} fee?`,
      "They need a new account for this token. The fee is on top of what you send.",
      [
        { text: "Not now", style: "cancel", onPress: () => resolve(false) },
        { text: "Send", onPress: () => resolve(true) },
      ]
    )
  );
}

export function useHeldPaymentActions() {
  const symbolOf = useSymbolOf();
  const queryClient = useQueryClient();
  const { approve, cancel } = useScheduleSigning();
  const [busy, setBusy] = useState<"cancel" | "send" | null>(null);

  const run = async (kind: "cancel" | "send", work: () => Promise<void>) => {
    setBusy(kind);
    try {
      await work();
    } finally {
      await queryClient.invalidateQueries({ queryKey: SCHEDULES_KEY });
      setBusy(null);
    }
  };

  const cancelNow = (payment: HeldPayment) =>
    run("cancel", async () => {
      const again = (title: string, message?: string) =>
        Alert.alert(title, message, [
          { text: "Not now", style: "cancel" },
          { text: "Try again", onPress: () => void cancelNow(payment) },
        ]);
      try {
        const finished = await cancel(payment.id);
        // It can leave in the moment before the cancel arrives.
        const { runs } = await apiClient.scheduledTransfer(payment.id);
        if (runs.some(({ status }) => status !== "cancelled"))
          Alert.alert(
            "It was already on its way",
            "Activity shows whether it arrived."
          );
        else if (finished) showToast("Payment cancelled");
        else
          again(
            "Cancelled, with one step left",
            "It will not go out. The signed copy still has to be voided."
          );
      } catch {
        again(CANCEL_FAILED);
      }
    });

  /** Sends one that did not go out, signing it again when the keys changed. */
  const sendAgain = (payment: HeldPayment) =>
    run("send", async () => {
      try {
        if (payment.state === "failed") {
          await apiClient.retryScheduledRun(payment.runId);
          return;
        }
        const prepared = await apiClient.extendSchedule(payment.id);
        const openingFee = openingFeeOf(prepared.runs);
        if (openingFee > 0n) {
          const fee = tokenAmount(
            openingFee,
            payment.mint,
            payment.decimals,
            symbolOf(payment.mint)
          );
          if (!(await agreesToFee(fee))) return;
        }
        const outcome = await approvingHere(payment.id, () =>
          approve(prepared, {
            ...payment,
            feeRaw: "0",
            openingFeeRaw: openingFee.toString(),
            count: 1,
          })
        );
        if ("reason" in outcome) Alert.alert(outcome.reason);
      } catch (error) {
        Alert.alert(sendRefusal(error) ?? SOMETHING_WRONG);
      }
    });

  return { busy, cancelNow, sendAgain };
}
