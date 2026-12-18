import { earliestSlot, monthGrid, startAt } from "@/utils/scheduled";

describe("monthGrid", () => {
  it("starts on Monday and pads to whole weeks", () => {
    // December 2026 starts on a Tuesday.
    const cells = monthGrid(2026, 11);
    expect(cells.slice(0, 2)).toEqual([null, 1]);
    expect(cells.length % 7).toBe(0);
    expect(cells.filter((c) => c !== null)).toHaveLength(31);
  });
});

describe("earliestSlot", () => {
  it("rounds up to the next half hour at least 15 minutes away", () => {
    const slot = earliestSlot(new Date(2026, 11, 16, 9, 20));
    expect([slot.getHours(), slot.getMinutes()]).toEqual([10, 0]);
  });

  it("rolls into tomorrow late at night", () => {
    const slot = earliestSlot(new Date(2026, 11, 16, 23, 50));
    expect([slot.getDate(), slot.getHours(), slot.getMinutes()]).toEqual([
      17, 0, 30,
    ]);
  });
});

describe("startAt", () => {
  it("is the local wall-clock time picked", () => {
    const date = startAt(2026, 0, 31, 9 * 60 + 30);
    expect([date.getDate(), date.getHours(), date.getMinutes()]).toEqual([
      31, 9, 30,
    ]);
  });
});
