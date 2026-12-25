import type {
  TimeLock,
  TimeLockAllowance,
  TimeLockState,
} from "@/utils/timeLock";

/** On from the start, and long enough to look around before a send leaves. */
export const SEED_LOCK: TimeLock = { fromUsd: 500, delaySeconds: 3600 };

let state: TimeLockState = { lock: SEED_LOCK, pending: null };

export function seedTimeLock(): TimeLockState {
  return state;
}

export function seedTimeLockAllowance(): TimeLockAllowance | null {
  return state.lock
    ? { delaySeconds: state.lock.delaySeconds, leftUsd: state.lock.fromUsd }
    : null;
}

/** Follows the backend's rule: tighter now, weaker in a day. */
export function seedSetTimeLock(next: TimeLock | null | "keep"): TimeLockState {
  const { lock } = state;
  if (next === "keep") state = { lock, pending: null };
  else if (
    !lock ||
    (next &&
      next.fromUsd <= lock.fromUsd &&
      next.delaySeconds >= lock.delaySeconds)
  )
    state = { lock: next, pending: null };
  else
    state = {
      lock,
      pending: {
        lock: next,
        at: new Date(Date.now() + 86_400_000).toISOString(),
      },
    };
  return state;
}
