import {
  ICON_SEASON_STORE,
  iconSeasonChange,
  loadIconSeason,
  parseIconSeason,
  type IconSeason,
  type IconState,
} from "@/utils/iconSeason";

const christmas: IconSeason = {
  id: "christmas-2026",
  icon: "santa",
  from: "2026-12-23T23:00:00.000Z",
  until: "2027-01-09T23:00:00.000Z",
};

const at = (iso: string) => Date.parse(iso);
const CHRISTMAS_DAY = at("2026-12-25T09:00:00Z");
const AFTER = at("2027-01-10T09:00:00Z");

const untouched: IconState = {
  icon: "black",
  iconChosenAt: null,
  iconSeason: null,
  iconBeforeSeason: null,
};
const wearing: IconState = {
  ...untouched,
  icon: "santa",
  iconSeason: christmas.id,
  iconBeforeSeason: "black",
};

function memoryStore(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return {
    data,
    getItem: async (key: string) => data[key] ?? null,
    setItem: async (key: string, value: string) => {
      data[key] = value;
    },
  };
}

describe("parseIconSeason", () => {
  it("reads a running season and an answer with none", () => {
    expect(parseIconSeason({ season: christmas })).toEqual({
      season: christmas,
    });
    expect(parseIconSeason({ season: null })).toEqual({ season: null });
  });

  it("has no season when this build cannot wear the icon", () => {
    for (const icon of ["lantern", "black", "frost"]) {
      expect(parseIconSeason({ season: { ...christmas, icon } })).toEqual({
        season: null,
      });
    }
  });

  it("refuses what is not an answer", () => {
    for (const payload of [
      null,
      [],
      {},
      { season: { id: "x", icon: "santa" } },
      { season: { ...christmas, until: "next week" } },
    ]) {
      expect(() => parseIconSeason(payload)).toThrow();
    }
  });
});

describe("loadIconSeason", () => {
  const offline = async () => {
    throw new Error("offline");
  };

  it("returns the live answer and remembers it", async () => {
    const store = memoryStore();
    await expect(
      loadIconSeason(async () => ({ season: christmas }), store)
    ).resolves.toEqual({ season: christmas });
    expect(JSON.parse(store.data[ICON_SEASON_STORE])).toEqual({
      season: christmas,
    });
  });

  it("falls back to the last answer when the server cannot be reached", async () => {
    const store = memoryStore({
      [ICON_SEASON_STORE]: JSON.stringify({ season: christmas }),
    });
    await expect(loadIconSeason(offline, store)).resolves.toEqual({
      season: christmas,
    });
  });

  it("answers null on a phone that has never heard from the server", async () => {
    await expect(loadIconSeason(offline, memoryStore())).resolves.toBeNull();
  });

  it("keeps the last answer over a response it cannot read", async () => {
    const store = memoryStore({
      [ICON_SEASON_STORE]: JSON.stringify({ season: christmas }),
    });
    await expect(
      loadIconSeason(async () => ({ error: "bad gateway" }), store)
    ).resolves.toEqual({ season: christmas });
    expect(JSON.parse(store.data[ICON_SEASON_STORE])).toEqual({
      season: christmas,
    });
  });

  it("forgets a season the server has stopped running", async () => {
    const store = memoryStore({
      [ICON_SEASON_STORE]: JSON.stringify({ season: christmas }),
    });
    await expect(
      loadIconSeason(async () => ({ season: null }), store)
    ).resolves.toEqual({ season: null });
    expect(JSON.parse(store.data[ICON_SEASON_STORE])).toEqual({ season: null });
  });
});

describe("iconSeasonChange", () => {
  const worn = (before: IconState["icon"]) => ({
    icon: "santa",
    iconSeason: christmas.id,
    iconBeforeSeason: before,
  });
  const backTo = (icon: IconState["icon"]) => ({
    icon,
    iconSeason: null,
    iconBeforeSeason: null,
  });

  it("puts the season's icon on every phone, whatever icon it had", () => {
    for (const icon of ["black", "white", "midnight", "snow"] as const) {
      expect(
        iconSeasonChange({ ...untouched, icon }, christmas, CHRISTMAS_DAY)
      ).toEqual(worn(icon));
    }
  });

  it("replaces an icon picked before the season started", () => {
    const picked = {
      ...untouched,
      icon: "white" as const,
      iconChosenAt: at("2026-11-02T10:00:00Z"),
    };
    expect(iconSeasonChange(picked, christmas, CHRISTMAS_DAY)).toEqual(
      worn("white")
    );
  });

  it("leaves alone an icon picked since the season started", () => {
    for (const icon of ["black", "white", "santa"] as const) {
      const answered = {
        ...untouched,
        icon,
        iconChosenAt: at("2026-12-24T18:00:00Z"),
      };
      expect(iconSeasonChange(answered, christmas, CHRISTMAS_DAY)).toBeNull();
    }
  });

  it("does nothing more once the icon is on", () => {
    expect(iconSeasonChange(wearing, christmas, CHRISTMAS_DAY)).toBeNull();
  });

  it("takes the icon off when the season ends, even offline", () => {
    expect(
      iconSeasonChange(wearing, christmas, at(christmas.until) - 1)
    ).toBeNull();
    // The answer is the one the phone last heard; only the clock has moved.
    expect(iconSeasonChange(wearing, christmas, at(christmas.until))).toEqual(
      backTo("black")
    );
  });

  it("takes the icon off when the server stops running the season", () => {
    expect(iconSeasonChange(wearing, null, CHRISTMAS_DAY)).toEqual(
      backTo("black")
    );
  });

  it("puts back the icon the phone had before the season", () => {
    const wasMidnight = { ...wearing, iconBeforeSeason: "midnight" as const };
    expect(iconSeasonChange(wasMidnight, christmas, AFTER)).toEqual(
      backTo("midnight")
    );
  });

  it("takes Santa off after the season from somebody who picked it by hand", () => {
    const before = { ...untouched, icon: "santa" as const };
    const during = { ...before, iconChosenAt: at("2026-12-26T10:00:00Z") };
    for (const picked of [before, during]) {
      // Already what the season would put on: nothing to do while it runs.
      expect(iconSeasonChange(picked, christmas, CHRISTMAS_DAY)).toBeNull();
      // Gone with the season, whether the clock or the server ends it.
      expect(iconSeasonChange(picked, christmas, AFTER)).toEqual(
        backTo("black")
      );
      expect(iconSeasonChange(picked, null, CHRISTMAS_DAY)).toEqual(
        backTo("black")
      );
    }
  });

  it("never goes back to Santa when a season ends", () => {
    const wasSanta = { ...wearing, iconBeforeSeason: "santa" as const };
    expect(iconSeasonChange(wasSanta, null, AFTER)).toEqual(backTo("black"));
  });

  it("leaves every other icon alone when no season is running", () => {
    for (const icon of ["black", "white", "snow", "frost"] as const) {
      expect(iconSeasonChange({ ...untouched, icon }, null, AFTER)).toBeNull();
      expect(
        iconSeasonChange({ ...untouched, icon }, christmas, AFTER)
      ).toBeNull();
    }
  });

  it("moves a hand-picked Santa on to the next season's icon", () => {
    const winter: IconSeason = {
      id: "winter-2027",
      icon: "snow",
      from: "2027-01-09T23:00:00.000Z",
      until: "2027-01-15T23:00:00.000Z",
    };
    const picked = {
      ...untouched,
      icon: "santa" as const,
      iconChosenAt: at("2026-12-26T10:00:00Z"),
    };
    expect(iconSeasonChange(picked, winter, AFTER)).toEqual({
      icon: "snow",
      iconSeason: winter.id,
      iconBeforeSeason: "black",
    });
  });

  it("goes straight from one season's icon to the next, keeping what was there first", () => {
    const newYear: IconSeason = {
      id: "new-year-2027",
      icon: "snow",
      from: "2027-01-09T23:00:00.000Z",
      until: "2027-01-15T23:00:00.000Z",
    };
    const wasWhite = { ...wearing, iconBeforeSeason: "white" as const };
    expect(iconSeasonChange(wasWhite, newYear, AFTER)).toEqual({
      icon: "snow",
      iconSeason: newYear.id,
      iconBeforeSeason: "white",
    });
  });

  it("follows a season whose icon the server changed", () => {
    expect(
      iconSeasonChange(wearing, { ...christmas, icon: "snow" }, CHRISTMAS_DAY)
    ).toEqual({
      icon: "snow",
      iconSeason: christmas.id,
      iconBeforeSeason: "black",
    });
  });
});
