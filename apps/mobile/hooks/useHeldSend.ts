import { useRouter } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";

import { useAccount } from "@/hooks/useAccount";
import { HELD_KEY } from "@/hooks/useHeldPayments";
import { useScheduleSigning } from "@/hooks/useScheduled";
import type { SendStart } from "@/hooks/useSendExecutor";
import { apiClient } from "@/utils/apiClient";
import { approvingHere } from "@/utils/heldPayments";
import { openingFeeOf, type UnsignedRuns } from "@/utils/scheduled";
import { sendRefusal } from "@/utils/sendRefusal";

const SOMETHING_WRONG = "Something went wrong. Nothing has been sent.";
/** The backend drops a prepared payment nobody signed within an hour. */
const REUSE_FOR_MS = 30 * 60 * 1000;
const SHOW_WITHIN_MS = 1_500;

export interface HeldSend {
  toAddress: string;
  recipientLabel: string;
  mint: string;
  amountRaw: string;
  delaySeconds: number;
  /** Taken out of the amount to open the recipient's account. */
  openingFeeRaw: string;
}

/**
 * A prepared wait that may have been approved without the phone hearing so.
 * Kept outside the sheet that started it: approving the same one again is
 * safe, and preparing a second beside it could pay twice.
 */
let unsettled: {
  address: string | undefined;
  key: string;
  at: number;
  runs: UnsignedRuns;
} | null = null;

/** Sends that wait before they go out. Home then shows the wait. */
export function useHeldSend() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { data: account } = useAccount();
  const { approve, cancel } = useScheduleSigning();

  /** Stops a wait that may have been approved. Throws when it cannot. */
  const dropUnsettled = async () => {
    if (!unsettled) return;
    if (unsettled.address === account?.address)
      await cancel(unsettled.runs.scheduleId);
    unsettled = null;
  };

  const holdSend = async (send: HeldSend): Promise<SendStart> => {
    const key = [
      send.toAddress,
      send.mint,
      send.amountRaw,
      send.delaySeconds,
      send.openingFeeRaw,
    ].join(":");
    try {
      const reusable =
        unsettled?.key === key &&
        unsettled.address === account?.address &&
        Date.now() - unsettled.at < REUSE_FOR_MS;
      if (!reusable) await dropUnsettled();
      unsettled ??= {
        address: account?.address,
        key,
        at: Date.now(),
        runs: await apiClient.holdSend(send),
      };
    } catch (error) {
      return {
        status: "failed",
        reason: sendRefusal(error) ?? SOMETHING_WRONG,
      };
    }
    const { runs } = unsettled;
    const outcome = await approvingHere(runs.scheduleId, () =>
      approve(runs, {
        ...send,
        amountRaw: (
          BigInt(send.amountRaw) - openingFeeOf(runs.runs)
        ).toString(),
        feeRaw: "0",
        count: 1,
      })
    );
    if (outcome.status === "unconfirmed")
      return { status: "failed", reason: outcome.reason };
    // Kept on a refusal or a dismissed prompt too: an earlier try may have landed.
    if (outcome.status === "failed")
      return { status: "failed", reason: outcome.reason };
    if (outcome.status === "cancelled") return { status: "cancelled" };
    unsettled = null;
    // On Home by the time the sheet is out of the way, network allowing.
    await Promise.race([
      queryClient.refetchQueries({ queryKey: HELD_KEY }),
      new Promise((resolve) => setTimeout(resolve, SHOW_WITHIN_MS)),
    ]);
    router.navigate("/(tabs)");
    return { status: "sending" };
  };

  return { holdSend, dropUnsettled };
}
