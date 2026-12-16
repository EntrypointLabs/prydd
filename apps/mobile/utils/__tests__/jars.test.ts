import { earlyBreakEstimate, monthsFromToday } from "@/utils/jars";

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
