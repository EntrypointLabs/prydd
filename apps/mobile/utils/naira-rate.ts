const MICRO = 1_000_000n;

/** Kobo for one dollar, read off a quote for any amount; null if unusable. */
export function koboPerDollar(quote: {
  debit: { amountMinor: string };
  credit: { amountMinor: string };
}): bigint | null {
  const micro = BigInt(quote.debit.amountMinor);
  const kobo = BigInt(quote.credit.amountMinor);
  if (micro <= 0n || kobo <= 0n) return null;
  return (kobo * MICRO + micro / 2n) / micro;
}

export function koboToUsdcMinor(kobo: bigint, rate: bigint): bigint {
  return (kobo * MICRO + rate / 2n) / rate;
}

/** Cut to whole naira, so a balance never reads higher than it is. */
export function usdcMinorToKobo(micro: bigint, rate: bigint): bigint {
  return ((micro * rate) / MICRO / 100n) * 100n;
}
