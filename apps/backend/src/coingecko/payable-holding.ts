import type { OnchainTokenInfo, OnchainTokenPrice } from './coingecko.client';

/**
 * An order may take at most this share of a token's total pool liquidity.
 * Above it, selling the token moves its own price enough that the estimate
 * shown to the shopper stops being true.
 */
export const MAX_SHARE_OF_LIQUIDITY = 0.02;

/**
 * Extra the shopper must hold above the order's value, so a price tick
 * between the estimate and the swap cannot leave the payment short.
 */
export const PRICE_BUFFER = 0.03;

/** Ten wallets owning more than this share of supply can crash the price at will. */
export const MAX_TOP10_HOLDER_PERCENT = 90;

const DAY_SECONDS = 24 * 60 * 60;

export type PayableVerdict =
  | 'payable'
  | 'not_enough'
  | 'thin_market'
  | 'unsafe'
  | 'unpriced';

export type UnsafeReason =
  | 'honeypot'
  | 'freezable'
  | 'concentrated'
  | 'unchecked';

export interface HoldingInput {
  mint: string;
  /** Raw on-chain amount, in the token's smallest unit. */
  amountRaw: bigint;
  decimals: number;
}

export interface PayableAssessment {
  mint: string;
  verdict: PayableVerdict;
  unsafeReason?: UnsafeReason;
  /** What the whole holding is worth now, in USD. */
  holdingUsd: number | null;
  /**
   * How much of the token the order needs, buffer included, in raw units.
   * Present only when the verdict is payable.
   */
  amountNeededRaw?: bigint;
}

/**
 * Decides whether one holding can pay an order of `orderUsd`, and how much of
 * it the order would use.
 *
 * Safety is checked before size on purpose: a shopper who holds plenty of a
 * token nobody can sell should hear "this one can't be used", not "you need
 * more of it".
 */
export function assessHolding(
  holding: HoldingInput,
  orderUsd: number,
  price: OnchainTokenPrice | undefined,
  info: OnchainTokenInfo | null,
  nowSeconds: number,
): PayableAssessment {
  const base = { mint: holding.mint };

  if (!price) return { ...base, verdict: 'unpriced', holdingUsd: null };

  const holdingUsd =
    (Number(holding.amountRaw) / 10 ** holding.decimals) * price.usdPrice;

  const unsafeReason = unsafeReasonFor(info);
  if (unsafeReason) {
    return { ...base, verdict: 'unsafe', unsafeReason, holdingUsd };
  }

  const tradedRecently =
    price.lastTradeAt !== null && nowSeconds - price.lastTradeAt < DAY_SECONDS;
  const liquidity = price.totalReserveUsd ?? 0;
  if (!tradedRecently || orderUsd > liquidity * MAX_SHARE_OF_LIQUIDITY) {
    return { ...base, verdict: 'thin_market', holdingUsd };
  }

  const usdWithBuffer = orderUsd * (1 + PRICE_BUFFER);
  if (holdingUsd < usdWithBuffer) {
    return { ...base, verdict: 'not_enough', holdingUsd };
  }

  const amountNeededRaw = ceilRaw(
    usdWithBuffer / price.usdPrice,
    holding.decimals,
  );
  return {
    ...base,
    verdict: 'payable',
    holdingUsd,
    amountNeededRaw:
      amountNeededRaw > holding.amountRaw ? holding.amountRaw : amountNeededRaw,
  };
}

function unsafeReasonFor(info: OnchainTokenInfo | null): UnsafeReason | null {
  // No safety data is not a clean result: a token that could not be checked
  // cannot pay.
  if (!info) return 'unchecked';
  if (info.honeypot === true) return 'honeypot';
  if (info.freezable) return 'freezable';
  if (
    info.top10HolderPercent !== null &&
    info.top10HolderPercent > MAX_TOP10_HOLDER_PERCENT
  ) {
    return 'concentrated';
  }
  return null;
}

/** Whole tokens to raw units, rounded up so the order is never short. */
function ceilRaw(wholeTokens: number, decimals: number): bigint {
  const fixed = wholeTokens.toFixed(decimals);
  const [whole, fraction = ''] = fixed.split('.');
  const raw = BigInt(whole + fraction.padEnd(decimals, '0'));
  const exact = Number(fixed) >= wholeTokens;
  return exact ? raw : raw + 1n;
}
