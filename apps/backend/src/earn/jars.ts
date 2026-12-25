import { sharesValue, type EarnExchangeRate } from '@prydd/smart-account';

/** Jars lend USDC on one product, so a Jar never needs a provider choice. */
export const JAR_PROVIDER = 'jupiter' as const;

export const JAR_ARTS = [
  'rent',
  'travel',
  'rainy-day',
  'home',
  'car',
  'education',
  'wedding',
  'gift',
  'health',
  'business',
] as const;
export type JarArt = (typeof JAR_ARTS)[number];

/** The share of the amount taken out early that is charged on top of its interest. */
export const EARLY_BREAK_RATE_BPS = 100n;

export interface JarMove {
  action: 'deposit' | 'redeem';
  status: 'pending' | 'confirmed' | 'failed';
  /** The vault's change in USDC: negative on a deposit. */
  cashDeltaRaw: string | null;
  /** The vault's change in receipt shares: negative on a redemption. */
  shareDeltaRaw: string | null;
  /** Shares a redemption takes, from its quote, before it confirms. */
  inputAmountRaw?: string | null;
  confirmedAt: Date | null;
  /** The chain slot it landed in, since several can share a second. */
  slot?: number | null;
  createdAt: Date;
}

export interface JarHoldings {
  /** Shares from confirmed moves: what the Jar owns. */
  shares: bigint;
  /** Owned shares less those a pending redemption is already taking. */
  available: bigint;
  /** What was put in, less the part of it that has been taken out. */
  principal: bigint;
}

/**
 * A Jar's shares and principal, replayed in order. Principal leaves at average
 * cost: taking out a third of the shares takes out a third of the principal,
 * so the interest left in the Jar stays the interest it earned.
 */
export function jarHoldings(moves: JarMove[]): JarHoldings {
  const confirmed = moves
    .filter((m) => m.status === 'confirmed')
    .sort(
      (a, b) =>
        (a.confirmedAt ?? a.createdAt).getTime() -
          (b.confirmedAt ?? b.createdAt).getTime() ||
        (a.slot ?? 0) - (b.slot ?? 0),
    );
  let shares = 0n,
    principal = 0n;
  for (const move of confirmed) {
    const shareDelta = BigInt(move.shareDeltaRaw ?? '0');
    const cashDelta = BigInt(move.cashDeltaRaw ?? '0');
    if (move.action === 'deposit') {
      principal += -cashDelta;
    } else if (shares > 0n) {
      principal -= (principal * -shareDelta) / shares;
    }
    shares += shareDelta;
  }
  if (shares < 0n) shares = 0n;
  if (principal < 0n || shares === 0n) principal = 0n;
  const reserved = moves
    .filter((m) => m.status === 'pending' && m.action === 'redeem')
    .reduce((n, m) => n + BigInt(m.inputAmountRaw ?? '0'), 0n);
  const available = shares > reserved ? shares - reserved : 0n;
  return { shares, available, principal };
}

export interface EarnMove extends JarMove {
  /** Null for plain Earn. */
  jarId: string | null;
  /** Shares a deposit should buy, from its quote, before it confirms. */
  expectedOutRaw?: string | null;
}

/**
 * The shares a redemption may take right now from `held`, the vault's whole
 * balance: what its Jar owns, or for plain Earn what no Jar owns. Shares any
 * unconfirmed redemption is taking are spoken for, and so are those an
 * unconfirmed Jar deposit is buying, since they may be in `held` already.
 */
export function redeemableShares(
  moves: EarnMove[],
  jarId: string | null,
  held: bigint,
): bigint {
  const sum = (rows: EarnMove[], amount: (m: EarnMove) => string | null) =>
    rows.reduce((n, m) => n + BigInt(amount(m) ?? '0'), 0n);
  const pending = moves.filter((m) => m.status === 'pending');
  if (jarId) {
    const own = jarHoldings(moves.filter((m) => m.jarId === jarId)).available;
    return own < held ? own : held;
  }
  const jars = moves.filter((m) => m.jarId !== null);
  const taken =
    sum(
      jars.filter((m) => m.status === 'confirmed'),
      (m) => m.shareDeltaRaw,
    ) +
    sum(
      pending.filter((m) => m.jarId !== null && m.action === 'deposit'),
      (m) => m.expectedOutRaw ?? null,
    ) +
    sum(
      pending.filter((m) => m.jarId === null && m.action === 'redeem'),
      (m) => m.inputAmountRaw ?? null,
    );
  return held > taken ? held - taken : 0n;
}

/**
 * A withdrawal that was still unconfirmed in the ledger when the balance was
 * read may not be in that balance, even if it has confirmed since. It keeps
 * its shares until a balance read after it confirmed.
 */
export function asOfBalance<T extends EarnMove & { signature: string }>(
  moves: T[],
  settledBefore: ReadonlySet<string>,
): T[] {
  return moves.map((m) =>
    m.action === 'redeem' &&
    m.status === 'confirmed' &&
    !settledBefore.has(m.signature)
      ? { ...m, status: 'pending' as const }
      : m,
  );
}

export function jarValue(holdings: JarHoldings, price: EarnExchangeRate) {
  return sharesValue(holdings.shares, price);
}

/** Interest only, never negative: a dip below principal earns nothing. */
export function jarEarned(holdings: JarHoldings, price: EarnExchangeRate) {
  const value = jarValue(holdings, price);
  return value > holdings.principal ? value - holdings.principal : 0n;
}

/**
 * The charge for taking `amount` out of a Jar before its date: the interest
 * that part of the Jar earned, plus 1% of it. Rounded up, so it is never a
 * fraction of a cent short.
 */
export function earlyBreakCharge(
  amount: bigint,
  holdings: JarHoldings,
  price: EarnExchangeRate,
): bigint {
  const value = jarValue(holdings, price);
  if (amount <= 0n || value <= 0n) return 0n;
  const earned = jarEarned(holdings, price);
  const ceilDiv = (n: bigint, d: bigint) => (n + d - 1n) / d;
  return (
    ceilDiv(earned * amount, value) +
    ceilDiv(amount * EARLY_BREAK_RATE_BPS, 10_000n)
  );
}

/** Whether `keepUntil` (a UTC day) is still ahead of `now`. */
export function keptUntilAfter(keepUntil: string | null, now: Date): boolean {
  return !!keepUntil && keepUntil > now.toISOString().slice(0, 10);
}
