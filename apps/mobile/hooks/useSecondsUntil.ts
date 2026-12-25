import { useCallback, useSyncExternalStore } from "react";

const TICK_MS = 250;

function subscribe(onTick: () => void) {
  const timer = setInterval(onTick, TICK_MS);
  return () => clearInterval(timer);
}

/** Whole seconds left until `at`, down to 0. Renders once a second. */
export function useSecondsUntil(at: number): number {
  const left = useCallback(
    () => Math.max(0, Math.ceil((at - Date.now()) / 1000)),
    [at]
  );
  return useSyncExternalStore(subscribe, left);
}
