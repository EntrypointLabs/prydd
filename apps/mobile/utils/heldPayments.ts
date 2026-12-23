import { z } from "zod";

import { ScheduleSchema, type RunStatus } from "@/utils/scheduled";

/** How long "Sent" stays up before the payment leaves for Activity. */
export const SENT_FOR_MS = 2_000;
const SENDING_POLL_MS = 2_000;
const WAITING_POLL_MS = 30_000;
/** Finds one approved on another phone when no notification says so. */
const NOTHING_WAITING_POLL_MS = 60_000;
/** Two reads place the same moment this far apart when the network is slow. */
const SAME_MOMENT_MS = 2_000;

export const HeldPaymentsSchema = z.object({
  /** The server's clock, which the wait is counted on. */
  now: z.string(),
  payments: z.array(ScheduleSchema.extend({ createdAt: z.string() })),
});
export type HeldPaymentsResponse = z.infer<typeof HeldPaymentsSchema>;

export type HeldState =
  | "waiting"
  | "sending"
  | "sent"
  | "failed"
  /** The Account's keys changed while it waited, so it has to be signed again. */
  | "needs_approval";

/** One send waiting out a time lock. */
export interface HeldPayment {
  id: string;
  runId: string;
  state: HeldState;
  recipientLabel: string;
  toAddress: string;
  mint: string;
  decimals: number;
  amountRaw: string;
  failureReason: string | null;
  signature: string | null;
  transferId: string | null;
  createdAt: string;
  /** When it goes out, on this phone's clock. */
  dueAt: number;
  /** The whole wait it was given, to the minute. */
  waitSeconds: number;
  /** When this phone saw it had gone out. */
  sentAt: number | null;
}

const STATE: Partial<Record<RunStatus, HeldState>> = {
  approved: "waiting",
  sending: "sending",
  sent: "sent",
  failed: "failed",
  needs_reapproval: "needs_approval",
};

/**
 * What to show now, soonest first. A payment that went out is kept for a
 * moment, and only when this phone was showing it before that.
 */
export function readHeldPayments(
  response: HeldPaymentsResponse,
  previous: HeldPayment[],
  now: number
): HeldPayment[] {
  const clockIsOffBy = now - Date.parse(response.now);
  return response.payments
    .flatMap((schedule): HeldPayment[] => {
      const run = schedule.runs.at(-1);
      const state = run && STATE[run.status];
      const { toAddress, mint, decimals, amountRaw } = schedule;
      if (!state || !toAddress || !mint || decimals === null || !amountRaw)
        return [];
      const before = previous.find(({ id }) => id === schedule.id);
      const sentAt = state === "sent" ? (before?.sentAt ?? now) : null;
      if (state === "sent" && (!before || now - sentAt! >= SENT_FOR_MS))
        return [];
      const dueAt = Date.parse(run.dueAt) + clockIsOffBy;
      return [
        {
          id: schedule.id,
          runId: run.id,
          state,
          recipientLabel: schedule.recipientLabel,
          toAddress,
          mint,
          decimals,
          amountRaw,
          failureReason: run.failureReason,
          signature: run.signature,
          transferId: run.transferId,
          createdAt: schedule.createdAt,
          // Held still between reads, so the countdown never skips.
          dueAt:
            before && Math.abs(before.dueAt - dueAt) < SAME_MOMENT_MS
              ? before.dueAt
              : dueAt,
          waitSeconds:
            Math.max(
              1,
              Math.round(
                (Date.parse(run.dueAt) - Date.parse(schedule.createdAt)) / 60000
              )
            ) * 60,
          sentAt,
        },
      ];
    })
    .sort((a, b) => a.dueAt - b.dueAt);
}

/** When to ask again: at the end of a wait, and closely while one goes out. */
export function nextHeldRead(payments: HeldPayment[], now: number): number {
  if (payments.length === 0) return NOTHING_WAITING_POLL_MS;
  return Math.min(
    ...payments.map(({ state, dueAt }) => {
      if (state === "sent") return SENT_FOR_MS;
      if (state === "sending") return SENDING_POLL_MS;
      if (state !== "waiting") return WAITING_POLL_MS;
      return Math.min(Math.max(dueAt - now, SENDING_POLL_MS), WAITING_POLL_MS);
    })
  );
}

const approvedHere = new Set<string>();

/**
 * Remembers which waits this phone started, before approving them, because the
 * notice can arrive ahead of the reply.
 */
export async function approvingHere<T extends { status: string }>(
  id: string,
  approve: () => Promise<T>
): Promise<T> {
  approvedHere.add(id);
  const outcome = await approve();
  if (outcome.status !== "approved") approvedHere.delete(id);
  return outcome;
}

export const wasApprovedHere = (id: string | undefined): boolean =>
  id !== undefined && approvedHere.has(id);

/** "4:49", or "1:00:00" for a full hour. */
export function clockLabel(seconds: number): string {
  const two = (value: number) => String(value).padStart(2, "0");
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${two(minutes)}:${two(seconds % 60)}`
    : `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(seconds % 60)}`;
}

export function isStuck({ state }: HeldPayment): boolean {
  return state === "failed" || state === "needs_approval";
}

export function stuckReason({ state, failureReason }: HeldPayment): string {
  if (state === "needs_approval")
    return "Your keys changed while it waited. No money moved.";
  return failureReason === "insufficient_balance"
    ? "There was not enough in your account. Add money, then try again."
    : "Something stopped it on the network. You can try again.";
}
