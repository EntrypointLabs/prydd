import { koboPerDollar, koboToUsdcMinor, usdcMinorToKobo } from "../naira-rate";

const quote = (micro: string, kobo: string) => ({
  debit: { amountMinor: micro },
  credit: { amountMinor: kobo },
});

describe("naira rate", () => {
  it("reads the rate off a quote", () => {
    // ₦10,000 for $6.896552 is ₦1,450 to the dollar.
    expect(koboPerDollar(quote("6896552", "1000000"))).toBe(145000n);
  });

  it("has no rate for an empty quote", () => {
    expect(koboPerDollar(quote("0", "1000000"))).toBeNull();
  });

  it("converts both ways", () => {
    expect(koboToUsdcMinor(1_450_000n, 145_000n)).toBe(10_000_000n);
    expect(usdcMinorToKobo(50_010_000n, 145_000n)).toBe(7_251_400n);
  });
});
