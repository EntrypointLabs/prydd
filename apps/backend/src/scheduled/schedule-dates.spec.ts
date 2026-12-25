import { isValidTimeZone, runDueAt } from './schedule-dates';

describe('runDueAt', () => {
  const lagos = 'Africa/Lagos';

  it('keeps the first run where it was set', () => {
    const start = new Date('2026-12-17T07:00:00Z');
    expect(runDueAt(start, lagos, 'monthly', 0)).toEqual(start);
    expect(runDueAt(start, lagos, 'once', 3)).toEqual(start);
  });

  it('moves daily and weekly runs by whole days at the same local time', () => {
    const start = new Date('2026-12-30T07:00:00Z');
    expect(runDueAt(start, lagos, 'daily', 3).toISOString()).toBe(
      '2027-01-02T07:00:00.000Z',
    );
    expect(runDueAt(start, lagos, 'weekly', 2).toISOString()).toBe(
      '2027-01-13T07:00:00.000Z',
    );
  });

  it('puts a monthly run on the last day of a shorter month, then back', () => {
    // 31 January, 08:00 in Lagos.
    const start = new Date('2027-01-31T07:00:00Z');
    expect(runDueAt(start, lagos, 'monthly', 1).toISOString()).toBe(
      '2027-02-28T07:00:00.000Z',
    );
    expect(runDueAt(start, lagos, 'monthly', 2).toISOString()).toBe(
      '2027-03-31T07:00:00.000Z',
    );
    expect(runDueAt(start, lagos, 'monthly', 13).toISOString()).toBe(
      '2028-02-29T07:00:00.000Z',
    );
  });

  it('stays at the same wall-clock time across a clock change', () => {
    // 08:00 in London in winter (UTC) and in summer (UTC+1).
    const start = new Date('2027-03-01T08:00:00Z');
    expect(runDueAt(start, 'Europe/London', 'monthly', 1).toISOString()).toBe(
      '2027-04-01T07:00:00.000Z',
    );
  });

  it('moves a time the clock skips forward, then goes back to it', () => {
    // 02:30 in New York the day before its clocks go from 02:00 to 03:00.
    const start = new Date('2027-03-13T07:30:00Z');
    const at = (sequence: number) =>
      runDueAt(start, 'America/New_York', 'daily', sequence).toISOString();
    expect(at(1)).toBe('2027-03-14T07:30:00.000Z');
    expect(at(2)).toBe('2027-03-15T06:30:00.000Z');

    // 02:30 in Berlin, east of UTC, where 02:00 becomes 03:00.
    const berlin = new Date('2027-03-27T01:30:00Z');
    expect(runDueAt(berlin, 'Europe/Berlin', 'daily', 1).toISOString()).toBe(
      '2027-03-28T01:30:00.000Z',
    );
  });

  it('takes the first of a time the clock reads twice', () => {
    // 01:30 in New York the day before its clocks go back.
    const start = new Date('2027-11-06T05:30:00Z');
    expect(runDueAt(start, 'America/New_York', 'daily', 1).toISOString()).toBe(
      '2027-11-07T05:30:00.000Z',
    );
  });
});

describe('isValidTimeZone', () => {
  it('accepts an IANA zone and refuses anything else', () => {
    expect(isValidTimeZone('Africa/Lagos')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
  });
});
