/*
 * A season changes the home-screen icon with nobody tapping anything, so what
 * matters is when. iOS is only asked once the Consumer is in and looking at
 * the app. Android closes an app whose icon changes under it, so there it
 * waits for the app to leave the screen.
 */
import React from "react";
import TestRenderer, { act } from "react-test-renderer";

import { SeasonalIconWatch } from "@/components/SeasonalIconWatch";
import type { IconChange, IconSeasonAnswer } from "@/utils/iconSeason";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const mockPhone = {
  os: "ios",
  state: "active",
  listeners: [] as ((state: string) => void)[],
};
const mockApp = {
  answer: null as IconSeasonAnswer | null,
  locked: false,
  signedIn: true as boolean | null,
  segments: ["(tabs)"] as string[],
  promptOpen: false,
  icon: "black",
  iconChosenAt: null as number | null,
  iconSeason: null as string | null,
  iconBeforeSeason: null as string | null,
  setSeasonalIcon: jest.fn<Promise<void>, [IconChange]>(),
};

jest.mock("react-native", () => ({
  AppState: {
    get currentState() {
      return mockPhone.state;
    },
    addEventListener: (_: string, listener: (state: string) => void) => {
      mockPhone.listeners.push(listener);
      return { remove: () => undefined };
    },
  },
  Platform: {
    get OS() {
      return mockPhone.os;
    },
  },
}));
jest.mock("expo-router", () => ({ useSegments: () => mockApp.segments }));
jest.mock("@/hooks/useIconSeason", () => ({
  useIconSeason: () => mockApp.answer,
}));
jest.mock("@/contexts/AppearanceContext", () => ({
  useAppearance: () => ({
    icon: mockApp.icon,
    iconChosenAt: mockApp.iconChosenAt,
    iconSeason: mockApp.iconSeason,
    iconBeforeSeason: mockApp.iconBeforeSeason,
    setSeasonalIcon: mockApp.setSeasonalIcon,
  }),
}));
jest.mock("@/contexts/AppLockContext", () => ({
  useAppLock: () => ({ isLocked: mockApp.locked }),
}));
jest.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ isAuthenticated: mockApp.signedIn }),
}));
jest.mock("@/utils/systemPrompt", () => ({
  isSystemPromptOpen: () => mockApp.promptOpen,
}));

const christmas: IconSeasonAnswer = {
  season: {
    id: "christmas-2026",
    icon: "santa",
    from: "2026-12-23T23:00:00.000Z",
    until: "2027-01-09T23:00:00.000Z",
  },
};
const WORN = {
  icon: "santa",
  iconSeason: "christmas-2026",
  iconBeforeSeason: "black",
};

function mount() {
  const tree = () => React.createElement(SeasonalIconWatch);
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(tree());
  });
  return { rerender: () => act(() => renderer.update(tree())) };
}

function phoneGoes(state: string) {
  mockPhone.state = state;
  act(() => mockPhone.listeners.forEach((listener) => listener(state)));
}

const wait = (ms: number) => act(() => jest.advanceTimersByTime(ms));

beforeEach(() => {
  jest.useFakeTimers({ now: new Date("2026-12-25T09:00:00Z") });
  Object.assign(mockPhone, { os: "ios", state: "active", listeners: [] });
  Object.assign(mockApp, {
    answer: christmas,
    locked: false,
    signedIn: true,
    segments: ["(tabs)"],
    promptOpen: false,
    icon: "black",
    iconChosenAt: null,
    iconSeason: null,
    iconBeforeSeason: null,
  });
  mockApp.setSeasonalIcon.mockReset().mockResolvedValue(undefined);
});

afterEach(() => jest.useRealTimers());

describe("on iOS", () => {
  it("puts the icon on a moment after the app is in front and unlocked", () => {
    mount();
    expect(mockApp.setSeasonalIcon).not.toHaveBeenCalled();

    wait(1000);
    expect(mockApp.setSeasonalIcon).toHaveBeenCalledTimes(1);
    expect(mockApp.setSeasonalIcon).toHaveBeenCalledWith(WORN);
  });

  it("waits behind the lock screen until it is answered", () => {
    mockApp.locked = true;
    const { rerender } = mount();
    wait(5000);
    expect(mockApp.setSeasonalIcon).not.toHaveBeenCalled();

    mockApp.locked = false;
    rerender();
    wait(1000);
    expect(mockApp.setSeasonalIcon).toHaveBeenCalledWith(WORN);
  });

  it("leaves a phone nobody is signed in on alone", () => {
    for (const signedIn of [false, null]) {
      mockApp.signedIn = signedIn;
      mount();
      wait(5000);
    }
    expect(mockApp.setSeasonalIcon).not.toHaveBeenCalled();
  });

  it("waits until the Consumer is back on a tab", () => {
    mockApp.segments = ["(send)", "amount"];
    const { rerender } = mount();
    wait(5000);
    expect(mockApp.setSeasonalIcon).not.toHaveBeenCalled();

    mockApp.segments = ["(tabs)", "settings"];
    rerender();
    wait(1000);
    expect(mockApp.setSeasonalIcon).toHaveBeenCalledWith(WORN);
  });

  it("does not ask while the app is out of sight", () => {
    mount();
    phoneGoes("inactive");
    wait(5000);
    phoneGoes("background");
    wait(5000);
    expect(mockApp.setSeasonalIcon).not.toHaveBeenCalled();

    phoneGoes("active");
    wait(1000);
    expect(mockApp.setSeasonalIcon).toHaveBeenCalledTimes(1);
  });

  it("does not ask over a prompt the app raised, and asks on the next return", () => {
    mockApp.promptOpen = true;
    mount();
    wait(5000);
    expect(mockApp.setSeasonalIcon).not.toHaveBeenCalled();

    mockApp.promptOpen = false;
    phoneGoes("inactive");
    phoneGoes("active");
    wait(1000);
    expect(mockApp.setSeasonalIcon).toHaveBeenCalledTimes(1);
  });

  it("asks once while iOS is still answering", () => {
    mockApp.setSeasonalIcon.mockReturnValue(new Promise(() => undefined));
    mount();
    wait(1000);
    // The alert iOS shows takes the app out of the foreground and back.
    phoneGoes("inactive");
    phoneGoes("active");
    wait(1000);
    expect(mockApp.setSeasonalIcon).toHaveBeenCalledTimes(1);
  });

  it("asks again on the next return after iOS refuses", async () => {
    mockApp.setSeasonalIcon.mockRejectedValueOnce(new Error("busy"));
    mount();
    wait(1000);
    await act(async () => undefined);

    phoneGoes("background");
    phoneGoes("active");
    wait(1000);
    expect(mockApp.setSeasonalIcon).toHaveBeenCalledTimes(2);
  });

  it("puts the old icon back once the season is over", () => {
    Object.assign(mockApp, {
      icon: "santa",
      iconSeason: "christmas-2026",
      iconBeforeSeason: "white",
    });
    jest.setSystemTime(new Date("2027-01-10T09:00:00Z"));
    mount();
    wait(1000);
    expect(mockApp.setSeasonalIcon).toHaveBeenCalledWith({
      icon: "white",
      iconSeason: null,
      iconBeforeSeason: null,
    });
  });
});

describe("on Android", () => {
  beforeEach(() => {
    mockPhone.os = "android";
  });

  it("leaves the icon alone while the app is on screen", () => {
    mount();
    wait(60_000);
    expect(mockApp.setSeasonalIcon).not.toHaveBeenCalled();
  });

  it("changes it as the app goes to the background", () => {
    mount();
    phoneGoes("background");
    expect(mockApp.setSeasonalIcon).toHaveBeenCalledTimes(1);
    expect(mockApp.setSeasonalIcon).toHaveBeenCalledWith(WORN);
  });

  it("leaves it for later when the app is left in the middle of something", () => {
    mockApp.segments = ["(send)", "amount"];
    const { rerender } = mount();
    phoneGoes("background");
    expect(mockApp.setSeasonalIcon).not.toHaveBeenCalled();

    phoneGoes("active");
    mockApp.segments = ["(tabs)"];
    rerender();
    phoneGoes("background");
    expect(mockApp.setSeasonalIcon).toHaveBeenCalledTimes(1);
  });

  it("holds off when a passkey sheet or prompt is what covered the app", () => {
    mount();
    mockApp.promptOpen = true;
    phoneGoes("background");
    expect(mockApp.setSeasonalIcon).not.toHaveBeenCalled();

    mockApp.promptOpen = false;
    phoneGoes("active");
    phoneGoes("background");
    expect(mockApp.setSeasonalIcon).toHaveBeenCalledTimes(1);
  });
});

describe("on either", () => {
  it("does nothing until the phone has heard from the server", () => {
    mockApp.answer = null;
    mount();
    wait(5000);
    expect(mockApp.setSeasonalIcon).not.toHaveBeenCalled();
  });

  it("takes Santa off somebody who picked it by hand, once the season is over", () => {
    mockApp.icon = "santa";
    mockApp.answer = { season: null };
    mount();
    wait(1000);
    expect(mockApp.setSeasonalIcon).toHaveBeenCalledWith({
      icon: "black",
      iconSeason: null,
      iconBeforeSeason: null,
    });
  });

  it("replaces an icon picked before the season", () => {
    mockApp.icon = "midnight";
    mount();
    wait(1000);
    expect(mockApp.setSeasonalIcon).toHaveBeenCalledWith({
      ...WORN,
      iconBeforeSeason: "midnight",
    });
  });

  it("leaves alone an icon picked since the season started", () => {
    mockApp.icon = "white";
    mockApp.iconChosenAt = Date.parse("2026-12-24T18:00:00Z");
    mount();
    wait(5000);
    expect(mockApp.setSeasonalIcon).not.toHaveBeenCalled();
  });
});
