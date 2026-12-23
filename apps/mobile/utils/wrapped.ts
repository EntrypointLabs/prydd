import type { ActivityEntry } from "@/utils/activity";
import { getUsdcMint } from "@/utils/cluster";
import { rampOutcome, shortBankName } from "@/utils/ramp";

/**
 * A Consumer's year on Prydd, counted from the same entries Activity shows,
 * so no figure here can disagree with their own history.
 */
export interface WrappedStats {
  year: number;
  /** Confirmed money movements, a swap or a Payment counting once. */
  transactions: number;
  /** Days of the year on which something moved. */
  activeDays: number;
  /** Movements per month, January first. */
  months: number[];
  /** The busiest month's index, or null in a year with nothing in it. */
  busiestMonth: number | null;
  /** Movements per day of the week, Monday first. */
  weekdays: number[];
  /** Movements between ten at night and five in the morning, local time. */
  night: number;
  /** Dollars out to someone else plus dollars in from someone else. */
  movedUsd: number;
  sent: {
    count: number;
    usd: number;
    /** Distinct wallets and bank accounts paid. */
    people: number;
    biggestUsd: number;
  };
  received: { count: number; usd: number };
  bank: {
    count: number;
    /** Whole naira paid out to banks. */
    naira: number;
    top: WrappedBank | null;
  };
  payments: {
    count: number;
    usd: number;
    merchants: number;
    top: WrappedMerchant | null;
  };
  swaps: { count: number; top: WrappedToken | null };
  earn: { deposits: number; depositedUsd: number };
  /** The first movement of the year, as an ISO time. */
  firstAt: string | null;
}

export interface WrappedBank {
  name: string;
  logoKey: string | null;
  count: number;
}

export interface WrappedMerchant {
  name: string;
  logoUrl: string | null;
  count: number;
  usd: number;
}

export interface WrappedToken {
  mint: string;
  symbol: string;
  name: string | null;
  iconUrl: string | null;
  count: number;
}

/** When Wrapped for a year is on offer: December, and January after it. */
export function wrappedYearOnOffer(now: Date): number | null {
  const month = now.getMonth();
  if (month === 11) return now.getFullYear();
  if (month === 0) return now.getFullYear() - 1;
  return null;
}

function entryTime(entry: ActivityEntry): Date {
  return new Date(entry.confirmedAt ?? entry.createdAt);
}

/** What an entry was worth in dollars when it happened, or null if unpriced. */
function entryUsd(entry: ActivityEntry): number | null {
  if (entry.usdValue != null) {
    const usd = Number(entry.usdValue);
    if (Number.isFinite(usd)) return usd;
  }
  if (entry.mint === getUsdcMint()) {
    return Number(entry.amountRaw) / 10 ** entry.decimals;
  }
  return null;
}

function mostCounted<T extends { count: number }>(
  items: Iterable<T>,
  tieBreak: (item: T) => number = () => 0
): T | null {
  let best: T | null = null;
  for (const item of items) {
    if (
      !best ||
      item.count > best.count ||
      (item.count === best.count && tieBreak(item) > tieBreak(best))
    ) {
      best = item;
    }
  }
  return best;
}

/**
 * The year's figures from Activity entries, which must already cover the
 * whole year. Only confirmed money counts: a pending or failed movement, a
 * fee leg, a refund and an account event are all left out.
 */
export function buildWrapped(
  entries: readonly ActivityEntry[],
  year: number
): WrappedStats {
  const usdc = getUsdcMint();
  const months = Array.from({ length: 12 }, () => 0);
  const weekdays = Array.from({ length: 7 }, () => 0);
  const days = new Set<string>();
  const people = new Set<string>();
  const banks = new Map<string, WrappedBank>();
  const merchants = new Map<string, WrappedMerchant>();
  const tokens = new Map<string, WrappedToken>();
  const seen = new Set<string>();

  const stats: WrappedStats = {
    year,
    transactions: 0,
    activeDays: 0,
    months,
    busiestMonth: null,
    weekdays,
    night: 0,
    movedUsd: 0,
    sent: { count: 0, usd: 0, people: 0, biggestUsd: 0 },
    received: { count: 0, usd: 0 },
    bank: { count: 0, naira: 0, top: null },
    payments: { count: 0, usd: 0, merchants: 0, top: null },
    swaps: { count: 0, top: null },
    earn: { deposits: 0, depositedUsd: 0 },
    firstAt: null,
  };

  for (const entry of entries) {
    if (entry.status !== "confirmed") continue;
    if (entry.kind !== "transfer" && entry.kind !== "payment") continue;
    if (entry.fee) continue;
    const at = entryTime(entry);
    if (at.getFullYear() !== year) continue;
    // A swap whose legs arrived without their summary is one row per leg.
    const once = entry.signature ?? entry.id;
    if (seen.has(once)) continue;
    seen.add(once);
    // Dollars that came back from a bank send that did not go through.
    if (entry.ramp?.refund) continue;
    // And the send itself: the dollars left, but the naira never arrived.
    const outcome = entry.ramp ? rampOutcome(entry.ramp, entry.status) : null;
    if (
      outcome === "failed" ||
      outcome === "refunding" ||
      outcome === "refunded"
    ) {
      continue;
    }

    const usd = entryUsd(entry) ?? 0;
    const count = () => {
      stats.transactions += 1;
      months[at.getMonth()] += 1;
      weekdays[(at.getDay() + 6) % 7] += 1;
      const hour = at.getHours();
      if (hour >= 22 || hour < 5) stats.night += 1;
      days.add(`${at.getMonth()}-${at.getDate()}`);
      const iso = at.toISOString();
      if (!stats.firstAt || iso < stats.firstAt) stats.firstAt = iso;
    };

    if (entry.earn) {
      count();
      if (entry.earn.action === "deposit") {
        stats.earn.deposits += 1;
        const value = Number(entry.earn.usdValue ?? NaN);
        stats.earn.depositedUsd += Number.isFinite(value) ? value : usd;
      }
      continue;
    }

    const bankSend = entry.ramp?.direction === "send";
    if ((entry.swap || entry.isSwap) && !bankSend && entry.kind !== "payment") {
      count();
      stats.swaps.count += 1;
      // The side that is not dollars is what they traded.
      const side = entry.swap
        ? entry.swap.receive.mint === usdc
          ? entry.swap.pay
          : entry.swap.receive
        : null;
      if (side?.symbol && side.mint !== usdc) {
        const token = tokens.get(side.mint) ?? {
          mint: side.mint,
          symbol: side.symbol,
          name: side.name ?? null,
          iconUrl: side.iconUrl ?? null,
          count: 0,
        };
        token.count += 1;
        tokens.set(side.mint, token);
      }
      continue;
    }

    count();

    if (entry.kind === "payment") {
      stats.payments.count += 1;
      stats.payments.usd += usd;
      stats.movedUsd += usd;
      const name = entry.merchantName?.trim();
      if (name) {
        const merchant = merchants.get(name) ?? {
          name,
          logoUrl: entry.merchantLogoUrl ?? null,
          count: 0,
          usd: 0,
        };
        merchant.count += 1;
        merchant.usd += usd;
        merchant.logoUrl ??= entry.merchantLogoUrl ?? null;
        merchants.set(name, merchant);
      }
      continue;
    }

    if (entry.direction === "receive") {
      stats.received.count += 1;
      stats.received.usd += usd;
      stats.movedUsd += usd;
      continue;
    }

    stats.sent.count += 1;
    stats.sent.usd += usd;
    stats.sent.biggestUsd = Math.max(stats.sent.biggestUsd, usd);
    stats.movedUsd += usd;

    if (bankSend && entry.ramp) {
      const { ramp } = entry;
      stats.bank.count += 1;
      stats.bank.naira +=
        Number(ramp.fiatAmountMinor) / 10 ** ramp.fiatDecimals;
      people.add(
        `bank:${ramp.bankCode ?? ramp.bankName}:${ramp.accountLast4 ?? ramp.counterpartyName}`
      );
      if (ramp.bankName) {
        const key = ramp.bankCode ?? ramp.bankName;
        const bank = banks.get(key) ?? {
          name: shortBankName(ramp.bankName),
          logoKey: ramp.logoKey,
          count: 0,
        };
        bank.count += 1;
        banks.set(key, bank);
      }
    } else {
      people.add(entry.counterparty);
    }
  }

  stats.activeDays = days.size;
  stats.sent.people = people.size;
  stats.bank.top = mostCounted(banks.values());
  stats.payments.merchants = merchants.size;
  stats.payments.top = mostCounted(merchants.values(), (m) => m.usd);
  stats.swaps.top = mostCounted(tokens.values());
  const peak = Math.max(...months);
  stats.busiestMonth = peak > 0 ? months.indexOf(peak) : null;
  return stats;
}

/** Enough happened this year for it to be worth telling as a story. */
export function hasWrapped(stats: WrappedStats): boolean {
  return stats.transactions >= 3;
}

/** The wash a page is set on. The colours themselves live with the pages. */
export type WrappedWorldKey =
  | "night"
  | "paper"
  | "butter"
  | "teal"
  | "peach"
  | "lavender"
  | "sand"
  | "rose"
  | "periwinkle"
  | "slate"
  | "sage";

export type WrappedPersonaKey =
  | "connector"
  | "bridge"
  | "regular"
  | "trader"
  | "grower"
  | "collector"
  | "explorer"
  | "owl"
  | "heavyweight"
  | "metronome"
  | "pioneer";

export interface WrappedPersona {
  key: WrappedPersonaKey;
  title: string;
  line: string;
  world: WrappedWorldKey;
  /** The colour to use when the page before is already in `world`. */
  alt: WrappedWorldKey;
}

const PERSONAS: Record<WrappedPersonaKey, Omit<WrappedPersona, "key">> = {
  connector: {
    title: "The Connector",
    line: "Money reaches people through you.",
    world: "rose",
    alt: "teal",
  },
  bridge: {
    title: "The Bridge",
    line: "Dollars in, naira home. You made it look easy.",
    world: "periwinkle",
    alt: "sand",
  },
  regular: {
    title: "The Regular",
    line: "You tap, it is paid. Checkout knows you by now.",
    world: "butter",
    alt: "peach",
  },
  trader: {
    title: "The Trader",
    line: "You moved when the market moved.",
    world: "teal",
    alt: "lavender",
  },
  grower: {
    title: "The Grower",
    line: "Your dollars had a job to do.",
    world: "sage",
    alt: "butter",
  },
  collector: {
    title: "The Collector",
    line: "Money finds its way to you.",
    world: "sand",
    alt: "rose",
  },
  explorer: {
    title: "The Explorer",
    line: "You opened every door Prydd has.",
    world: "lavender",
    alt: "teal",
  },
  owl: {
    title: "The Night Owl",
    line: "Your money moves after dark.",
    world: "slate",
    alt: "lavender",
  },
  heavyweight: {
    title: "The Heavyweight",
    line: "Few moves, big ones. Every one counted.",
    world: "peach",
    alt: "periwinkle",
  },
  metronome: {
    title: "The Metronome",
    line: "Little and often. You never missed a beat.",
    world: "lavender",
    alt: "sand",
  },
  pioneer: {
    title: "The Pioneer",
    line: "Here before it was obvious. We noticed.",
    world: "butter",
    alt: "sage",
  },
};

/**
 * Who they were this year. One habit that makes up most of what they did
 * names them; failing that, how they used Prydd does: widely, at night, in
 * few large moves, or steadily. Everyone gets a name, however little they did.
 */
export function wrappedPersona(stats: WrappedStats): WrappedPersona {
  const habits: [WrappedPersonaKey, number][] = [
    ["grower", stats.earn.deposits],
    ["trader", stats.swaps.count],
    ["regular", stats.payments.count],
    ["bridge", stats.bank.count],
    ["connector", stats.sent.count - stats.bank.count],
    ["collector", stats.received.count],
  ];
  // Ties go to the earlier habit, which puts the rarer ones first.
  let [habit, most] = habits[0];
  for (const [candidate, count] of habits.slice(1)) {
    if (count > most) [habit, most] = [candidate, count];
  }
  const used = habits.filter(([, count]) => count > 0).length;
  const total = Math.max(stats.transactions, 1);

  let key: WrappedPersonaKey = "pioneer";
  if (most >= 3 && most / total >= 0.4) key = habit;
  else if (used >= 4) key = "explorer";
  else if (stats.transactions >= 5 && stats.night / total >= 0.5) key = "owl";
  else if (stats.movedUsd >= 1000 && stats.movedUsd / total >= 250)
    key = "heavyweight";
  else if (stats.activeDays >= 10) key = "metronome";
  else if (most >= 2) key = habit;
  return { key, ...PERSONAS[key] };
}

export const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const WEEKDAY_NAMES = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;

/** Prydd opened as a beta in December 2026; a first move then is a first move ever. */
const BETA = { year: 2026, month: 11 };

/** "$12,480" above a thousand dollars, "$84.20" below it, "$650" when there are no cents. */
export function wrappedUsd(usd: number): string {
  const whole = usd >= 1000 || Math.round(usd * 100) % 100 === 0;
  return `$${usd.toLocaleString("en-US", {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  })}`;
}

/** "₦2.4m", "₦850k", "₦9,500": a headline figure, not a receipt. */
export function wrappedNaira(naira: number): string {
  if (naira >= 1_000_000) {
    const millions = naira / 1_000_000;
    return `₦${millions >= 10 ? Math.round(millions) : Number(millions.toFixed(1))}m`;
  }
  if (naira >= 100_000) return `₦${Math.round(naira / 1000)}k`;
  return `₦${Math.round(naira).toLocaleString("en-US")}`;
}

/** A figure with what it measures, set as a pair under a page's headline. */
export interface WrappedFact {
  value: string;
  label: string;
}

/** One page of the story. A page with too little behind it is never made. */
export type WrappedSlide =
  | { kind: "intro"; id: "intro" }
  | { kind: "joined"; id: "joined"; month: string; day: string; note: string }
  | {
      kind: "figure";
      id: "moves" | "people" | "received" | "earn";
      figure: string;
      caption: string;
      note: string;
    }
  | {
      kind: "moved";
      id: "moved";
      figure: string;
      /** Where the total went, each part with its share of it. */
      parts: { label: string; value: string; share: number }[];
    }
  | {
      kind: "rhythm";
      id: "rhythm";
      bars: number[];
      labels: string;
      top: number;
      headline: string;
      caption: string;
      note: string;
    }
  | {
      kind: "mark";
      id: "bank" | "merchant" | "token";
      headline: string;
      caption: string;
      facts: WrappedFact[];
    }
  | { kind: "persona"; id: "persona"; persona: WrappedPersona }
  | { kind: "summary"; id: "summary" };

const plural = (count: number, one: string, many: string) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;

/**
 * The rhythm of the year: its busiest month once there are a few months to
 * compare, and the day of the week money moved most before that.
 */
function rhythm(
  stats: WrappedStats
): Extract<WrappedSlide, { kind: "rhythm" }> | null {
  const activeMonths = stats.months.filter((count) => count > 0).length;
  if (
    activeMonths >= 3 &&
    stats.busiestMonth !== null &&
    stats.transactions >= 6
  ) {
    return {
      kind: "rhythm",
      id: "rhythm",
      bars: stats.months,
      labels: "JFMAMJJASOND",
      top: stats.busiestMonth,
      headline: MONTH_NAMES[stats.busiestMonth],
      caption: "was your busiest month",
      note: `${plural(stats.months[stats.busiestMonth], "move", "moves")} in one month.`,
    };
  }
  const peak = Math.max(...stats.weekdays);
  if (stats.transactions < 5 || peak < 2) return null;
  const top = stats.weekdays.indexOf(peak);
  return {
    kind: "rhythm",
    id: "rhythm",
    bars: stats.weekdays,
    labels: "MTWTFSS",
    top,
    headline: `${WEEKDAY_NAMES[top]}s`,
    caption: "are when your money moves",
    note: `${peak} of your ${plural(stats.transactions, "move", "moves")} landed on a ${WEEKDAY_NAMES[top]}.`,
  };
}

/** The story for a year, in the order it is told. */
export function wrappedSlides(stats: WrappedStats): WrappedSlide[] {
  const slides: WrappedSlide[] = [{ kind: "intro", id: "intro" }];

  const first = stats.firstAt ? new Date(stats.firstAt) : null;
  if (
    first &&
    first.getFullYear() === BETA.year &&
    first.getMonth() === BETA.month
  ) {
    slides.push({
      kind: "joined",
      id: "joined",
      month: MONTH_NAMES[first.getMonth()].slice(0, 3),
      day: String(first.getDate()),
      note: "You got in during the beta. Early looks good on you.",
    });
  }

  slides.push({
    kind: "figure",
    id: "moves",
    figure: stats.transactions.toLocaleString("en-US"),
    caption: "times your money moved",
    note: `On ${plural(stats.activeDays, "day", "different days")} of ${stats.year}.`,
  });

  if (stats.movedUsd >= 1) {
    const parts = [
      { label: "Sent", usd: stats.sent.usd },
      { label: "Spent at checkout", usd: stats.payments.usd },
      { label: "Received", usd: stats.received.usd },
    ].filter((part) => part.usd >= 0.01);
    slides.push({
      kind: "moved",
      id: "moved",
      figure: wrappedUsd(stats.movedUsd),
      parts: parts.map((part) => ({
        label: part.label,
        value: wrappedUsd(part.usd),
        share: part.usd / stats.movedUsd,
      })),
    });
  }

  const beat = rhythm(stats);
  if (beat) slides.push(beat);

  if (stats.received.count >= 2) {
    slides.push({
      kind: "figure",
      id: "received",
      figure: stats.received.count.toLocaleString("en-US"),
      caption: "times money found you",
      note:
        stats.received.usd >= 1
          ? `${wrappedUsd(stats.received.usd)} came in.`
          : "It knows where you live now.",
    });
  }

  if (stats.sent.people >= 2) {
    slides.push({
      kind: "figure",
      id: "people",
      figure: stats.sent.people.toLocaleString("en-US"),
      caption: "people got paid by you",
      note: `${wrappedUsd(stats.sent.usd)} across ${plural(stats.sent.count, "send", "sends")}.`,
    });
  }

  if (stats.bank.count >= 2 && stats.bank.top) {
    slides.push({
      kind: "mark",
      id: "bank",
      headline: stats.bank.top.name,
      caption: "is where your naira landed most",
      facts: [
        { value: wrappedNaira(stats.bank.naira), label: "sent to banks" },
        {
          value: stats.bank.count.toLocaleString("en-US"),
          label: stats.bank.count === 1 ? "bank send" : "bank sends",
        },
      ],
    });
  }

  if (stats.payments.count >= 2 && stats.payments.top) {
    slides.push({
      kind: "mark",
      id: "merchant",
      headline: stats.payments.top.name,
      caption: "was your most\u2011paid checkout",
      facts: [
        { value: wrappedUsd(stats.payments.usd), label: "paid in all" },
        {
          value: stats.payments.merchants.toLocaleString("en-US"),
          label: stats.payments.merchants === 1 ? "place" : "places",
        },
      ],
    });
  }

  if (stats.swaps.count >= 2 && stats.swaps.top) {
    slides.push({
      kind: "mark",
      id: "token",
      headline: stats.swaps.top.symbol,
      caption: "is the one you kept trading",
      facts: [
        {
          value: stats.swaps.count.toLocaleString("en-US"),
          label: "swaps in all",
        },
        {
          value: stats.swaps.top.count.toLocaleString("en-US"),
          label: `of them ${stats.swaps.top.symbol}`,
        },
      ],
    });
  }

  if (stats.earn.deposits >= 1 && stats.earn.depositedUsd >= 1) {
    slides.push({
      kind: "figure",
      id: "earn",
      figure: wrappedUsd(stats.earn.depositedUsd),
      caption: "put to work in Earn",
      note: `Over ${plural(stats.earn.deposits, "deposit", "deposits")}.`,
    });
  }

  slides.push({
    kind: "persona",
    id: "persona",
    persona: wrappedPersona(stats),
  });
  slides.push({ kind: "summary", id: "summary" });
  return slides;
}

/**
 * The four lines of the card people share: habits, never money, so it is safe
 * to post. The amounts stay inside the story.
 */
export function wrappedSummary(
  stats: WrappedStats
): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = [
    { label: "Money moves", value: stats.transactions.toLocaleString("en-US") },
    { label: "Active days", value: stats.activeDays.toLocaleString("en-US") },
  ];
  const beat = rhythm(stats);
  if (beat) {
    rows.push({
      label: beat.bars.length === 12 ? "Busiest month" : "Favourite day",
      value: beat.headline,
    });
  }
  if (stats.sent.people >= 2) {
    rows.push({ label: "People paid", value: String(stats.sent.people) });
  } else if (stats.swaps.top) {
    rows.push({ label: "Top trade", value: stats.swaps.top.symbol });
  } else if (stats.payments.top) {
    rows.push({ label: "Top checkout", value: stats.payments.top.name });
  } else if (stats.received.count >= 2) {
    rows.push({ label: "Times paid", value: String(stats.received.count) });
  }
  return rows.slice(0, 4);
}

/**
 * Ties a sentence's last two words together so a line break never leaves
 * one word alone under the rest. Two-word labels are left as they are.
 */
export function withoutOrphan(text: string): string {
  const last = text.lastIndexOf(" ");
  if (last === -1 || text.indexOf(" ") === last) return text;
  return `${text.slice(0, last)}\u00A0${text.slice(last + 1)}`;
}
