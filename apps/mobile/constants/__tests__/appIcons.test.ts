import { APP_ICON_CHOICES } from "@/contexts/AppearanceContext";
import {
  APP_ICONS,
  iconsOnOffer,
  isChristmasSeason,
  isSeasonOnly,
} from "@/constants/AppIcons";

jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: {},
}));
jest.mock("nativewind", () => ({ colorScheme: { set: jest.fn() } }));
jest.mock(
  "react-native-css-interop/dist/runtime/native/appearance-observables",
  () => ({ systemColorScheme: { set: jest.fn() } })
);
jest.mock("expo-alternate-app-icons", () => ({}));

const on = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12);
type Icon = (typeof APP_ICON_CHOICES)[number];
const values = (now: Date, current: Icon, seasonIcon: Icon | null = null) =>
  iconsOnOffer(now, current, seasonIcon).map((icon) => icon.value);

describe("app icons", () => {
  it("lists every icon the app can switch to, once", () => {
    expect(APP_ICONS.map((icon) => icon.value).sort()).toEqual(
      [...APP_ICON_CHOICES].sort()
    );
  });

  it("keeps Christmas to 1 December through 6 January", () => {
    expect(isChristmasSeason(on(2026, 11, 30))).toBe(false);
    expect(isChristmasSeason(on(2026, 12, 1))).toBe(true);
    expect(isChristmasSeason(on(2026, 12, 25))).toBe(true);
    expect(isChristmasSeason(on(2027, 1, 6))).toBe(true);
    expect(isChristmasSeason(on(2027, 1, 7))).toBe(false);
  });

  it("offers the Christmas icons only over the holidays", () => {
    expect(values(on(2026, 12, 22), "black", "santa")).toEqual([
      "black",
      "white",
      "snow",
      "santa",
      "silver",
      "chrome",
      "midnight",
      "frost",
    ]);
    expect(values(on(2027, 3, 1), "black")).toEqual([
      "black",
      "white",
      "silver",
      "chrome",
      "midnight",
    ]);
  });

  it("offers Santa for as long as the server runs its season, and no longer", () => {
    // Past the phone's own Christmas, with the season still running.
    expect(values(on(2027, 1, 8), "black", "santa")).toEqual([
      "black",
      "white",
      "santa",
      "silver",
      "chrome",
      "midnight",
    ]);
    // In December, with no season running it.
    expect(values(on(2026, 12, 22), "black")).not.toContain("santa");
    expect(values(on(2026, 12, 22), "black", "snow")).not.toContain("santa");
  });

  it("keeps a Christmas icon listed for whoever is still using it", () => {
    expect(values(on(2027, 3, 1), "frost")).toContain("frost");
    expect(values(on(2027, 3, 1), "frost")).not.toContain("santa");
  });

  it("marks only the Plus icons as Plus", () => {
    expect(
      APP_ICONS.filter((icon) => icon.plus).map((icon) => icon.value)
    ).toEqual(["silver", "chrome", "midnight", "frost"]);
  });

  it("makes Santa the one icon that only a season puts on", () => {
    expect(
      APP_ICONS.filter((icon) => icon.seasonOnly).map((icon) => icon.value)
    ).toEqual(["santa"]);
    expect(isSeasonOnly("santa")).toBe(true);
    expect(isSeasonOnly("snow")).toBe(false);
  });
});
