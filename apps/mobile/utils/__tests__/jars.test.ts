import {
  earlyBreakEstimate,
  jarWithdrawal,
  monthsFromToday,
} from "@/utils/jars";

describe("jarWithdrawal", () => {
  it("empties a jar whose balance has fractions of a cent", () => {
    for (const typed of [10, 10.01])
      expect(jarWithdrawal(typed, "10000123")).toEqual({
        all: true,
        over: false,
        minor: 10_000_123n,
      });
    expect(jarWithdrawal(0.01, "4000")).toEqual({
      all: true,
      over: false,
      minor: 4_000n,
    });
  });

  it("takes only what was typed below that, and nothing above it", () => {
    expect(jarWithdrawal(9.99, "10000123")).toEqual({
      all: false,
      over: false,
      minor: 9_990_000n,
    });
    expect(jarWithdrawal(10.02, "10000123").over).toBe(true);
    expect(jarWithdrawal(10.01, "10000000").over).toBe(true);
    expect(jarWithdrawal(0, "10000123").all).toBe(false);
  });
});

describe("earlyBreakEstimate", () => {
  it("charges the interest this share earned plus 1%, and pads the ceiling", () => {
    // $100 of a $200 jar that earned $8: $4 of interest plus $1.
    const { estimate, ceiling } = earlyBreakEstimate(100_000_000n, {
      valueMinor: "200000000",
      earnedMinor: "8000000",
    });
    expect(estimate).toBe(5_000_000n);
    expect(ceiling).toBe(5_100_000n);
  });

  it("is only the 1% when nothing was earned", () => {
    const { estimate, ceiling } = earlyBreakEstimate(10_000_000n, {
      valueMinor: "10000000",
      earnedMinor: "0",
    });
    expect(estimate).toBe(100_000n);
    expect(ceiling).toBe(110_000n);
  });
});

it("counts keep-until months in UTC days", () => {
  expect(monthsFromToday(3, new Date("2026-12-16T23:30:00Z"))).toBe(
    "2027-03-16"
  );
});
