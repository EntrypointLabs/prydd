import { AppIconController } from './app-icon.controller';
import {
  ICON_PLATFORMS,
  ICON_SEASONS,
  iconSeasonAt,
  type IconSeason,
} from './icon-seasons';

const season = (over: Partial<IconSeason>): IconSeason => ({
  id: 's',
  icon: 'santa',
  platforms: ['ios', 'android'],
  from: new Date('2026-12-24T00:00:00+01:00'),
  until: new Date('2027-01-10T00:00:00+01:00'),
  ...over,
});

describe('iconSeasonAt', () => {
  const christmas = [season({ id: 'christmas' })];

  it('runs from its start until its end, and not on the end itself', () => {
    const at = (iso: string) =>
      iconSeasonAt(new Date(iso), 'ios', christmas)?.id ?? null;

    expect(at('2026-12-23T22:59:59Z')).toBeNull();
    expect(at('2026-12-23T23:00:00Z')).toBe('christmas');
    expect(at('2027-01-09T22:59:59Z')).toBe('christmas');
    expect(at('2027-01-09T23:00:00Z')).toBeNull();
  });

  it('leaves out a platform the season is held back from', () => {
    const iosOnly = [season({ platforms: ['ios'] })];
    const now = new Date('2026-12-25T09:00:00Z');

    expect(iconSeasonAt(now, 'ios', iosOnly)?.id).toBe('s');
    expect(iconSeasonAt(now, 'android', iosOnly)).toBeNull();
  });

  it('gives the newest of two that overlap', () => {
    const now = new Date('2026-12-31T12:00:00Z');
    const running = iconSeasonAt(now, 'ios', [
      season({ id: 'christmas' }),
      season({
        id: 'new-year',
        icon: 'snow',
        from: new Date('2026-12-31T00:00:00+01:00'),
      }),
    ]);

    expect(running?.id).toBe('new-year');
  });
});

describe('the season list', () => {
  it('uses each id once and ends every season after it starts', () => {
    const ids = ICON_SEASONS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of ICON_SEASONS) {
      expect(s.from.getTime()).toBeLessThan(s.until.getTime());
      expect(s.platforms.length).toBeGreaterThan(0);
    }
  });

  it('never runs two seasons on one platform at once', () => {
    for (const platform of ICON_PLATFORMS) {
      const onPlatform = ICON_SEASONS.filter((s) =>
        s.platforms.includes(platform),
      ).sort((a, b) => a.from.getTime() - b.from.getTime());
      onPlatform.slice(1).forEach((next, i) => {
        expect(onPlatform[i].until.getTime()).toBeLessThanOrEqual(
          next.from.getTime(),
        );
      });
    }
  });

  it('puts Santa on every phone until 10 January 2027', () => {
    for (const platform of ICON_PLATFORMS) {
      const last = iconSeasonAt(
        new Date('2027-01-09T23:59:00+01:00'),
        platform,
      );
      expect(last).toMatchObject({ id: 'christmas-2026', icon: 'santa' });
      expect(
        iconSeasonAt(new Date('2027-01-10T00:00:00+01:00'), platform),
      ).toBeNull();
    }
  });
});

describe('AppIconController', () => {
  const controller = new AppIconController();

  afterEach(() => jest.useRealTimers());

  it('names the running season and when it comes off', () => {
    jest.useFakeTimers({ now: new Date('2026-12-25T09:00:00+01:00') });

    expect(controller.current('android')).toEqual({
      season: {
        id: 'christmas-2026',
        icon: 'santa',
        from: '2026-12-23T23:00:00.000Z',
        until: '2027-01-09T23:00:00.000Z',
      },
    });
  });

  it('answers with no season once it is over', () => {
    jest.useFakeTimers({ now: new Date('2027-01-10T08:00:00+01:00') });

    expect(controller.current('ios')).toEqual({ season: null });
  });

  it('answers with no season for a platform it does not know', () => {
    jest.useFakeTimers({ now: new Date('2026-12-25T09:00:00+01:00') });

    expect(controller.current(undefined)).toEqual({ season: null });
    expect(controller.current('web')).toEqual({ season: null });
  });
});
