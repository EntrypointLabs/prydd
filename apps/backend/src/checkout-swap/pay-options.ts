import type { PayableVerdict } from '../coingecko/payable-holding';

/** One asset as the Checkout popup lists it. Shape fixed by the popup contract. */
export interface PayOption {
  mint: string;
  label: string;
  iconUrl: string | null;
  verdict: PayableVerdict;
  reason: string | null;
  amountDisplay: string | null;
  /**
   * The same amount in base units. The popup sends it back as the most the
   * shopper agreed to sell, so a fresh quote cannot quietly take more.
   */
  amountRaw: string | null;
  holdingDisplay: string | null;
}

/** A listed option plus what the backend needs to pay from it. */
export interface RankedOption extends Omit<PayOption, 'amountRaw'> {
  holdingUsd: number | null;
  decimals: number;
  holdingRaw: bigint;
  /** What the order takes, buffer included. Set only when payable. */
  amountNeededRaw?: bigint;
  usdPrice?: number;
  symbol: string;
}

const REASONS: Record<Exclude<PayableVerdict, 'payable'>, string> = {
  not_enough: 'Not enough to cover this',
  thin_market: 'Not enough trading to cover this',
  unsafe: "Can't be used for payments",
  unpriced: 'No price available',
};

export function reasonFor(verdict: PayableVerdict): string | null {
  return verdict === 'payable' ? null : REASONS[verdict];
}

const USD = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** "$212.40". Anything above zero but under a cent shows as "<$0.01". */
export function formatUsd(value: number): string {
  if (value > 0 && value < 0.01) return '<$0.01';
  return USD.format(value);
}

const COMPACT_STEPS: [number, string][] = [
  [1e12, 'T'],
  [1e9, 'B'],
  [1e6, 'M'],
  [1e3, 'K'],
];

/**
 * A token amount the way a shopper reads it: "1.55M BONK", "12.5 JUP",
 * "0.04213 SOL". Large amounts are compacted; small ones keep four
 * significant figures so a price that matters is never rounded to zero.
 */
export function formatTokenAmount(
  raw: bigint,
  decimals: number,
  symbol: string,
): string {
  const value = Number(raw) / 10 ** decimals;
  return `${compact(value)} ${symbol}`.trim();
}

function compact(value: number): string {
  if (value === 0) return '0';
  for (const [step, suffix] of COMPACT_STEPS) {
    if (value >= step) return `${trim((value / step).toFixed(2))}${suffix}`;
  }
  if (value >= 1) return trim(value.toFixed(2));
  return trim(value.toPrecision(4));
}

function trim(fixed: string): string {
  return fixed.includes('.') ? fixed.replace(/\.?0+$/, '') : fixed;
}

/**
 * Payable first, Dollars ahead of any token, then by what each holding is
 * worth. Anything without a price goes last: there is nothing to sort it by.
 */
export function rankOptions(
  options: RankedOption[],
  usdcMint: string,
): RankedOption[] {
  const tier = (o: RankedOption) =>
    o.verdict === 'payable' ? 0 : o.verdict === 'unpriced' ? 2 : 1;
  return [...options].sort(
    (a, b) =>
      tier(a) - tier(b) ||
      Number(b.mint === usdcMint) - Number(a.mint === usdcMint) ||
      (b.holdingUsd ?? 0) - (a.holdingUsd ?? 0),
  );
}

export function toPayOption(option: RankedOption): PayOption {
  return {
    mint: option.mint,
    label: option.label,
    iconUrl: option.iconUrl,
    verdict: option.verdict,
    reason: option.reason,
    amountDisplay: option.amountDisplay,
    amountRaw: option.amountNeededRaw?.toString() ?? null,
    holdingDisplay: option.holdingDisplay,
  };
}
