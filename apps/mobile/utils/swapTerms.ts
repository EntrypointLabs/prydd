import { PLUS_SWAP_FEE_BPS, SWAP_FEE_BPS, swapFee } from "@prydd/smart-account";

import type { SwapQuoteResponse } from "@/utils/apiClient";
import type { SwapQuote } from "@/utils/swap";

/**
 * Where the swap fee is paid. Held on the device so a quote cannot send it
 * anywhere else: the signed swap is checked against this, not against the
 * address the backend names.
 */
export const PRYDD_FEE_WALLET = "7i4dwLUBPuNsetEqvfoNgpfgaiJa7X1adBAZZNG7can7";

/** A fee rate as it is told to the Consumer, such as "0.5%". */
export function feeRateLabel(bps: bigint): string {
  return `${Number(bps) / 100}%`;
}

/**
 * The most a swap may settle short of its quote. Held on the device so a
 * quote cannot loosen it: the floor is the only thing standing between the
 * price shown and whatever the venue pays out.
 */
export const MAX_SLIPPAGE_BPS = 100;

/**
 * How far past the amount asked for a quote sized to receive it may reach.
 * What it pays is the server's figure, so one sized well over what was asked
 * is refused instead of shown.
 */
export const MAX_OVERSHOOT_BPS = 200n;

/** Exactly one of `amountRaw` and `receiveRaw` is set. */
export interface SwapRequest {
  inputMint: string;
  outputMint: string;
  /** What to pay, to the smallest unit. */
  amountRaw?: string;
  /** What to receive at the very least, after the fee. */
  receiveRaw?: string;
  /** The fee was asked for, so a quote that charges one is expected. */
  fee?: boolean;
  /** A Plus member's rate was asked for too, so either rate is expected. */
  plusFee?: boolean;
}

/**
 * The quote for exactly what was asked, or null when the answer is for
 * anything else.
 *
 * What is paid, and in which assets, is what the Consumer typed and sees on
 * screen, and the signed transaction is later checked against the quote. So
 * those terms are taken from the request, never from the answer: a quote
 * that quietly named a larger amount would otherwise be approved under the
 * smaller one still showing.
 *
 * The least it can settle at is worked out here for the same reason. The
 * transaction is checked against the quoted amount and the shortfall, so the
 * floor shown has to be the one those two produce, not a figure sent
 * alongside them.
 *
 * Asked for an amount to receive, what is paid is the answer. It is shown
 * before anything is confirmed, and the quote is refused unless its floor
 * covers the amount asked for and does not run far past it.
 */
export function bindSwapQuote(
  request: SwapRequest,
  quoted: SwapQuoteResponse
): SwapQuote | null {
  if (
    quoted.inputMint !== request.inputMint ||
    quoted.outputMint !== request.outputMint ||
    (request.receiveRaw === undefined &&
      quoted.amountInRaw !== request.amountRaw) ||
    !/^[1-9]\d*$/.test(quoted.amountInRaw) ||
    quoted.slippageBps > MAX_SLIPPAGE_BPS ||
    !/^[1-9]\d*$/.test(quoted.amountOutRaw)
  ) {
    return null;
  }
  const floor =
    (BigInt(quoted.amountOutRaw) * BigInt(10_000 - quoted.slippageBps)) /
    10_000n;
  // The fee is worked out here too, and a quote that names any other figure,
  // or any other payee, is for a swap this phone will not sign. A member's
  // rate is only ever lower, so taking it on the server's word costs the
  // Consumer nothing.
  const rates = request.plusFee
    ? [SWAP_FEE_BPS, PLUS_SWAP_FEE_BPS]
    : [SWAP_FEE_BPS];
  const rate =
    quoted.feeRaw === undefined
      ? null
      : (rates.find(
          (bps) => swapFee(floor, bps).toString() === quoted.feeRaw
        ) ?? null);
  const fee = rate === null ? 0n : swapFee(floor, rate);
  if (
    quoted.feeRaw !== undefined &&
    (!request.fee ||
      rate === null ||
      quoted.feeTo !== PRYDD_FEE_WALLET ||
      fee <= 0n)
  ) {
    return null;
  }
  if (request.receiveRaw !== undefined) {
    const asked = BigInt(request.receiveRaw);
    const sure = floor - fee;
    if (
      sure < asked ||
      sure > asked + (asked * MAX_OVERSHOOT_BPS) / 10_000n + 2n
    ) {
      return null;
    }
  }
  return {
    quoteId: quoted.quoteId,
    inputMint: request.inputMint,
    outputMint: request.outputMint,
    amountInRaw: quoted.amountInRaw,
    outAmountRaw: quoted.amountOutRaw,
    minOutAmountRaw: floor.toString(),
    feeRaw: fee.toString(),
    feeLabel: feeRateLabel(rate ?? SWAP_FEE_BPS),
    receiveAmountRaw: (BigInt(quoted.amountOutRaw) - fee).toString(),
    minReceiveAmountRaw: (floor - fee).toString(),
    slippageBps: quoted.slippageBps,
    venue: quoted.venue,
    venues: quoted.venues ?? [],
    expiresAt: quoted.expiresAt,
  };
}
