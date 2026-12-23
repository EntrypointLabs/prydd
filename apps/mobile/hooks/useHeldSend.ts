import { useRouter } from "expo-router";

import { useAccount } from "@/hooks/useAccount";
import { useScheduleSigning } from "@/hooks/useScheduled";
import type { SendStart } from "@/hooks/useSendExecutor";
import { apiClient } from "@/utils/apiClient";
import type { UnsignedRuns } from "@/utils/scheduled";
import { sendRefusal } from "@/utils/sendRefusal";

const SOMETHING_WRONG = "Something went wrong. Nothing has been sent.";
/** The backend drops a prepared payment nobody signed within an hour. */
const REUSE_FOR_MS = 30 * 60 * 1000;

export interface HeldSend {
  toAddress: string;
  recipientLabel: string;
  mint: string;
  amountRaw: string;
  delaySeconds: number;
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

/** Sends that wait before they go out, and open on the page that stops them. */
export function useHeldSend() {
  const router = useRouter();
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
    const outcome = await approve(runs, {
      ...send,
      feeRaw: "0",
      count: 1,
    });
    if (outcome.status === "unconfirmed")
      return { status: "failed", reason: outcome.reason };
    // Kept on a refusal or a dismissed prompt too: an earlier try may have landed.
    if (outcome.status === "failed")
      return { status: "failed", reason: outcome.reason };
    if (outcome.status === "cancelled") return { status: "cancelled" };
    unsettled = null;
    router.push(`/scheduled/${runs.scheduleId}`);
    return { status: "sending" };
  };

  return { holdSend, dropUnsettled };
}
