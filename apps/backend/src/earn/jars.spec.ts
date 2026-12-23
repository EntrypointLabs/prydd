import {
  earlyBreakCharge,
  jarEarned,
  jarHoldings,
  jarValue,
  keptUntilAfter,
  type JarMove,
} from './jars';

const at = (n: number) => new Date(Date.UTC(2026, 0, n));
const deposit = (cash: bigint, shares: bigint, day: number): JarMove => ({
  action: 'deposit',
  status: 'confirmed',
  cashDeltaRaw: (-cash).toString(),
  shareDeltaRaw: shares.toString(),
  confirmedAt: at(day),
  createdAt: at(day),
});
const redeem = (cash: bigint, shares: bigint, day: number): JarMove => ({
  action: 'redeem',
  status: 'confirmed',
  cashDeltaRaw: cash.toString(),
  shareDeltaRaw: (-shares).toString(),
  confirmedAt: at(day),
  createdAt: at(day),
});
/** One share worth 1.1 USDC. */
const price = { numerator: 11n, denominator: 10n };

describe('jarHoldings', () => {
  it('counts only confirmed shares and the principal behind them', () => {
    const h = jarHoldings([
      deposit(100_000_000n, 100_000_000n, 1),
      { ...deposit(50_000_000n, 50_000_000n, 2), status: 'failed' },
      {
        ...deposit(50_000_000n, 0n, 3),
        status: 'pending',
        shareDeltaRaw: null,
      },
    ]);
    expect(h).toEqual({
      shares: 100_000_000n,
      available: 100_000_000n,
      principal: 100_000_000n,
    });
    expect(jarValue(h, price)).toBe(110_000_000n);
    expect(jarEarned(h, price)).toBe(10_000_000n);
  });

  it('takes principal out at average cost, leaving the interest earned', () => {
    const h = jarHoldings([
      deposit(100_000_000n, 100_000_000n, 1),
      redeem(55_000_000n, 50_000_000n, 2),
    ]);
    expect(h.shares).toBe(50_000_000n);
    expect(h.principal).toBe(50_000_000n);
    expect(jarEarned(h, price)).toBe(5_000_000n);
  });

  it('replays moves from the same second in the order they landed', () => {
    const added = { ...deposit(110_000_000n, 100_000_000n, 2), slot: 12 };
    const taken = { ...redeem(55_000_000n, 50_000_000n, 2), slot: 11 };
    const h = jarHoldings([
      deposit(100_000_000n, 100_000_000n, 1),
      added,
      taken,
    ]);
    expect(h.principal).toBe(160_000_000n);
  });

  it('holds back shares a pending redemption is already taking', () => {
    const h = jarHoldings([
      deposit(100_000_000n, 100_000_000n, 1),
      {
        action: 'redeem',
        status: 'pending',
        cashDeltaRaw: null,
        shareDeltaRaw: null,
        inputAmountRaw: '30000000',
        confirmedAt: null,
        createdAt: at(2),
      },
    ]);
    expect(h.shares).toBe(100_000_000n);
    expect(h.available).toBe(70_000_000n);
  });

  it('forgets the principal once the Jar is emptied', () => {
    const h = jarHoldings([
      deposit(100_000_000n, 100_000_000n, 1),
      redeem(110_000_000n, 100_000_000n, 2),
    ]);
    expect(h).toEqual({ shares: 0n, available: 0n, principal: 0n });
  });
});

describe('earlyBreakCharge', () => {
  const h = jarHoldings([deposit(100_000_000n, 100_000_000n, 1)]);

  it('is the interest on the part taken out plus 1% of it', () => {
    // $55 of a $110 Jar that earned $10: half the interest, $5, plus $0.55.
    expect(earlyBreakCharge(55_000_000n, h, price)).toBe(5_550_000n);
  });

  it('is 1% alone when the Jar earned nothing', () => {
    expect(
      earlyBreakCharge(50_000_000n, h, { numerator: 1n, denominator: 1n }),
    ).toBe(500_000n);
  });

  it('rounds up rather than charging a fraction short', () => {
    expect(earlyBreakCharge(1n, h, price)).toBe(2n);
  });
});

describe('keptUntilAfter', () => {
  it('keeps a Jar through the day before its date and frees it on the day', () => {
    expect(keptUntilAfter('2026-03-01', new Date('2026-02-28T23:59:00Z'))).toBe(
      true,
    );
    expect(keptUntilAfter('2026-03-01', new Date('2026-03-01T00:00:00Z'))).toBe(
      false,
    );
    expect(keptUntilAfter(null, new Date())).toBe(false);
  });
});
