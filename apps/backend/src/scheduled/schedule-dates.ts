export type Repeat = 'once' | 'daily' | 'weekly' | 'monthly';

interface LocalTime {
  year: number;
  /** 1 to 12. */
  month: number;
  day: number;
  hour: number;
  minute: number;
}

/**
 * When the run at `sequence` falls: the first run's wall-clock time in the
 * Consumer's zone, moved on by whole days, weeks or months.
 *
 * Counted in local time rather than by adding milliseconds, so a payment set
 * for 8:00 stays at 8:00 across a clock change. A monthly run set for a day
 * a shorter month lacks falls on that month's last day, and the next month
 * goes back to the day that was set.
 */
export function runDueAt(
  startsAt: Date,
  timeZone: string,
  repeat: Repeat,
  sequence: number,
): Date {
  if (sequence === 0 || repeat === 'once') return startsAt;
  const start = toLocal(startsAt, timeZone);
  let target: LocalTime;
  if (repeat === 'monthly') {
    const months = start.month - 1 + sequence;
    const year = start.year + Math.floor(months / 12);
    const month = (months % 12) + 1;
    target = {
      ...start,
      year,
      month,
      day: Math.min(start.day, daysInMonth(year, month)),
    };
  } else {
    const days = sequence * (repeat === 'weekly' ? 7 : 1);
    const moved = new Date(
      Date.UTC(start.year, start.month - 1, start.day + days),
    );
    target = {
      ...start,
      year: moved.getUTCFullYear(),
      month: moved.getUTCMonth() + 1,
      day: moved.getUTCDate(),
    };
  }
  return fromLocal(target, timeZone);
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function toLocal(instant: Date, timeZone: string): LocalTime {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const read = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value);
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: read('hour'),
    minute: read('minute'),
  };
}

/** How far ahead of UTC the zone's clock reads at this instant, in ms. */
function offsetAt(instant: number, timeZone: string): number {
  const local = toLocal(new Date(instant), timeZone);
  const asUtc = Date.UTC(
    local.year,
    local.month - 1,
    local.day,
    local.hour,
    local.minute,
  );
  return asUtc - Math.floor(instant / 60_000) * 60_000;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The instant a wall-clock time names in a zone. A time the clock reads twice
 * is the first of the two. One it skips is moved on by as much as the clock
 * was, so 2:30 becomes 3:30 rather than the 1:30 before the change.
 */
function fromLocal(local: LocalTime, timeZone: string): Date {
  const wall = Date.UTC(
    local.year,
    local.month - 1,
    local.day,
    local.hour,
    local.minute,
  );
  const before = offsetAt(wall - DAY_MS, timeZone);
  const after = offsetAt(wall + DAY_MS, timeZone);
  const named = [before, after].find(
    (offset) => offsetAt(wall - offset, timeZone) === offset,
  );
  return new Date(wall - (named ?? before));
}
