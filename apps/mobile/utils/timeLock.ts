import { z } from "zod";

/** Mirrors the waits and amounts the backend accepts. */
export const LOCK_DELAYS = [3_600, 21_600, 86_400] as const;
export const LOCK_AMOUNTS = [0, 100, 500, 1_000] as const;

/** The wait offered on a large send when no time lock decides it. */
export const OFFERED_DELAY = 86_400;

const TimeLockSchema = z.object({
  fromUsd: z.number(),
  delaySeconds: z.number(),
});
export type TimeLock = z.infer<typeof TimeLockSchema>;

export const TimeLockStateSchema = z.object({
  lock: TimeLockSchema.nullable(),
  /** A weaker setting that has not taken effect. A null lock turns it off. */
  pending: z
    .object({ lock: TimeLockSchema.nullable(), at: z.string() })
    .nullable(),
});
export type TimeLockState = z.infer<typeof TimeLockStateSchema>;

export const TimeLockAllowanceSchema = z.object({
  delaySeconds: z.number(),
  /** A send worth this much or more has to wait. */
  leftUsd: z.number(),
});
export type TimeLockAllowance = z.infer<typeof TimeLockAllowanceSchema>;

/**
 * How long the time lock makes a send wait, or null when it can go now.
 * `usd` is null when the token has no price, which waits.
 */
export function requiredWait(
  allowance: TimeLockAllowance | null,
  usd: number | null
): number | null {
  if (!allowance) return null;
  return usd === null || usd >= allowance.leftUsd
    ? allowance.delaySeconds
    : null;
}

/** "1 hour", "24 hours" */
export function waitLabel(seconds: number): string {
  const hours = seconds / 3_600;
  return `${hours} ${hours === 1 ? "hour" : "hours"}`;
}

export function lockAmountLabel(fromUsd: number): string {
  return fromUsd === 0
    ? "Every payment"
    : `$${fromUsd.toLocaleString("en-US")} or more`;
}
