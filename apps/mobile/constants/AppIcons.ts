import type { ImageSourcePropType } from "react-native";

import type { AppIconChoice } from "@/contexts/AppearanceContext";

export interface AppIconOption {
  value: AppIconChoice;
  label: string;
  preview: ImageSourcePropType;
  /** Only Prydd Plus members can switch to it. */
  plus: boolean;
  /** Offered only over the holidays, by the phone's own calendar. */
  christmas: boolean;
  /**
   * There only while the server runs a season with it. It goes on every phone
   * for the season and comes off every phone after, so nobody keeps it.
   */
  seasonOnly: boolean;
}

export const APP_ICONS: readonly AppIconOption[] = [
  {
    value: "black",
    label: "Black",
    preview: require("@/assets/images/app-icons/preview/black.png"),
    plus: false,
    christmas: false,
    seasonOnly: false,
  },
  {
    value: "white",
    label: "White",
    preview: require("@/assets/images/app-icons/preview/white.png"),
    plus: false,
    christmas: false,
    seasonOnly: false,
  },
  {
    value: "snow",
    label: "Snow",
    preview: require("@/assets/images/app-icons/preview/snow.png"),
    plus: false,
    christmas: true,
    seasonOnly: false,
  },
  {
    value: "santa",
    label: "Santa",
    preview: require("@/assets/images/app-icons/preview/santa.png"),
    plus: false,
    christmas: true,
    seasonOnly: true,
  },
  {
    value: "silver",
    label: "Silver",
    preview: require("@/assets/images/app-icons/preview/silver.png"),
    plus: true,
    christmas: false,
    seasonOnly: false,
  },
  {
    value: "chrome",
    label: "Chrome",
    preview: require("@/assets/images/app-icons/preview/chrome.png"),
    plus: true,
    christmas: false,
    seasonOnly: false,
  },
  {
    value: "midnight",
    label: "Midnight",
    preview: require("@/assets/images/app-icons/preview/midnight.png"),
    plus: true,
    christmas: false,
    seasonOnly: false,
  },
  {
    value: "frost",
    label: "Frost",
    preview: require("@/assets/images/app-icons/preview/frost.png"),
    plus: true,
    christmas: true,
    seasonOnly: false,
  },
];

/** From 1 December to 6 January, on the phone's own calendar. */
export function isChristmasSeason(now: Date): boolean {
  return now.getMonth() === 11 || (now.getMonth() === 0 && now.getDate() <= 6);
}

/**
 * The icons to list. Christmas icons leave the list after the holidays, except
 * the one already on the home screen, so nobody loses the icon they chose. A
 * season-only icon is listed while `seasonIcon`, the icon of the season the
 * server is running, is that icon.
 */
export function iconsOnOffer(
  now: Date,
  current: AppIconChoice,
  seasonIcon: AppIconChoice | null
): AppIconOption[] {
  const offered = (icon: AppIconOption) =>
    icon.seasonOnly
      ? icon.value === seasonIcon
      : !icon.christmas || isChristmasSeason(now);
  return APP_ICONS.filter((icon) => offered(icon) || icon.value === current);
}

/** Whether only a season may put this icon on a home screen. */
export function isSeasonOnly(value: AppIconChoice): boolean {
  return APP_ICONS.some((icon) => icon.value === value && icon.seasonOnly);
}

export function appIconLabel(value: AppIconChoice): string {
  return APP_ICONS.find((icon) => icon.value === value)?.label ?? "Black";
}
