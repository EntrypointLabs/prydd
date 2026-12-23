import type { ActivityEntry } from "../activity";
import { getUsdcMint } from "../cluster";
import {
  buildWrapped,
  hasWrapped,
  withoutOrphan,
  wrappedNaira,
  wrappedPersona,
  wrappedSlides,
  wrappedUsd,
  wrappedYearOnOffer,
} from "../wrapped";

const USDC = getUsdcMint();
let next = 0;

function entry(over: Partial<ActivityEntry>): ActivityEntry {
  next += 1;
  return {
    id: `e${next}`,
    direction: "send",
    status: "confirmed",
    kind: "transfer",
    merchantName: null,
    mint: USDC,
    amountRaw: "10000000",
    decimals: 6,
    self: "me",
    counterparty: "friend",
    signature: `sig${next}`,
    usdValue: "10.00",
    memo: null,
    createdAt: "2026-03-05T12:00:00",
    confirmedAt: null,
    ...over,
  };
}

const ramp = (over: Partial<NonNullable<ActivityEntry["ramp"]>> = {}) =>
  ({
    orderId: "o",
    direction: "send",
    fiatCurrency: "NGN",
    fiatAmountMinor: "1500000",
    fiatDecimals: 2,
    rate: "1500",
    feeMinor: null,
    counterpartyName: "Ada Obi",
    bankName: "Kuda Microfinance Bank",
    bankCode: "090267",
    logoKey: "kuda",
    accountLast4: "1234",
    ...over,
  }) as NonNullable<ActivityEntry["ramp"]>;

describe("buildWrapped", () => {
  it("counts sends, receives and the people paid", () => {
    const stats = buildWrapped(
      [
        entry({ counterparty: "a", usdValue: "25.00" }),
        entry({ counterparty: "a", usdValue: "5.00" }),
        entry({ counterparty: "b", usdValue: "70.00" }),
        entry({ direction: "receive", usdValue: "200.00" }),
      ],
      2026
    );
    expect(stats.transactions).toBe(4);
    expect(stats.sent).toEqual({
      count: 3,
      usd: 100,
      people: 2,
      biggestUsd: 70,
    });
    expect(stats.received).toEqual({ count: 1, usd: 200 });
    expect(stats.movedUsd).toBe(300);
    expect(stats.activeDays).toBe(1);
  });

  it("leaves out what did not happen, fees, refunds and other years", () => {
    const stats = buildWrapped(
      [
        entry({ status: "pending" }),
        entry({ status: "failed" }),
        entry({ fee: true }),
        entry({ kind: "security" }),
        entry({ createdAt: "2025-12-31T12:00:00" }),
        entry({ direction: "receive", ramp: ramp({ refund: true }) }),
      ],
      2026
    );
    expect(stats.transactions).toBe(0);
    expect(stats.busiestMonth).toBeNull();
    expect(hasWrapped(stats)).toBe(false);
  });

  it("dates a movement by when it confirmed", () => {
    const stats = buildWrapped(
      [
        entry({
          createdAt: "2025-12-31T23:59:00",
          confirmedAt: "2026-01-01T00:01:00",
        }),
      ],
      2026
    );
    expect(stats.months[0]).toBe(1);
  });

  it("finds the busiest month", () => {
    const stats = buildWrapped(
      [
        entry({ createdAt: "2026-02-01T12:00:00" }),
        entry({ createdAt: "2026-10-01T12:00:00" }),
        entry({ createdAt: "2026-10-09T12:00:00" }),
      ],
      2026
    );
    expect(stats.busiestMonth).toBe(9);
    expect(stats.activeDays).toBe(3);
    expect(stats.firstAt).toBe(new Date("2026-02-01T12:00:00").toISOString());
  });

  it("adds up bank sends in naira and names the bank used most", () => {
    const stats = buildWrapped(
      [
        entry({ ramp: ramp() }),
        entry({ ramp: ramp({ accountLast4: "9999" }) }),
        entry({
          ramp: ramp({
            bankName: "GTBank",
            bankCode: "058",
            logoKey: "gtbank",
          }),
        }),
      ],
      2026
    );
    expect(stats.bank.count).toBe(3);
    expect(stats.bank.naira).toBe(45000);
    expect(stats.bank.top).toMatchObject({ logoKey: "kuda", count: 2 });
    expect(stats.sent.people).toBe(3);
  });

  it("counts a token sold to a bank as a bank send, not a swap", () => {
    const side = { mint: "SOL", amountRaw: "1", decimals: 9, symbol: "SOL" };
    const stats = buildWrapped(
      [
        entry({
          ramp: ramp(),
          swap: {
            pay: side,
            receive: { ...side, mint: USDC, symbol: "USDC" },
            venues: [],
          },
        }),
      ],
      2026
    );
    expect(stats.swaps.count).toBe(0);
    expect(stats.bank.count).toBe(1);
  });

  it("leaves out a bank send whose naira never arrived", () => {
    const send = (orderStatus: string) =>
      entry({ ramp: ramp({ orderStatus } as never), usdValue: "10.00" });
    const stats = buildWrapped(
      [send("completed"), send("returned"), send("failed"), send("expired")],
      2026
    );
    expect(stats.bank.count).toBe(1);
    expect(stats.transactions).toBe(1);
    expect(stats.movedUsd).toBe(10);
  });

  it("names the Merchant paid most often, by dollars on a tie", () => {
    const stats = buildWrapped(
      [
        entry({ kind: "payment", merchantName: "Sabi", usdValue: "5.00" }),
        entry({ kind: "payment", merchantName: "Jumia", usdValue: "40.00" }),
      ],
      2026
    );
    expect(stats.payments).toMatchObject({ count: 2, usd: 45, merchants: 2 });
    expect(stats.payments.top?.name).toBe("Jumia");
    expect(stats.sent.count).toBe(0);
  });

  it("counts a swap once and names the token traded most", () => {
    const usdc = { mint: USDC, amountRaw: "1", decimals: 6, symbol: "USDC" };
    const btc = { mint: "BTC", amountRaw: "1", decimals: 8, symbol: "BTC" };
    const sol = { mint: "SOL", amountRaw: "1", decimals: 9, symbol: "SOL" };
    const swap = (pay: typeof usdc, receive: typeof usdc) =>
      entry({ isSwap: true, swap: { pay, receive, venues: [] } });
    const stats = buildWrapped(
      [swap(usdc, btc), swap(btc, usdc), swap(usdc, sol)],
      2026
    );
    expect(stats.swaps.count).toBe(3);
    expect(stats.swaps.top).toMatchObject({ symbol: "BTC", count: 2 });
    expect(stats.movedUsd).toBe(0);
  });

  it("counts the two legs of an unsummarised swap once", () => {
    const stats = buildWrapped(
      [
        entry({ isSwap: true, signature: "same" }),
        entry({ isSwap: true, signature: "same", direction: "receive" }),
      ],
      2026
    );
    expect(stats.swaps.count).toBe(1);
    expect(stats.transactions).toBe(1);
  });

  it("adds up Earn deposits and ignores withdrawals", () => {
    const earn = (action: "deposit" | "redeem", usdValue: string) =>
      entry({
        earn: { provider: "kamino", action, amountRaw: "1", usdValue },
      });
    const stats = buildWrapped(
      [
        earn("deposit", "150.00"),
        earn("deposit", "50.00"),
        earn("redeem", "80"),
      ],
      2026
    );
    expect(stats.earn).toEqual({ deposits: 2, depositedUsd: 200 });
    expect(stats.transactions).toBe(3);
    expect(stats.sent.count).toBe(0);
  });
});

describe("wrappedPersona", () => {
  const base = buildWrapped([], 2026);

  it("follows the habit that stood out", () => {
    expect(
      wrappedPersona({ ...base, bank: { count: 9, naira: 1, top: null } }).key
    ).toBe("bridge");
    expect(
      wrappedPersona({ ...base, swaps: { count: 4, top: null } }).key
    ).toBe("trader");
    expect(
      wrappedPersona({ ...base, received: { count: 2, usd: 1 } }).key
    ).toBe("collector");
  });
});

describe("wrappedYearOnOffer", () => {
  it("offers the year in December and the January after", () => {
    expect(wrappedYearOnOffer(new Date(2026, 11, 1))).toBe(2026);
    expect(wrappedYearOnOffer(new Date(2027, 0, 31))).toBe(2026);
    expect(wrappedYearOnOffer(new Date(2027, 1, 1))).toBeNull();
    expect(wrappedYearOnOffer(new Date(2026, 10, 30))).toBeNull();
  });
});

describe("headline figures", () => {
  it("drops cents above a thousand dollars", () => {
    expect(wrappedUsd(12480.4)).toBe("$12,480");
    expect(wrappedUsd(84.2)).toBe("$84.20");
    expect(wrappedUsd(650)).toBe("$650");
  });

  it("shortens naira", () => {
    expect(wrappedNaira(2_430_000)).toBe("₦2.4m");
    expect(wrappedNaira(18_200_000)).toBe("₦18m");
    expect(wrappedNaira(850_400)).toBe("₦850k");
    expect(wrappedNaira(9500)).toBe("₦9,500");
  });
});

describe("wrappedSlides", () => {
  const december = (day: number, over: Partial<ActivityEntry> = {}) =>
    entry({
      createdAt: `2026-12-${String(day).padStart(2, "0")}T12:00:00`,
      ...over,
    });

  it("tells a beta December by its weekdays, never by a busiest month", () => {
    // The 4th, 11th and 18th of December 2026 are Fridays.
    const stats = buildWrapped(
      [4, 4, 11, 11, 18, 7, 9].map((day) => december(day)),
      2026
    );
    const slides = wrappedSlides(stats);
    const joined = slides.find((slide) => slide.kind === "joined");
    const rhythm = slides.find((slide) => slide.kind === "rhythm");
    expect(joined).toMatchObject({ month: "Dec", day: "4" });
    expect(rhythm).toMatchObject({ headline: "Fridays" });
    expect(rhythm?.kind === "rhythm" && rhythm.bars).toHaveLength(7);
  });

  it("gives someone who only received a story with no sending pages", () => {
    const stats = buildWrapped(
      [14, 15, 16, 17].map((day) =>
        december(day, { direction: "receive", usdValue: "30.00" })
      ),
      2026
    );
    const slides = wrappedSlides(stats);
    const ids = slides.map((slide) =>
      slide.kind === "figure" || slide.kind === "mark" ? slide.id : slide.kind
    );
    expect(ids).not.toEqual(
      expect.arrayContaining(["people", "bank", "merchant", "token", "earn"])
    );
    expect(ids).toEqual(expect.arrayContaining(["received", "persona"]));
    expect(wrappedPersona(stats).key).toBe("collector");
    const moved = slides.find((slide) => slide.kind === "moved");
    expect(moved?.kind === "moved" && moved.parts).toEqual([
      expect.objectContaining({ label: "Received", value: "$120" }),
    ]);
  });
});

describe("withoutOrphan", () => {
  it("keeps the last two words of a sentence on one line", () => {
    expect(withoutOrphan("Money finds its way to you.")).toBe(
      "Money finds its way to\u00A0you."
    );
  });

  it("leaves one and two word labels alone", () => {
    expect(withoutOrphan("Received")).toBe("Received");
    expect(withoutOrphan("Money moves")).toBe("Money moves");
  });
});
