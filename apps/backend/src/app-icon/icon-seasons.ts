/**
 * The icon Prydd puts on a phone's home screen for a season, in place of
 * whichever one was there.
 *
 * A season reaches every phone, whatever icon it had. Picking another icon in
 * Settings after that is the Consumer's answer, and the season leaves it
 * alone. When a season ends, or its entry is taken out of this list, a phone
 * still wearing its icon gets back the one it had before. Santa exists only
 * for a season: the app takes it off every phone once no season is running
 * it, and offers it in Settings only while one is. The app reads this at
 * launch and when it returns to the foreground, so a change here reaches every
 * build that knows about seasons once this server is deployed. Adding a season
 * is a dated entry, reviewed like any other change.
 *
 * Times are Lagos wall-clock, which is UTC+1 all year.
 */

/**
 * The app's own names for its icons. Only the free ones: a seasonal icon goes
 * to everybody, and a Prydd Plus icon handed to everybody is no longer a
 * reason to join.
 */
export type SeasonalIconName = 'snow' | 'santa';

/** The app says which it is, so a season can be held back from one of them. */
export const ICON_PLATFORMS = ['ios', 'android'] as const;
export type IconPlatform = (typeof ICON_PLATFORMS)[number];

export interface IconSeason {
  /** Never reused: the app remembers the season whose icon it is wearing. */
  id: string;
  icon: SeasonalIconName;
  platforms: readonly IconPlatform[];
  /** An icon the Consumer picks from here on is their answer to this season. */
  from: Date;
  /** The icon comes off the next time the app is opened after this. */
  until: Date;
}

export const ICON_SEASONS: readonly IconSeason[] = [
  {
    id: 'christmas-2026',
    icon: 'santa',
    platforms: ['ios', 'android'],
    from: new Date('2026-12-24T00:00:00+01:00'),
    until: new Date('2027-01-10T00:00:00+01:00'),
  },
];

export function isIconPlatform(value: unknown): value is IconPlatform {
  return ICON_PLATFORMS.includes(value as IconPlatform);
}

/** The season running on a platform at `now`. The newest wins an overlap. */
export function iconSeasonAt(
  now: Date,
  platform: IconPlatform,
  seasons: readonly IconSeason[] = ICON_SEASONS,
): IconSeason | null {
  const running = seasons
    .filter(
      (season) =>
        season.platforms.includes(platform) &&
        season.from <= now &&
        now < season.until,
    )
    .sort((a, b) => b.from.getTime() - a.from.getTime());
  return running[0] ?? null;
}
