import { PLUS_THRESHOLD_USD, plusStatus } from './plus';

const at = (day: number) => new Date(Date.UTC(2026, 11, day));

describe('plusStatus', () => {
  it('is not a member before any spending', () => {
    expect(plusStatus([])).toEqual({
      member: false,
      spentUsd: 0,
      thresholdUsd: PLUS_THRESHOLD_USD,
      memberSince: null,
    });
  });

  it('counts spending short of the threshold', () => {
    const status = plusStatus([
      { usd: 20.1, at: at(1) },
      { usd: 17.2, at: at(2) },
    ]);
    expect(status.member).toBe(false);
    expect(status.spentUsd).toBe(37.3);
  });

  it('joins on the spend that reaches exactly $100', () => {
    const status = plusStatus([
      { usd: 60, at: at(1) },
      { usd: 40, at: at(3) },
    ]);
    expect(status.member).toBe(true);
    expect(status.memberSince).toBe(at(3).toISOString());
  });

  it('dates membership by when the spends happened, not the order given', () => {
    const status = plusStatus([
      { usd: 5, at: at(9) },
      { usd: 70, at: at(2) },
      { usd: 50, at: at(4) },
    ]);
    expect(status.memberSince).toBe(at(4).toISOString());
    expect(status.spentUsd).toBe(125);
  });

  it('adds cents without drifting', () => {
    const spends = Array.from({ length: 1000 }, (_, i) => ({
      usd: 0.1,
      at: at(1 + (i % 20)),
    }));
    const status = plusStatus(spends);
    expect(status.spentUsd).toBe(100);
    expect(status.member).toBe(true);
  });

  it('lets sub-cent spends add up instead of rounding each away', () => {
    const spends = Array.from({ length: 25_000 }, () => ({
      usd: 0.004,
      at: at(1),
    }));
    const status = plusStatus(spends);
    expect(status.spentUsd).toBe(100);
    expect(status.member).toBe(true);
  });

  it('rounds a half cent up on the total, as the database does', () => {
    const status = plusStatus([
      { usd: 99.99, at: at(1) },
      { usd: 0.005, at: at(2) },
    ]);
    expect(status.spentUsd).toBe(100);
    expect(status.member).toBe(true);
  });

  it('ignores values that are not a positive amount', () => {
    const status = plusStatus([
      { usd: Number.NaN, at: at(1) },
      { usd: -50, at: at(2) },
      { usd: 0, at: at(3) },
      { usd: 99.99, at: at(4) },
    ]);
    expect(status.member).toBe(false);
    expect(status.spentUsd).toBe(99.99);
  });
});
