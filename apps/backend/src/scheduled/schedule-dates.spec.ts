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
});

describe('isValidTimeZone', () => {
  it('accepts an IANA zone and refuses anything else', () => {
    expect(isValidTimeZone('Africa/Lagos')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
  });
});
