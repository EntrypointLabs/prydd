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
};
const wearing: IconState = {
  ...untouched,
  icon: "santa",
  iconSeason: christmas.id,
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
  const worn = { icon: "santa", iconSeason: christmas.id };
  const takenOff = { icon: "black", iconSeason: null };

  it("puts the season's icon on a phone nobody picked an icon for", () => {
    expect(iconSeasonChange(untouched, christmas, CHRISTMAS_DAY)).toEqual(worn);
  });

  it("counts black picked before the season as the usual icon", () => {
    const picked = { ...untouched, iconChosenAt: at("2026-11-02T10:00:00Z") };
    expect(iconSeasonChange(picked, christmas, CHRISTMAS_DAY)).toEqual(worn);
  });

  it("leaves black alone when it was picked during the season", () => {
    const turnedDown = {
      ...untouched,
      iconChosenAt: at("2026-12-24T18:00:00Z"),
    };
    expect(iconSeasonChange(turnedDown, christmas, CHRISTMAS_DAY)).toBeNull();
  });

  it("never replaces an icon somebody picked", () => {
    for (const icon of ["white", "midnight", "snow", "santa"] as const) {
      const picked = { ...untouched, icon };
      expect(iconSeasonChange(picked, christmas, CHRISTMAS_DAY)).toBeNull();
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
      takenOff
    );
  });

  it("takes the icon off when the server stops running the season", () => {
    expect(iconSeasonChange(wearing, null, CHRISTMAS_DAY)).toEqual(takenOff);
  });

  it("keeps a Christmas icon somebody picked after the season", () => {
    const picked = { ...untouched, icon: "santa" as const };
    expect(iconSeasonChange(picked, null, AFTER)).toBeNull();
    expect(iconSeasonChange(picked, christmas, AFTER)).toBeNull();
  });

  it("leaves a phone on the usual icon alone when no season is running", () => {
    expect(iconSeasonChange(untouched, null, AFTER)).toBeNull();
    expect(iconSeasonChange(untouched, christmas, AFTER)).toBeNull();
  });

  it("goes straight from one season's icon to the next", () => {
    const newYear: IconSeason = {
      id: "new-year-2027",
      icon: "snow",
      from: "2027-01-09T23:00:00.000Z",
      until: "2027-01-15T23:00:00.000Z",
    };
    expect(iconSeasonChange(wearing, newYear, AFTER)).toEqual({
      icon: "snow",
      iconSeason: newYear.id,
    });
  });

  it("follows a season whose icon the server changed", () => {
    expect(
      iconSeasonChange(wearing, { ...christmas, icon: "snow" }, CHRISTMAS_DAY)
    ).toEqual({ icon: "snow", iconSeason: christmas.id });
  });
});
