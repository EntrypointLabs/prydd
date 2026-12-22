import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useSyncExternalStore } from "react";

/*
 * Whether this person has seen Plus unlock on this install. Kept per user, so
 * a second Account signing in on the same phone still gets its own moment.
 */
const seenKey = (userId: string) => `plus.unlocked.seen.${userId}`;
const known = new Map<string, boolean>();
const reading = new Set<string>();
const listeners = new Set<() => void>();

function changed() {
  listeners.forEach((listener) => listener());
}

function read(userId: string) {
  if (known.has(userId) || reading.has(userId)) return;
  reading.add(userId);
  void AsyncStorage.getItem(seenKey(userId))
    .then((value) => {
      if (!known.has(userId)) known.set(userId, value === "1");
      changed();
    })
    .catch(() => undefined)
    .finally(() => reading.delete(userId));
}

export async function markPlusUnlockSeen(userId: string): Promise<void> {
  known.set(userId, true);
  changed();
  await AsyncStorage.setItem(seenKey(userId), "1");
}

/** Null until storage has been read, so the moment never shows on a guess. */
export function usePlusUnlockSeen(userId: string | null): boolean | null {
  const subscribe = useCallback(
    (listener: () => void) => {
      listeners.add(listener);
      if (userId) read(userId);
      return () => {
        listeners.delete(listener);
      };
    },
    [userId]
  );
  return useSyncExternalStore(subscribe, () =>
    userId ? (known.get(userId) ?? null) : null
  );
}
