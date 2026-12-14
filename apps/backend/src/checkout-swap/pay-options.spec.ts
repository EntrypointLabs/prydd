import {
  formatTokenAmount,
  formatUsd,
  rankOptions,
  reasonFor,
  type RankedOption,
} from './pay-options';

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

function option(over: Partial<RankedOption>): RankedOption {
  return {
    mint: 'Mint1111',
    label: 'Token',
    symbol: 'TKN',
    iconUrl: null,
    verdict: 'payable',
    reason: null,
    amountDisplay: null,
    holdingDisplay: null,
    holdingUsd: 0,
    decimals: 6,
    holdingRaw: 0n,
    ...over,
  };
}

describe('formatTokenAmount', () => {
  it.each([
    [1_550_000_00000n, 5, 'BONK', '1.55M BONK'],
    [12_500_000n, 6, 'JUP', '12.5 JUP'],
    [42_130_000n, 9, 'SOL', '0.04213 SOL'],
    [2_000_000_000n, 6, 'WIF', '2K WIF'],
    [3_400_000_000_000_000n, 6, 'PEPE', '3.4B PEPE'],
    [0n, 6, 'X', '0 X'],
  ])('%s at %s decimals reads %s', (raw, decimals, symbol, expected) => {
    expect(formatTokenAmount(raw, decimals, symbol)).toBe(expected);
  });
});

describe('formatUsd', () => {
  it('shows cents and grouping', () => {
    expect(formatUsd(212.4)).toBe('$212.40');
    expect(formatUsd(1234.5)).toBe('$1,234.50');
  });

  it('never rounds a real holding down to nothing', () => {
    expect(formatUsd(0.001)).toBe('<$0.01');
    expect(formatUsd(0)).toBe('$0.00');
  });
});

describe('reasonFor', () => {
  it('words every greyed verdict plainly', () => {
    expect(reasonFor('payable')).toBeNull();
    expect(reasonFor('not_enough')).toBe('Not enough to cover this');
    expect(reasonFor('thin_market')).toBe('Not enough trading to cover this');
    expect(reasonFor('unsafe')).toBe("Can't be used for payments");
    expect(reasonFor('unpriced')).toBe('No price available');
  });
});

describe('rankOptions', () => {
  it('puts payable first, Dollars ahead of tokens, then by value, unpriced last', () => {
    const ranked = rankOptions(
      [
        option({ mint: 'unpriced', verdict: 'unpriced', holdingUsd: null }),
        option({ mint: 'small', verdict: 'payable', holdingUsd: 20 }),
        option({ mint: 'greyed', verdict: 'thin_market', holdingUsd: 900 }),
        option({ mint: USDC, verdict: 'payable', holdingUsd: 15 }),
        option({ mint: 'big', verdict: 'payable', holdingUsd: 500 }),
      ],
      USDC,
    );
    expect(ranked.map((o) => o.mint)).toEqual([
      USDC,
      'big',
      'small',
      'greyed',
      'unpriced',
    ]);
  });
});
