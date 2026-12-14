import type { OnchainTokenInfo, OnchainTokenPrice } from './coingecko.client';
import { assessHolding } from './payable-holding';

const NOW = 1_800_000_000;
const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';

const liquidPrice: OnchainTokenPrice = {
  usdPrice: 0.00002,
  totalReserveUsd: 5_000_000,
  volume24hUsd: 10_000_000,
  lastTradeAt: NOW - 60,
};

const cleanInfo: OnchainTokenInfo = {
  symbol: 'Bonk',
  name: 'Bonk',
  imageUrl: null,
  decimals: 5,
  freezable: false,
  mintable: false,
  honeypot: false,
  top10HolderPercent: 30,
  holderCount: 900_000,
  verified: true,
};

// 10,000,000 BONK at $0.00002 is $200.
const holding = { mint: BONK, amountRaw: 10_000_000n * 10n ** 5n, decimals: 5 };

describe('assessHolding', () => {
  it('pays when liquid, safe and large enough, with a buffer on the amount', () => {
    const result = assessHolding(holding, 30, liquidPrice, cleanInfo, NOW);

    expect(result.verdict).toBe('payable');
    expect(result.holdingUsd).toBeCloseTo(200);
    // $30 plus 3% at $0.00002 is 1,545,000 BONK.
    expect(result.amountNeededRaw).toBe(1_545_000n * 10n ** 5n);
  });

  it('says not enough when the holding cannot cover the order plus buffer', () => {
    const result = assessHolding(holding, 199, liquidPrice, cleanInfo, NOW);
    expect(result.verdict).toBe('not_enough');
  });

  it('marks an order too large for the pools as a thin market', () => {
    const shallow = { ...liquidPrice, totalReserveUsd: 1_000 };
    const result = assessHolding(holding, 30, shallow, cleanInfo, NOW);
    expect(result.verdict).toBe('thin_market');
  });

  it('marks a token with no trade in a day as a thin market', () => {
    const stale = { ...liquidPrice, lastTradeAt: NOW - 2 * 24 * 60 * 60 };
    expect(assessHolding(holding, 30, stale, cleanInfo, NOW).verdict).toBe(
      'thin_market',
    );
  });

  it.each([
    [{ honeypot: true }, 'honeypot'],
    [{ freezable: true }, 'freezable'],
    [{ top10HolderPercent: 95 }, 'concentrated'],
  ] as const)('refuses an unsafe token %o', (patch, reason) => {
    const result = assessHolding(
      holding,
      30,
      liquidPrice,
      { ...cleanInfo, ...patch },
      NOW,
    );
    expect(result).toMatchObject({ verdict: 'unsafe', unsafeReason: reason });
  });

  it('checks safety before size', () => {
    const result = assessHolding(
      holding,
      10_000,
      liquidPrice,
      { ...cleanInfo, honeypot: true },
      NOW,
    );
    expect(result.verdict).toBe('unsafe');
  });

  it('refuses a token whose safety could not be checked', () => {
    expect(assessHolding(holding, 30, liquidPrice, null, NOW)).toMatchObject({
      verdict: 'unsafe',
      unsafeReason: 'unchecked',
    });
  });

  it('reports an unpriced token rather than guessing', () => {
    expect(assessHolding(holding, 30, undefined, cleanInfo, NOW)).toEqual({
      mint: BONK,
      verdict: 'unpriced',
      holdingUsd: null,
    });
  });

  it('never asks for more than the holding', () => {
    // $200 holding, $194 order: buffered need is $199.82, inside the holding.
    const result = assessHolding(holding, 194, liquidPrice, cleanInfo, NOW);
    expect(result.verdict).toBe('payable');
    expect(result.amountNeededRaw! <= holding.amountRaw).toBe(true);
  });
});
