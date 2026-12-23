import { useCallback, useSyncExternalStore } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";

/**
 * Help the Consumer is pointed towards until they have opened it once on this
 * install. Neither opens by itself: an interruption nobody asked for is worse
 * than help that has to be found.
 */
export type GuideId = "earn" | "home-tour" | `wrapped-${number}`;

const key = (id: GuideId) => `guide.seen.${id}`;
const known = new Map<GuideId, boolean>();
const reading = new Set<GuideId>();
const listeners = new Set<() => void>();

function changed() {
  listeners.forEach((listener) => listener());
}

export async function guideSeen(id: GuideId): Promise<boolean> {
  return (await AsyncStorage.getItem(key(id))) === "1";
}

export async function markGuideSeen(id: GuideId): Promise<void> {
  await AsyncStorage.setItem(key(id), "1");
  known.set(id, true);
  changed();
}

function read(id: GuideId) {
  if (known.has(id) || reading.has(id)) return;
  reading.add(id);
  void guideSeen(id)
    .then((value) => {
      if (!known.has(id)) known.set(id, value);
      changed();
    })
    .catch(() => undefined)
    .finally(() => reading.delete(id));
}

/**
 * Whether a guide has been opened on this install. Null until storage has
 * been read, so nothing points at a guide before it is known to be unseen.
 */
export function useGuideSeen(id: GuideId): boolean | null {
  const subscribe = useCallback(
    (listener: () => void) => {
      listeners.add(listener);
      read(id);
      return () => {
        listeners.delete(listener);
      };
    },
    [id]
  );
  return useSyncExternalStore(subscribe, () => known.get(id) ?? null);
}
