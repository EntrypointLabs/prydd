import { z } from "zod";

import { APP_ICONS, isSeasonOnly } from "@/constants/AppIcons";
import type { AppIconChoice } from "@/contexts/AppearanceContext";

/**
 * A season the server is running: for as long as it lasts, its icon stands in
 * for whichever icon the home screen had, until the Consumer picks another.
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
  /** The icon that season took the place of, to put back when it ends. */
  iconBeforeSeason: AppIconChoice | null;
}

export type IconChange = Pick<
  IconState,
  "icon" | "iconSeason" | "iconBeforeSeason"
>;

/** The season in an answer, unless its end has passed. */
function runningSeason(
  season: IconSeason | null,
  now: number
): IconSeason | null {
  return season !== null && now < Date.parse(season.until) ? season : null;
}

/** The icon of the season running at `now`, for the picker to offer. */
export function runningSeasonIcon(
  answer: IconSeasonAnswer | null,
  now: number
): AppIconChoice | null {
  return runningSeason(answer?.season ?? null, now)?.icon ?? null;
}

/** An icon to go back to: never one that only a season may put on. */
function kept(icon: AppIconChoice | null): AppIconChoice {
  return icon !== null && !isSeasonOnly(icon) ? icon : USUAL_ICON;
}

/**
 * What a season asks of the home screen at `now`, or null to leave it alone.
 *
 * A running season puts its icon on every phone, whatever icon was there, and
 * remembers that one. Picking an icon in settings after the season has started
 * is the Consumer's answer to it, and the season does not put its own back.
 * When the season ends, or the server stops running it, a phone still wearing
 * its icon gets back the one it had before, or goes straight to the next
 * season's if one has started.
 *
 * A season-only icon is gone once no season is running it, for whoever has it
 * and however it got there: put on by the season or picked by hand.
 */
export function iconSeasonChange(
  state: IconState,
  season: IconSeason | null,
  now: number
): IconChange | null {
  const running = runningSeason(season, now);

  if (state.iconSeason !== null) {
    if (!running) {
      return {
        icon: kept(state.iconBeforeSeason),
        iconSeason: null,
        iconBeforeSeason: null,
      };
    }
    if (running.id === state.iconSeason && running.icon === state.icon) {
      return null;
    }
    return {
      icon: running.icon,
      iconSeason: running.id,
      iconBeforeSeason: state.iconBeforeSeason,
    };
  }

  const gone = isSeasonOnly(state.icon) && running?.icon !== state.icon;
  const own = gone ? USUAL_ICON : state.icon;
  const answered =
    !gone &&
    running !== null &&
    state.iconChosenAt !== null &&
    state.iconChosenAt >= Date.parse(running.from);

  if (running && !answered && own !== running.icon) {
    return {
      icon: running.icon,
      iconSeason: running.id,
      iconBeforeSeason: own,
    };
  }
  return gone ? { icon: own, iconSeason: null, iconBeforeSeason: null } : null;
}
