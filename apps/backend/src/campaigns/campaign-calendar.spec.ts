import {
  CAMPAIGN_SERIES,
  type CampaignSeries,
  dueOccurrences,
  type LiveFigures,
  naira,
  ONE_OFF_CAMPAIGNS,
  type OneOffCampaign,
  percent,
} from './campaign-calendar';

const HOUR = 60 * 60_000;
const at = (iso: string) => new Date(iso);
const ids = (now: string) => dueOccurrences(at(now)).map((o) => o.id);

const FIGURES: LiveFigures[] = [
  { earn: { rate: 0.0625 }, nairaPerUsd: 1530.25 },
  { earn: { rate: null }, nairaPerUsd: 1499.07 },
  { earn: null, nairaPerUsd: null },
];

const everyCampaign = [...ONE_OFF_CAMPAIGNS, ...CAMPAIGN_SERIES];

describe('the campaign calendar', () => {
  it('gives every campaign its own key', () => {
    const keys = everyCampaign.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('puts every send on the hour, because the sender only ticks then', () => {
    const offHour = [
      ...ONE_OFF_CAMPAIGNS.map((c) => [c.key, c.at] as const),
      ...CAMPAIGN_SERIES.map((s) => [s.key, s.first] as const),
    ].filter(([, when]) => when.getTime() % HOUR !== 0);
    expect(offHour).toEqual([]);
    for (const s of CAMPAIGN_SERIES)
      expect(Number.isInteger(s.everyDays)).toBe(true);
  });

  it('writes copy that fits a lock screen and keeps the house style', () => {
    for (const campaign of everyCampaign) {
      for (const figures of FIGURES) {
        const message = campaign.compose(figures);
        if (!message) continue;
        expect(message.title.length).toBeLessThanOrEqual(50);
        expect(message.body.length).toBeLessThanOrEqual(120);
        expect(`${message.title} ${message.body}`).not.toMatch(
          /[\u2013\u2014]/,
        );
        expect(`${message.title} ${message.body}`).not.toMatch(
          /wallet|crypto|token|USDC|on-chain/i,
        );
      }
    }
  });

  it('sends Christmas Day at 09:00 in Lagos', () => {
    expect(ids('2026-12-25T07:00:00.000Z')).not.toContain('christmas-day-2026');
    expect(ids('2026-12-25T08:00:00.000Z')).toEqual(['christmas-day-2026']);
  });

  it('still sends when the tick fires a moment early', () => {
    expect(ids('2026-12-25T07:59:30.000Z')).toEqual(['christmas-day-2026']);
  });

  it('sends up to three hours late after a missed tick, and not after', () => {
    expect(ids('2026-12-25T10:00:00.000Z')).toEqual(['christmas-day-2026']);
    expect(ids('2026-12-25T11:00:00.000Z')).toEqual([]);
  });

  it('has nothing to send in an ordinary hour', () => {
    expect(ids('2026-12-22T15:00:00.000Z')).toEqual([]);
  });

  it('sends the naira rate every Friday at noon in Lagos, from 8 January', () => {
    expect(ids('2027-01-01T11:00:00.000Z')).not.toContain(
      'naira-rate-2027-01-01',
    );
    expect(ids('2027-01-08T11:00:00.000Z')).toEqual(['naira-rate-2027-01-08']);
    expect(ids('2027-01-15T11:00:00.000Z')).toEqual(['naira-rate-2027-01-15']);
    expect(ids('2027-01-14T11:00:00.000Z')).toEqual([]);
  });

  it('sends the Earn nudge every other Tuesday, from 19 January', () => {
    expect(ids('2027-01-19T09:00:00.000Z')).toEqual(['earn-nudge-2027-01-19']);
    expect(ids('2027-01-26T09:00:00.000Z')).toEqual([]);
    expect(ids('2027-02-02T09:00:00.000Z')).toEqual(['earn-nudge-2027-02-02']);
  });

  it('lets an undelivered push lapse at the end of its Lagos day', () => {
    const expiry = (now: string) =>
      dueOccurrences(at(now)).map((o) => [o.id, o.expiresAt.toISOString()]);
    expect(expiry('2026-12-24T16:00:00.000Z')).toEqual([
      ['christmas-eve-2026', '2026-12-24T23:00:00.000Z'],
    ]);
    expect(expiry('2026-12-25T08:00:00.000Z')).toEqual([
      ['christmas-day-2026', '2026-12-25T23:00:00.000Z'],
    ]);
    expect(expiry('2027-01-08T11:00:00.000Z')).toEqual([
      ['naira-rate-2027-01-08', '2027-01-08T23:00:00.000Z'],
    ]);
  });

  it('lets a one-off take the day from a recurring push', () => {
    const weekly: CampaignSeries = {
      key: 'weekly',
      first: at('2027-03-05T11:00:00.000Z'),
      everyDays: 7,
      audience: 'everyone',
      compose: () => ({ title: 't', body: 'b' }),
    };
    const special: OneOffCampaign = {
      key: 'special',
      at: at('2027-03-12T08:00:00.000Z'),
      audience: 'everyone',
      compose: () => ({ title: 't', body: 'b' }),
    };
    const due = (now: string) =>
      dueOccurrences(at(now), [special], [weekly]).map((o) => o.id);
    expect(due('2027-03-05T11:00:00.000Z')).toEqual(['weekly-2027-03-05']);
    expect(due('2027-03-12T11:00:00.000Z')).toEqual([]);
    expect(due('2027-03-19T11:00:00.000Z')).toEqual(['weekly-2027-03-19']);
  });

  it('holds back Earn pushes while Earn is not taking deposits', () => {
    const earnPushes = everyCampaign.filter((c) => c.screen === 'earn');
    expect(earnPushes.length).toBeGreaterThan(0);
    for (const c of earnPushes) {
      expect(c.compose({ earn: null, nairaPerUsd: 1500 })).toBeNull();
    }
  });

  it('names the live Earn rate, and drops the number when none was read', () => {
    const nudge = CAMPAIGN_SERIES.find((s) => s.key === 'earn-nudge')!;
    expect(
      nudge.compose({ earn: { rate: 0.0625 }, nairaPerUsd: null }),
    ).toEqual({
      title: 'Your dollars could earn up to 6.25% a year',
      body: 'Put your dollars into Earn.',
    });
    expect(
      nudge.compose({ earn: { rate: null }, nairaPerUsd: null })?.title,
    ).toBe('Earn on your dollars');
  });

  it('skips the naira rate when there is no rate to quote', () => {
    const rate = CAMPAIGN_SERIES.find((s) => s.key === 'naira-rate')!;
    expect(rate.compose({ earn: null, nairaPerUsd: null })).toBeNull();
    expect(rate.compose({ earn: null, nairaPerUsd: 1530.25 })).toEqual({
      title: '$1 = ₦1,530.25 today',
      body: 'Send to any bank.',
    });
  });
});

describe('figures in campaign copy', () => {
  it('writes a rate the way the app does', () => {
    expect(percent(0.0625)).toBe('6.25');
    expect(percent(0.05)).toBe('5');
    expect(percent(0.04371)).toBe('4.37');
  });

  it('writes naira with grouping and two decimals', () => {
    expect(naira(1530.25)).toBe('1,530.25');
    expect(naira(1499)).toBe('1,499.00');
  });
});
