/** Lifetime spending, in dollars, after which a Consumer is on Prydd Plus. */
export const PLUS_THRESHOLD_USD = 100;

/** One outgoing transaction, valued in dollars when it confirmed. */
export interface PlusSpend {
  usd: number;
  at: Date;
}

export interface PlusStatus {
  member: boolean;
  /** Everything spent so far, to the cent. Keeps counting past the threshold. */
  spentUsd: number;
  thresholdUsd: number;
  /** When the spend that crossed the threshold confirmed. */
  memberSince: string | null;
}

/**
 * Membership is read off the spending history rather than stored, so it can
 * never disagree with it. History only grows, which is what makes Plus
 * permanent once reached.
 */
export function plusStatus(spends: readonly PlusSpend[]): PlusStatus {
  const ordered = [...spends].sort((a, b) => a.at.getTime() - b.at.getTime());
  let cents = 0;
  let memberSince: Date | null = null;
  for (const spend of ordered) {
    if (!Number.isFinite(spend.usd) || spend.usd <= 0) continue;
    cents += Math.round(spend.usd * 100);
    if (!memberSince && cents >= PLUS_THRESHOLD_USD * 100) {
      memberSince = spend.at;
    }
  }
  return {
    member: memberSince !== null,
    spentUsd: cents / 100,
    thresholdUsd: PLUS_THRESHOLD_USD,
    memberSince: memberSince?.toISOString() ?? null,
  };
}
