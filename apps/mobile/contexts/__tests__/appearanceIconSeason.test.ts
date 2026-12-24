/*
 * The phone has to remember who put the icon on the home screen: the Consumer
 * in settings, or a season. Only a season's icon comes off when it ends, and
 * only a pick made in settings turns a season down.
 */
import React from "react";
import TestRenderer, { act } from "react-test-renderer";

import {
  AppearanceProvider,
  loadAppearance,
  useAppearance,
} from "@/contexts/AppearanceContext";
import { applyAppIcon } from "@/utils/appIcon";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// What a build from before seasons left behind.
const mockSaved: Record<string, string> = {
  "appearance.v1": JSON.stringify({ theme: "monochrome", icon: "white" }),
};
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: {
    getItem: (key: string) => Promise.resolve(mockSaved[key] ?? null),
    setItem: (key: string, value: string) => {
      mockSaved[key] = value;
      return Promise.resolve();
    },
  },
}));
jest.mock("nativewind", () => ({ colorScheme: { set: jest.fn() } }));
jest.mock(
  "react-native-css-interop/dist/runtime/native/appearance-observables",
  () => ({ systemColorScheme: { set: jest.fn() } })
);
jest.mock("@/utils/appIcon", () => ({ applyAppIcon: jest.fn() }));

const applied = applyAppIcon as jest.Mock;
const saved = () => JSON.parse(mockSaved["appearance.v1"]);

type Value = ReturnType<typeof useAppearance>;

async function mount() {
  await loadAppearance();
  const seen: { current: Value | null } = { current: null };
  function Probe() {
    seen.current = useAppearance();
    return null;
  }
  act(() => {
    TestRenderer.create(
      React.createElement(AppearanceProvider, null, React.createElement(Probe))
    );
  });
  return () => seen.current as Value;
}

describe("who put the icon on", () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date("2026-12-25T09:00:00Z") });
    applied.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => jest.useRealTimers());

  it("is remembered apart for a season and for a pick in settings", async () => {
    const appearance = await mount();
    expect(appearance()).toMatchObject({
      icon: "white",
      iconChosenAt: null,
      iconSeason: null,
      iconBeforeSeason: null,
    });

    // A season puts its icon on: no pick is recorded, the old icon is kept.
    await act(() =>
      appearance().setSeasonalIcon({
        icon: "santa",
        iconSeason: "christmas-2026",
        iconBeforeSeason: "white",
      })
    );
    expect(applied).toHaveBeenLastCalledWith("santa");
    expect(saved()).toMatchObject({
      icon: "santa",
      iconChosenAt: null,
      iconSeason: "christmas-2026",
      iconBeforeSeason: "white",
    });

    // The Consumer picks black in settings: theirs now, and timed. The season
    // has nothing left to put back.
    await act(() => appearance().setIcon("black"));
    expect(applied).toHaveBeenLastCalledWith("black");
    expect(saved()).toMatchObject({
      icon: "black",
      iconChosenAt: Date.parse("2026-12-25T09:00:00Z"),
      iconSeason: null,
      iconBeforeSeason: null,
    });
  });

  it("records nothing when the phone refuses a season's icon", async () => {
    const appearance = await mount();
    const before = saved();
    applied.mockRejectedValueOnce(new Error("refused"));

    await act(async () => {
      await expect(
        appearance().setSeasonalIcon({
          icon: "snow",
          iconSeason: "winter",
          iconBeforeSeason: "black",
        })
      ).rejects.toThrow("refused");
    });
    expect(saved()).toEqual(before);
  });
});
