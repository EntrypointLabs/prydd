import {
  earliestSlot,
  monthGrid,
  nextAction,
  paymentsToApprove,
  scheduleStatus,
  startAt,
  type RunStatus,
  type Schedule,
} from "@/utils/scheduled";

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

function schedule(
  statuses: RunStatus[],
  overrides: Partial<Schedule> = {}
): Schedule {
  return {
    id: "s",
    rail: "wallet",
    recipientLabel: "Tolu",
    toAddress: "address",
    mint: "mint",
    decimals: 6,
    amountRaw: "1000000",
    feeRaw: "5000",
    bank: null,
    repeat: "weekly",
    startsAt: "2027-01-01T09:00:00.000Z",
    timeZone: "UTC",
    status: "active",
    held: false,
    approvedLeft: statuses.filter((status) => status === "approved").length,
    canApproveMore: false,
    needsReapproval: statuses.includes("needs_reapproval"),
    nextRunAt: null,
    runs: statuses.map((status, sequence) => ({
      id: `run-${sequence}`,
      sequence,
      dueAt: "2027-01-01T09:00:00.000Z",
      status,
      failureReason: null,
      signature: null,
      transferId: null,
    })),
    ...overrides,
  };
}

describe("nextAction", () => {
  it("offers more payments when the backend says so, whatever is left", () => {
    const left = schedule(["sent", "approved", "approved"]);
    expect(nextAction(left)).toBeNull();
    expect(nextAction({ ...left, canApproveMore: true })).toEqual({
      kind: "approve_more",
    });
  });

  it("does not let a failed payment hide the approval the rest need", () => {
    const failed = schedule(["failed", "approved"]);
    expect(nextAction(failed)).toEqual({ kind: "retry", runId: "run-0" });
    expect(
      nextAction({
        ...failed,
        rail: "bank",
        bank: {
          bankCode: "058",
          accountNumber: "0123456789",
          accountName: "ADA OBI",
          bankName: "GTBank",
          logoKey: null,
          amountMinor: "5000000",
          currency: "NGN",
          routeId: "paj-ngn",
        },
      })
    ).toEqual({ kind: "send_due", runId: "run-0" });
    expect(nextAction({ ...failed, canApproveMore: true })).toEqual({
      kind: "approve_more",
    });
  });

  it("offers nothing on a schedule that is over", () => {
    expect(
      nextAction(schedule(["failed"], { status: "cancelled" }))
    ).toBeNull();
  });
});

describe("scheduleStatus", () => {
  it("calls a payment sent, sending or cancelled only when it is", () => {
    const text = (statuses: RunStatus[], status: Schedule["status"]) =>
      scheduleStatus(schedule(statuses, { status, repeat: "once" })).text;
    expect(text(["sending"], "active")).toBe("Sending now");
    expect(text(["sent"], "ended")).toBe("Sent");
    expect(text(["missed"], "ended")).toBe("Finished");
    expect(text(["cancelled"], "cancelled")).toBe("Cancelled");
  });
});

describe("paymentsToApprove", () => {
  it("is the payments that need it again, or a full batch", () => {
    const monthly = schedule(["sent", "approved"]);
    expect(paymentsToApprove({ ...monthly, repeat: "monthly" })).toBe(12);
    const again = schedule(["needs_reapproval", "needs_reapproval", "sent"]);
    expect(paymentsToApprove({ ...again, repeat: "monthly" })).toBe(2);
    const many = schedule(Array<RunStatus>(15).fill("needs_reapproval"));
    expect(paymentsToApprove({ ...many, repeat: "weekly" })).toBe(12);
  });
});
