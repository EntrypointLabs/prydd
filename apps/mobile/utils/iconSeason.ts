import { z } from "zod";

import { APP_ICONS } from "@/constants/AppIcons";
import type { AppIconChoice } from "@/contexts/AppearanceContext";

/**
 * A season the server is running: for as long as it lasts, its icon stands in
 * for the usual one on a home screen nobody has picked an icon for.
 */
export interface IconSeason {
  /** Never reused, so a phone can tell the season it is wearing from the next. */
  id: string;
  icon: AppIconChoice;
  /** An icon picked from here on is the Consumer's answer to this season. */
  from: string;
  /** When the icon comes off. */
  until: string;
}

/** What `GET /app-icon` said. `season` is null when none is running. */
export interface IconSeasonAnswer {
  season: IconSeason | null;
}

const AnswerSchema = z.object({
  season: z
    .object({
      id: z.string().min(1),
      icon: z.string(),
      from: z.string().datetime(),
      until: z.string().datetime(),
    })
    .nullable(),
});

/** The icon a home screen has when nobody and nothing has changed it. */
const USUAL_ICON: AppIconChoice = "black";

/**
 * Whether this build can put `icon` on for a season. It has to be an icon the
 * build ships, and a free one: a season reaches everybody, Plus member or not.
 */
function wearable(icon: string): icon is AppIconChoice {
  return APP_ICONS.some(
    (option) =>
      option.value === icon && !option.plus && option.value !== USUAL_ICON
  );
}

/**
 * Reads a server answer. Throws when it is not an answer at all, so the caller
 * keeps what it last heard instead of taking an icon off over a bad response.
 * A season whose icon this build cannot wear is no season for this build.
 */
export function parseIconSeason(payload: unknown): IconSeasonAnswer {
  const { season } = AnswerSchema.parse(payload);
  if (!season || !wearable(season.icon)) return { season: null };
  return { season: { ...season, icon: season.icon } };
}

export const ICON_SEASON_STORE = "app-icon:server";

export interface IconSeasonStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

/**
 * The server's answer, or the last one this phone heard when the server cannot
 * be reached. The answer carries the season's end, so a phone that stays
 * offline past it still takes the icon off. Null on a phone that has never
 * heard, which leaves the icon exactly as it is. Never throws.
 */
export async function loadIconSeason(
  fetchLive: () => Promise<unknown>,
  store: IconSeasonStore
): Promise<IconSeasonAnswer | null> {
  let live: IconSeasonAnswer;
  try {
    live = parseIconSeason(await fetchLive());
  } catch {
    return readStored(store);
  }
  await store.setItem(ICON_SEASON_STORE, JSON.stringify(live)).catch(() => {});
  return live;
}

async function readStored(
  store: IconSeasonStore
): Promise<IconSeasonAnswer | null> {
  try {
    const raw = await store.getItem(ICON_SEASON_STORE);
    return raw ? parseIconSeason(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

/** What the phone remembers about the icon on its home screen. */
export interface IconState {
  icon: AppIconChoice;
  /** When somebody last picked the icon in settings, or null if never. */
  iconChosenAt: number | null;
  /** The season whose icon is on, when the season put it there; else null. */
  iconSeason: string | null;
}

export type IconChange = Pick<IconState, "icon" | "iconSeason">;

/**
 * What a season asks of the home screen at `now`, or null to leave it alone.
 *
 * A running season puts its icon on a phone still on the usual one, unless
 * somebody picked the usual one during the season: that is them turning it
 * down. An icon somebody picked is never replaced. An icon a season put on
 * comes off when the season ends or the server stops running it, and goes
 * straight to the next season's if one has started.
 */
export function iconSeasonChange(
  state: IconState,
  season: IconSeason | null,
  now: number
): IconChange | null {
  const running =
    season !== null && now < Date.parse(season.until) ? season : null;

  if (state.iconSeason !== null) {
    if (!running) return { icon: USUAL_ICON, iconSeason: null };
    if (running.id === state.iconSeason && running.icon === state.icon) {
      return null;
    }
    return { icon: running.icon, iconSeason: running.id };
  }

  if (!running || state.icon !== USUAL_ICON) return null;
  const turnedDown =
    state.iconChosenAt !== null &&
    state.iconChosenAt >= Date.parse(running.from);
  return turnedDown ? null : { icon: running.icon, iconSeason: running.id };
}
