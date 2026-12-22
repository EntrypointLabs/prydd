import * as Crypto from "expo-crypto";

import type { ScheduleDraft } from "@/utils/scheduled";

let started: { id: string; draft: ScheduleDraft } | null = null;

/**
 * Hands a draft to the page that reviews it, by an id only this run of the app
 * knows. The draft never travels in the route: a link could then open a review
 * showing one amount and approving another.
 */
export function startDraft(draft: ScheduleDraft): string {
  started = { id: Crypto.randomUUID(), draft };
  return started.id;
}

export function takeDraft(id: string | undefined): ScheduleDraft | null {
  return started && started.id === id ? started.draft : null;
}
