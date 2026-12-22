import { z } from "zod";

export const PlusStatusSchema = z.object({
  member: z.boolean(),
  spentUsd: z.number(),
  thresholdUsd: z.number(),
  memberSince: z.string().nullable(),
});
export type PlusStatus = z.infer<typeof PlusStatusSchema>;

export const PLUS_QUERY_KEY = ["plus"] as const;

/** What the server asks for; shown on its own when the standing cannot load. */
export const PLUS_THRESHOLD_USD = 100;

/** How far along the way to Plus, from 0 to 1. */
export function plusProgress(status: PlusStatus): number {
  if (status.member) return 1;
  return Math.min(1, Math.max(0, status.spentUsd / status.thresholdUsd));
}

export function plusRemainingUsd(status: PlusStatus): number {
  return Math.max(0, status.thresholdUsd - status.spentUsd);
}

export function formatUsd(amount: number): string {
  return amount.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

export function formatMemberSince(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

/** As a card writes a date: "Dec 2026". */
export function formatMemberMonth(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", {
    month: "short",
    year: "numeric",
  });
}
