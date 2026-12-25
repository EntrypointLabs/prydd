import {
  formatDateTime,
  formatDayTime,
  formatReceiptDateTime,
} from "@/utils/dateFormat";

describe("date formats", () => {
  it("writes the afternoon on a 12-hour clock", () => {
    const date = new Date(2026, 11, 9, 15, 47);
    expect(formatDayTime(date)).toBe("Dec 9, 3:47PM");
    expect(formatDateTime(date)).toBe("Dec 9, 2026 at 3:47PM");
    expect(formatReceiptDateTime(date)).toBe("Wed, Dec 9, 2026 at 3:47 PM");
  });

  it("calls midnight and noon twelve", () => {
    expect(formatDayTime(new Date(2026, 0, 1, 0, 5))).toBe("Jan 1, 12:05AM");
    expect(formatDayTime(new Date(2026, 0, 1, 12, 0))).toBe("Jan 1, 12:00PM");
  });

  it("refuses a date that is not one", () => {
    expect(() => formatDayTime(new Date("nope"))).toThrow(RangeError);
  });
});
