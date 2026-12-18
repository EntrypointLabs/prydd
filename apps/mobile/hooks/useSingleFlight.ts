import { useCallback, useRef } from "react";

/**
 * Runs an async action at most once at a time.
 *
 * A `busy` flag in state is not enough on a money button: two taps in the
 * same frame both read it before React re-renders, so both start. The ref is
 * set before anything awaits, so the second tap sees it.
 */
export function useSingleFlight() {
  const running = useRef(false);
  return useCallback(async (action: () => Promise<void>): Promise<void> => {
    if (running.current) return;
    running.current = true;
    try {
      await action();
    } finally {
      running.current = false;
    }
  }, []);
}
