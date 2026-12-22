import { homeNudges, type NudgeInputs } from "@/utils/homeNudges";

const base: NudgeInputs = {
  tourPending: false,
  plus: null,
  canCreatePryddName: false,
  canInviteFriends: false,
  otherAssetsState: undefined,
  cashUsd: 120,
  earnUsd: 0,
  earnDepositsEnabled: true,
  earnApy: 4.37,
  currency: "NGN",
  symbol: "₦",
  perUsd: 1530,
};

describe("homeNudges", () => {
  it("offers Earn and bank payouts to a funded Nigerian account", () => {
    expect(homeNudges(base)).toEqual([
      {
        key: "earn",
        title: "Earn up to 4.37% per year",
        subtitle: "Put your dollars into Earn",
      },
      {
        key: "bank-payout",
        title: "Send to any bank",
        subtitle: "$1 = ₦1,530.00 today",
      },
    ]);
  });

  it("keeps Earn available with an empty or unknown cash balance", () => {
    const keys = (input: NudgeInputs) => homeNudges(input).map((n) => n.key);
    expect(keys({ ...base, cashUsd: 0 })).toEqual(["earn"]);
    expect(keys({ ...base, cashUsd: null })).toEqual(["earn"]);
  });

  it("offers eligible account features even before adding cash", () => {
    expect(
      homeNudges({
        ...base,
        cashUsd: 0,
        canCreatePryddName: true,
        canInviteFriends: true,
        otherAssetsState: "off",
      }).map(({ key }) => key)
    ).toEqual(["prydd-name", "pay-with-any-token", "invite-friends", "earn"]);
  });

  it.each(["unavailable", "pending", "ready", undefined] as const)(
    "omits the pay nudge when the feature state is %s",
    (otherAssetsState) => {
      expect(
        homeNudges({ ...base, otherAssetsState }).map(({ key }) => key)
      ).not.toContain("pay-with-any-token");
    }
  );

  it("offers the tour first, and to an empty account too", () => {
    const keys = (input: NudgeInputs) => homeNudges(input).map((n) => n.key);
    expect(keys({ ...base, tourPending: true })).toEqual([
      "tour",
      "earn",
      "bank-payout",
    ]);
    expect(keys({ ...base, tourPending: true, cashUsd: 0 })).toEqual([
      "tour",
      "earn",
    ]);
    expect(keys({ ...base, tourPending: true, cashUsd: null })).toEqual([
      "tour",
      "earn",
    ]);
  });

  it("keeps Earn behind what is new once money is in it", () => {
    const keys = (input: NudgeInputs) => homeNudges(input).map((n) => n.key);
    expect(keys({ ...base, earnUsd: 10 })).toEqual(["bank-payout", "earn"]);
  });

  it("never leaves a funded account's slot empty", () => {
    expect(
      homeNudges({
        ...base,
        earnUsd: 25.53,
        currency: "GBP",
        symbol: "£",
        perUsd: 0.76,
      }).map((n) => n.key)
    ).toEqual(["earn"]);
  });

  it("names Earn without a rate when none is known", () => {
    expect(homeNudges({ ...base, earnApy: 0 })[0].title).toBe(
      "Earn on your dollars"
    );
  });

  it("offers no Earn while deposits are off", () => {
    const keys = (input: NudgeInputs) => homeNudges(input).map((n) => n.key);
    expect(keys({ ...base, earnDepositsEnabled: false })).toEqual([
      "bank-payout",
    ]);
  });

  it("offers bank payouts only where the card is in naira and priced", () => {
    const keys = (input: NudgeInputs) => homeNudges(input).map((n) => n.key);
    expect(
      keys({ ...base, currency: "GBP", symbol: "£", perUsd: 0.76 })
    ).toEqual(["earn"]);
    expect(keys({ ...base, perUsd: undefined })).toEqual(["earn"]);
  });
  describe("Prydd Plus", () => {
    const plus = (spentUsd: number, member = false) => ({
      member,
      spentUsd,
      thresholdUsd: 100,
      memberSince: member ? "2026-12-20T10:00:00.000Z" : null,
    });

    it("offers Plus after the tour, with what is left to spend", () => {
      const nudges = homeNudges({
        ...base,
        tourPending: true,
        canCreatePryddName: true,
        plus: plus(64.2),
      });
      expect(nudges.map(({ key }) => key).slice(0, 3)).toEqual([
        "tour",
        "plus",
        "prydd-name",
      ]);
      expect(nudges[1]).toEqual({
        key: "plus",
        title: "Get Prydd Plus",
        subtitle: "$35.80 to go for free transfers",
      });
    });

    it("states the whole goal before anything is spent", () => {
      expect(homeNudges({ ...base, plus: plus(0) })[0].subtitle).toBe(
        "Spend $100, get free transfers"
      );
    });

    it("leaves Plus out for members and while it is unknown", () => {
      const keys = (input: NudgeInputs) =>
        homeNudges(input).map(({ key }) => key);
      expect(keys({ ...base, plus: plus(140, true) })).not.toContain("plus");
      expect(keys({ ...base, plus: null })).not.toContain("plus");
    });
  });
});
