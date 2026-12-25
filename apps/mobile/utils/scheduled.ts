import { z } from "zod";

export type Repeat = "once" | "daily" | "weekly" | "monthly";

export const REPEATS: { value: Repeat; label: string }[] = [
  { value: "once", label: "Once" },
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
];

/** What the Send flow hands over in place of sending. */
export type ScheduleDraft =
  | {
      rail: "wallet";
      toAddress: string;
      recipientLabel: string;
      mint: string;
      symbol: string;
      decimals: number;
      iconUrl: string | null;
      amountRaw: string;
    }
  | {
      rail: "bank";
      routeId: string;
      bankCode: string;
      bankName: string;
      accountNumber: string;
      accountName: string;
      logoKey: string | null;
      amountMinor: string;
    };

const RunStatusSchema = z.enum([
  "approved",
  "sending",
  "sent",
  "failed",
  "cancelled",
  "needs_reapproval",
  "due",
  "missed",
]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

/** A negative one could hide an overcharge on another payment in a total. */
export const RawAmountSchema = z.string().regex(/^\d+$/);

export const ScheduledRunSchema = z.object({
  id: z.string(),
  sequence: z.number(),
  dueAt: z.string(),
  status: RunStatusSchema,
  failureReason: z.string().nullable(),
  signature: z.string().nullable(),
  transferId: z.string().nullable(),
  openingFeeRaw: RawAmountSchema.nullish(),
});
export type ScheduledRun = z.infer<typeof ScheduledRunSchema>;

export const ScheduleSchema = z.object({
  id: z.string(),
  rail: z.enum(["wallet", "bank"]),
  recipientLabel: z.string(),
  toAddress: z.string().nullable(),
  mint: z.string().nullable(),
  decimals: z.number().nullable(),
  amountRaw: z.string().nullable(),
  feeRaw: z.string().nullable(),
  bank: z
    .object({
      bankCode: z.string(),
      accountNumber: z.string(),
      accountName: z.string(),
      bankName: z.string().nullable().optional(),
      logoKey: z.string().nullable().optional(),
      amountMinor: z.string(),
      currency: z.string(),
      routeId: z.string(),
    })
    .nullable(),
  repeat: z.enum(["once", "daily", "weekly", "monthly"]),
  startsAt: z.string(),
  timeZone: z.string(),
  status: z.enum(["active", "cancelled", "ended"]),
  approvedLeft: z.number(),
  canApproveMore: z.boolean(),
  needsReapproval: z.boolean(),
  nextRunAt: z.string().nullable(),
  runs: z.array(ScheduledRunSchema),
});
export type Schedule = z.infer<typeof ScheduleSchema>;

export const UnsignedRunsSchema = z.object({
  scheduleId: z.string(),
  feeRaw: RawAmountSchema,
  runs: z.array(
    z.object({
      id: z.string(),
      sequence: z.number(),
      dueAt: z.string(),
      unsignedTxBase64: z.string(),
      openingFeeRaw: RawAmountSchema.nullish(),
    })
  ),
});
export type UnsignedRuns = z.infer<typeof UnsignedRunsSchema>;

export interface ScheduleFees {
  /** On top of every payment. */
  feeRaw: bigint;
  /** On top of the first one, when it opens the recipient's account. */
  openingFeeRaw: bigint;
}

export const ClosesSchema = z.object({
  closes: z.array(
    z.object({ runId: z.string(), unsignedTxBase64: z.string() })
  ),
  /** False while a signed payment is still waiting to be made closable. */
  settled: z.boolean(),
});

/** "Every month", "Once", as a schedule's repeat reads in a sentence. */
export function repeatPhrase(repeat: Repeat): string {
  switch (repeat) {
    case "once":
      return "Once";
    case "daily":
      return "Every day";
    case "weekly":
      return "Every week";
    case "monthly":
      return "Every month";
  }
}

/** The line under a schedule's name: how often, then what happens next. */
export function scheduleStatus(schedule: Schedule): {
  text: string;
  attention: boolean;
} {
  const has = (status: RunStatus) =>
    schedule.runs.some((run) => run.status === status);
  if (schedule.status === "cancelled")
    return { text: "Cancelled", attention: false };
  if (schedule.status === "ended")
    return { text: has("sent") ? "Sent" : "Finished", attention: false };
  if (schedule.needsReapproval)
    return { text: "Approve again to keep it going", attention: true };
  if (has("due")) return { text: "Due today. Tap to send", attention: true };
  if (has("failed"))
    return { text: "A payment did not go out", attention: true };
  if (has("sending")) return { text: "Sending now", attention: false };
  const next = schedule.nextRunAt
    ? `Next ${dayLabel(schedule.nextRunAt)}`
    : "Nothing left to send";
  return {
    text:
      schedule.repeat === "once"
        ? next
        : `${repeatPhrase(schedule.repeat)} · ${next}`,
    attention: false,
  };
}

export type ScheduleAction =
  | { kind: "send_due" | "retry"; runId: string }
  | { kind: "approve_again" | "approve_more" };

/**
 * The one thing a schedule needs next. Approving more comes before retrying:
 * a payment that failed can wait, and the ones after it would stop.
 */
export function nextAction(schedule: Schedule): ScheduleAction | null {
  if (schedule.status !== "active") return null;
  const due = schedule.runs.find((run) => run.status === "due");
  if (due && schedule.bank) return { kind: "send_due", runId: due.id };
  if (schedule.needsReapproval) return { kind: "approve_again" };
  if (schedule.canApproveMore) return { kind: "approve_more" };
  const failed = schedule.runs.find((run) => run.status === "failed");
  if (!failed) return null;
  // A bank payout that came back needs a new order at today's rate.
  return { kind: schedule.bank ? "send_due" : "retry", runId: failed.id };
}

/** A calendar month as cells, Monday first, padded with blanks to whole weeks. */
export function monthGrid(year: number, month: number): (number | null)[] {
  const first = new Date(year, month, 1).getDay();
  const lead = (first + 6) % 7;
  const days = new Date(year, month + 1, 0).getDate();
  const cells: (number | null)[] = Array(lead).fill(null);
  for (let day = 1; day <= days; day++) cells.push(day);
  while (cells.length % 7) cells.push(null);
  return cells;
}

/** Every half hour of a day, as minutes after midnight. */
export const TIME_SLOTS = Array.from({ length: 48 }, (_, i) => i * 30);

export function timeLabel(minutes: number): string {
  const date = new Date(2000, 0, 1, Math.floor(minutes / 60), minutes % 60);
  return date.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
}

/** The day and time, local, that a schedule's first payment goes out. */
export function startAt(
  year: number,
  month: number,
  day: number,
  minutes: number
): Date {
  return new Date(year, month, day, Math.floor(minutes / 60), minutes % 60);
}

/** The first half hour that is still at least `leadMinutes` away. */
export function earliestSlot(now: Date, leadMinutes = 15): Date {
  const next = new Date(now.getTime() + leadMinutes * 60_000);
  const minutes = next.getHours() * 60 + next.getMinutes();
  const slot = Math.ceil(minutes / 30) * 30;
  const day = new Date(next.getFullYear(), next.getMonth(), next.getDate());
  return new Date(day.getTime() + slot * 60_000);
}

/** "Thu 17 Dec, 9:00 AM" */
export function whenLabel(iso: string | Date): string {
  const date = typeof iso === "string" ? new Date(iso) : iso;
  const day = date.toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
  return `${day}, ${date.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  })}`;
}

export function deviceTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/** How many payments one approval covers. Mirrors the backend's batch sizes. */
export const RUNS_PER_APPROVAL: Record<Repeat, number> = {
  once: 1,
  daily: 30,
  weekly: 12,
  monthly: 12,
};

/** How many payments a schedule's next approval is for. */
export function paymentsToApprove(schedule: Schedule): number {
  const again = schedule.runs.filter(
    (run) => run.status === "needs_reapproval"
  ).length;
  const most = RUNS_PER_APPROVAL[schedule.repeat];
  return again ? Math.min(again, most) : most;
}

export function countOfPayments(count: number): string {
  return count === 1 ? "1 payment" : `${count} payments`;
}

/** Naira payments are asked for on the morning of their date. */
export const BANK_REMINDER_MINUTES = 8 * 60;

/** "Sat 19 Dec" */
export function dayLabel(iso: string | Date): string {
  const date = typeof iso === "string" ? new Date(iso) : iso;
  return date.toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

/** What the payments still to come pay to open the recipient's account. */
export function openingFeeOf(
  runs: readonly { openingFeeRaw?: string | null }[]
): bigint {
  return runs.reduce((sum, run) => sum + BigInt(run.openingFeeRaw ?? "0"), 0n);
}
