import {
  PlusStatusSchema,
  formatMemberMonth,
  formatUsd,
  plusProgress,
  plusRemainingUsd,
} from "@/utils/plus";

const status = (spentUsd: number, member = false) => ({
  member,
  spentUsd,
  thresholdUsd: 100,
  memberSince: member ? "2026-12-20T10:00:00.000Z" : null,
});

describe("Prydd Plus progress", () => {
  it("measures the way to the threshold", () => {
    expect(plusProgress(status(0))).toBe(0);
    expect(plusProgress(status(64.2))).toBeCloseTo(0.642);
    expect(plusRemainingUsd(status(64.2))).toBeCloseTo(35.8);
  });

  it("is full for a member, whatever was spent", () => {
    expect(plusProgress(status(412.6, true))).toBe(1);
    expect(plusRemainingUsd(status(412.6, true))).toBe(0);
  });

  it("writes whole dollars without cents and others with two places", () => {
    expect(formatUsd(100)).toBe("$100");
    expect(formatUsd(35.8)).toBe("$35.80");
  });

  it("writes the member month the way a card does", () => {
    expect(formatMemberMonth("2026-12-20T10:00:00.000Z")).toBe("Dec 2026");
  });

  it("reads the server's answer", () => {
    expect(PlusStatusSchema.parse(status(10))).toEqual(status(10));
    expect(() => PlusStatusSchema.parse({ member: true })).toThrow();
  });
});
