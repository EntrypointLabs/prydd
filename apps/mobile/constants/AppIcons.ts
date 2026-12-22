import type { ImageSourcePropType } from "react-native";

import type { AppIconChoice } from "@/contexts/AppearanceContext";

export interface AppIconOption {
  value: AppIconChoice;
  label: string;
  preview: ImageSourcePropType;
  /** Only Prydd Plus members can switch to it. */
  plus: boolean;
  /** Offered only over the holidays. */
  christmas: boolean;
}

export const APP_ICONS: readonly AppIconOption[] = [
  {
    value: "black",
    label: "Black",
    preview: require("@/assets/images/app-icons/preview/black.png"),
    plus: false,
    christmas: false,
  },
  {
    value: "white",
    label: "White",
    preview: require("@/assets/images/app-icons/preview/white.png"),
    plus: false,
    christmas: false,
  },
  {
    value: "snow",
    label: "Snow",
    preview: require("@/assets/images/app-icons/preview/snow.png"),
    plus: false,
    christmas: true,
  },
  {
    value: "santa",
    label: "Santa",
    preview: require("@/assets/images/app-icons/preview/santa.png"),
    plus: false,
    christmas: true,
  },
  {
    value: "silver",
    label: "Silver",
    preview: require("@/assets/images/app-icons/preview/silver.png"),
    plus: true,
    christmas: false,
  },
  {
    value: "chrome",
    label: "Chrome",
    preview: require("@/assets/images/app-icons/preview/chrome.png"),
    plus: true,
    christmas: false,
  },
  {
    value: "midnight",
    label: "Midnight",
    preview: require("@/assets/images/app-icons/preview/midnight.png"),
    plus: true,
    christmas: false,
  },
  {
    value: "frost",
    label: "Frost",
    preview: require("@/assets/images/app-icons/preview/frost.png"),
    plus: true,
    christmas: true,
  },
];

/** From 1 December to 6 January, on the phone's own calendar. */
export function isChristmasSeason(now: Date): boolean {
  return now.getMonth() === 11 || (now.getMonth() === 0 && now.getDate() <= 6);
}

/**
 * The icons to list. Christmas icons leave the list after the season, except
 * the one already on the home screen, so nobody loses the icon they chose.
 */
export function iconsOnOffer(
  now: Date,
  current: AppIconChoice
): AppIconOption[] {
  return APP_ICONS.filter(
    (icon) =>
      !icon.christmas || isChristmasSeason(now) || icon.value === current
  );
}

export function appIconLabel(value: AppIconChoice): string {
  return APP_ICONS.find((icon) => icon.value === value)?.label ?? "Black";
}
