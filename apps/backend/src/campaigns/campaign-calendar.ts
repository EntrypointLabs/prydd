import type { CampaignScreen } from '../notifications/push-sender.interface';

/**
 * Every campaign push Prydd sends, and when.
 *
 * A campaign goes to everyone who has notifications on: the same switch as
 * money alerts, whose sheet in the app promises "product updates and more".
 * Adding one is a dated entry here, reviewed like any other change.
 *
 * Times are Lagos wall-clock, which is UTC+1 all year. The sender ticks on the
 * hour, so every time here has to fall on one.
 */

export type CampaignAudience =
  /** Everyone with notifications on. */
  | 'everyone'
  /** Those holding at least IDLE_DOLLARS_MIN_MICRO of spendable USDC. */
  | 'idle_dollars';

/** Figures read at send time, so the words match what the app shows that day. */
export interface LiveFigures {
  /**
   * Null while Earn is not taking deposits. Otherwise the best USDC rate on
   * offer as a fraction, or null when no provider's rate could be read.
   */
  earn: { rate: number | null } | null;
  /** Naira per dollar, the rate Prydd converts at; null when unread. */
  nairaPerUsd: number | null;
}

export interface CampaignMessage {
  title: string;
  body: string;
}

export interface Campaign {
  key: string;
  audience: CampaignAudience;
  /** Where a tap lands; home when absent. */
  screen?: CampaignScreen;
  /** The words for this send, or null when it should not go out at all. */
  compose(live: LiveFigures): CampaignMessage | null;
}

export interface OneOffCampaign extends Campaign {
  at: Date;
}

export interface CampaignSeries extends Campaign {
  first: Date;
  everyDays: number;
}

export interface CampaignOccurrence {
  /** Unique across every send ever made: the claim that stops a repeat. */
  id: string;
  at: Date;
  /**
   * End of the Lagos day it was sent for. Every campaign speaks about that
   * day ("today", "tonight", "Merry Christmas"), so a phone that was off
   * should not get it the morning after.
   */
  expiresAt: Date;
  campaign: Campaign;
}

/** Spendable USDC below which an Earn nudge would be promising pennies. */
export const IDLE_DOLLARS_MIN_MICRO = 10_000_000n;

/**
 * How late a send may still go out, for a tick missed to a deploy or restart.
 * A Christmas morning greeting that lands in the afternoon is worse than none.
 */
export const LATE_LIMIT_MS = 3 * 60 * 60_000;

/** Covers a cron tick that fires a moment before the hour it is for. */
const EARLY_TOLERANCE_MS = 60_000;

/** A recurring push gives way to a one-off within this long of it. */
const QUIET_AROUND_ONE_OFF_MS = 24 * 60 * 60_000;

const DAY_MS = 24 * 60 * 60_000;

function lagos(date: string, time: string): Date {
  return new Date(`${date}T${time}:00+01:00`);
}

/** "6.25" for 0.0625: the figure the app's Earn nudge shows. */
export function percent(rate: number): string {
  return String(Number((rate * 100).toFixed(2)));
}

/** "1,530.25", the way the app writes a naira rate. */
export function naira(perUsd: number): string {
  return perUsd.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export const ONE_OFF_CAMPAIGNS: readonly OneOffCampaign[] = [
  {
    key: 'christmas-eve-2026',
    at: lagos('2026-12-24', '17:00'),
    audience: 'everyone',
    compose: () => ({
      title: 'Sending something home for Christmas?',
      body: "Send to any Nigerian bank from Prydd at today's rate.",
    }),
  },
  {
    key: 'christmas-day-2026',
    at: lagos('2026-12-25', '09:00'),
    audience: 'everyone',
    compose: () => ({
      title: 'Merry Christmas from Prydd 🎄',
      body: 'Thank you for trusting us with your money this year. Enjoy the day.',
    }),
  },
  {
    key: 'new-years-eve-2026',
    at: lagos('2026-12-31', '18:00'),
    audience: 'everyone',
    screen: 'earn',
    compose: ({ earn }) =>
      earn && {
        title: 'Last day of 2026',
        body:
          earn.rate === null
            ? 'Put idle dollars into Earn tonight and start 2027 earning on them.'
            : `Put idle dollars into Earn tonight and start 2027 earning up to ${percent(earn.rate)}% a year.`,
      },
  },
  {
    key: 'new-year-2027',
    at: lagos('2027-01-01', '09:00'),
    audience: 'everyone',
    compose: () => ({
      title: 'Happy New Year 🎆',
      body: "Thank you for starting 2027 with us. Here's to a good year.",
    }),
  },
  {
    key: 'long-january-2027',
    at: lagos('2027-01-05', '10:00'),
    audience: 'everyone',
    screen: 'earn',
    compose: ({ earn }) =>
      earn && {
        title: 'January is a long month',
        body:
          earn.rate === null
            ? 'Put your dollars into Earn while you wait for payday.'
            : `Your dollars can earn up to ${percent(earn.rate)}% a year in Earn while you wait for payday.`,
      },
  },
];

export const CAMPAIGN_SERIES: readonly CampaignSeries[] = [
  {
    key: 'naira-rate',
    // Fridays at noon, from the first Friday after the holiday pushes.
    first: lagos('2027-01-08', '12:00'),
    everyDays: 7,
    // The server does not know which country a phone is in, so this reaches
    // everyone with notifications on rather than Nigerian phones alone.
    audience: 'everyone',
    compose: ({ nairaPerUsd }) =>
      nairaPerUsd === null
        ? null
        : {
            title: `$1 = ₦${naira(nairaPerUsd)} today`,
            body: 'Send to any bank.',
          },
  },
  {
    key: 'earn-nudge',
    // Every other Tuesday, two weeks after the long-January push.
    first: lagos('2027-01-19', '10:00'),
    everyDays: 14,
    audience: 'idle_dollars',
    screen: 'earn',
    compose: ({ earn }) =>
      earn && {
        title:
          earn.rate === null
            ? 'Earn on your dollars'
            : `Your dollars could earn up to ${percent(earn.rate)}% a year`,
        body: 'Put your dollars into Earn.',
      },
  },
];

/** The Lagos calendar date of an instant, as YYYY-MM-DD. */
function lagosDate(at: Date): string {
  return new Date(at.getTime() + 60 * 60_000).toISOString().slice(0, 10);
}

/** Midnight in Lagos at the end of the day an instant falls on. */
function endOfLagosDay(at: Date): Date {
  return new Date(lagos(lagosDate(at), '00:00').getTime() + DAY_MS);
}

function isDue(at: Date, now: Date): boolean {
  const late = now.getTime() - at.getTime();
  return late >= -EARLY_TOLERANCE_MS && late < LATE_LIMIT_MS;
}

/** The latest occurrence of a series at or before now, if it has started. */
function latestOccurrence(series: CampaignSeries, now: Date): Date | null {
  const period = series.everyDays * DAY_MS;
  const since = now.getTime() + EARLY_TOLERANCE_MS - series.first.getTime();
  if (since < 0) return null;
  return new Date(series.first.getTime() + Math.floor(since / period) * period);
}

/** The sends that should go out at `now`. */
export function dueOccurrences(
  now: Date,
  oneOffs: readonly OneOffCampaign[] = ONE_OFF_CAMPAIGNS,
  series: readonly CampaignSeries[] = CAMPAIGN_SERIES,
): CampaignOccurrence[] {
  const due: CampaignOccurrence[] = oneOffs
    .filter((c) => isDue(c.at, now))
    .map((c) => ({
      id: c.key,
      at: c.at,
      expiresAt: endOfLagosDay(c.at),
      campaign: c,
    }));

  for (const s of series) {
    const at = latestOccurrence(s, now);
    if (!at || !isDue(at, now)) continue;
    const nearOneOff = oneOffs.some(
      (c) => Math.abs(c.at.getTime() - at.getTime()) < QUIET_AROUND_ONE_OFF_MS,
    );
    if (nearOneOff) continue;
    due.push({
      id: `${s.key}-${lagosDate(at)}`,
      at,
      expiresAt: endOfLagosDay(at),
      campaign: s,
    });
  }
  return due;
}
