import { homeNudges } from "@/utils/homeNudges";
import {
  runningNotices,
  lastEndBy,
  loadNotices,
  NOTICES_STORE,
  parseNotices,
  type HomeNotice,
} from "@/utils/notices";

const notice: HomeNotice = {
  id: "n1",
  kind: "security",
  title: "Watch out for fake support",
  subtitle: "Prydd never asks for your keys",
  body: ["One.", "Two."],
  link: { label: "Read more", url: "https://prydd.co/safety" },
  until: "2026-12-27T00:00:00.000Z",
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

describe("parseNotices", () => {
  it("keeps the notices it can read and drops the rest", () => {
    expect(
      parseNotices([notice, { ...notice, id: "n2", kind: "celebration" }, 7])
    ).toEqual([notice]);
    expect(parseNotices({ notices: [notice] })).toEqual([]);
  });

  it("shows a notice without its link when the link is not https", () => {
    const [parsed] = parseNotices([
      { ...notice, link: { label: "Open", url: "http://prydd.co" } },
    ]);
    expect(parsed).toEqual({ ...notice, link: null });
  });
});

describe("runningNotices", () => {
  it("drops a remembered notice once its end has passed", () => {
    const open = { ...notice, id: "open", until: null };
    const before = Date.parse("2026-12-26T23:59:00Z");
    const after = Date.parse("2026-12-27T00:00:00Z");
    expect(runningNotices([notice, open], before)).toEqual([notice, open]);
    expect(runningNotices([notice, open], after)).toEqual([open]);
  });
});

describe("lastEndBy", () => {
  const first = { ...notice, id: "first", until: "2026-12-25T00:00:00.000Z" };
  const open = { ...notice, id: "open", until: null };
  const all = [notice, open, first];
  const at = (iso: string) => Date.parse(iso);

  it("picks out the same notices as the clock itself", () => {
    for (const now of [
      at("2026-12-24T23:59:59.999Z"),
      at("2026-12-25T00:00:00Z"),
      at("2026-12-26T12:00:00Z"),
      at("2026-12-27T00:00:00Z"),
      at("2027-06-01T00:00:00Z"),
    ]) {
      expect(runningNotices(all, lastEndBy(all, now))).toEqual(
        runningNotices(all, now)
      );
    }
  });

  it("stays the same from one end to the next", () => {
    expect(lastEndBy(all, at("2026-12-24T00:00:00Z"))).toBe(0);
    expect(lastEndBy(all, at("2026-12-25T00:00:01Z"))).toBe(
      lastEndBy(all, at("2026-12-26T23:59:59Z"))
    );
    expect(lastEndBy(all, at("2026-12-27T00:00:00Z"))).toBe(
      at("2026-12-27T00:00:00Z")
    );
  });
});

describe("loadNotices", () => {
  it("returns the live answer and remembers it", async () => {
    const store = memoryStore();
    await expect(loadNotices(async () => [notice], store)).resolves.toEqual([
      notice,
    ]);
    expect(JSON.parse(store.data[NOTICES_STORE])).toEqual([notice]);
  });

  it("falls back to the last answer when the server cannot be reached", async () => {
    const store = memoryStore({ [NOTICES_STORE]: JSON.stringify([notice]) });
    const offline = async () => {
      throw new Error("offline");
    };
    await expect(loadNotices(offline, store)).resolves.toEqual([notice]);
    await expect(loadNotices(offline, memoryStore())).resolves.toEqual([]);
  });

  it("forgets a notice the server has withdrawn", async () => {
    const store = memoryStore({ [NOTICES_STORE]: JSON.stringify([notice]) });
    await expect(loadNotices(async () => [], store)).resolves.toEqual([]);
    expect(JSON.parse(store.data[NOTICES_STORE])).toEqual([]);
  });
});

describe("banner order", () => {
  it("puts a notice ahead of Wrapped, and Wrapped ahead of the rest", () => {
    const keys = homeNudges({
      notices: [notice],
      wrappedYear: 2026,
      wrappedSeen: true,
      tourPending: true,
      plus: null,
      canCreatePryddName: true,
      canInviteFriends: true,
      otherAssetsState: undefined,
      cashUsd: 0,
      earnUsd: 0,
      earnDepositsEnabled: true,
      earnApy: 4,
      currency: null,
      symbol: null,
      perUsd: undefined,
    }).map((nudge) => nudge.key);
    expect(keys.slice(0, 3)).toEqual(["notice", "wrapped", "tour"]);
  });
});
