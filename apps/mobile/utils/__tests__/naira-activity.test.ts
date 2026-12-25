import {
  nairaActivityEntry,
  statusLabel,
  withoutNairaArrivals,
  type ActivityEntry,
} from "../activity";
import type { NamedAccountEntry } from "../named-account";
import { receiptContent } from "../receipt";
import { summariseMonthlyFlow } from "../spentThisMonth";

const credit: NamedAccountEntry = {
  id: "entry-1",
  direction: "credit",
  status: "successful",
  amountMinor: "5000000",
  feeMinor: "5000",
  counterpartyName: "Tobi Adeyemi",
  counterpartyBank: "GTBank",
  logoKey: "gtbank",
  conversion: false,
  usdcMinor: null,
  signature: null,
  occurredAt: "2026-12-22T14:02:00.000Z",
};
const convert: NamedAccountEntry = {
  ...credit,
  id: "entry-2",
  direction: "debit",
  conversion: true,
  feeMinor: "2500",
  counterpartyName: null,
  counterpartyBank: null,
  logoKey: null,
  usdcMinor: "33300000",
};
const entry = (naira: NamedAccountEntry) => nairaActivityEntry(naira, "self");
const people = { nameOf: () => null, me: "ada" };
const receipt = (naira: NamedAccountEntry) =>
  receiptContent(entry(naira), people);
const detail = (naira: NamedAccountEntry, label: string) =>
  receipt(naira)?.details.find((row) => row.label === label)?.value;

describe("a naira payment in Activity", () => {
  it("is filed under when the bank says it happened", () => {
    expect(entry(credit)).toMatchObject({
      id: "naira:entry-1",
      kind: "naira",
      direction: "receive",
      status: "confirmed",
      createdAt: credit.occurredAt,
    });
  });

  it.each([
    [{}, "Received"],
    [{ status: "pending" }, "On its way"],
    [{ status: "failed" }, "Failed"],
    [{ status: "reversed" }, "Returned"],
    [{ direction: "debit" }, "Sent"],
    [{ direction: "debit", status: "pending" }, "Sending…"],
  ] as const)("reads %j as %s", (change, label) => {
    expect(statusLabel(entry({ ...credit, ...change }))).toBe(label);
  });

  it("calls the Consumer's own convert what it is", () => {
    expect(statusLabel(entry(convert))).toBe("Moved to dollars");
    expect(
      statusLabel(entry({ ...convert, status: "pending", usdcMinor: null }))
    ).toBe("Converting…");
    expect(statusLabel(entry({ ...convert, status: "reversed" }))).toBe(
      "Returned"
    );
  });

  it("takes the place of the transfer that brought its dollars", () => {
    const transfer = (change: Partial<ActivityEntry>): ActivityEntry => ({
      ...entry(credit),
      id: "transfer-1",
      kind: "transfer",
      naira: undefined,
      direction: "receive",
      signature: "sig-1",
      ...change,
    });
    const arrived = transfer({});
    const others = [
      transfer({ id: "transfer-2", signature: "sig-2" }),
      transfer({ id: "transfer-3", signature: null }),
      transfer({ id: "transfer-4", direction: "send" }),
    ];
    const rows = [entry({ ...credit, signature: "sig-1" }), entry(convert)];

    expect(withoutNairaArrivals([arrived, ...others], rows)).toEqual(others);
    expect(withoutNairaArrivals([arrived], [entry(convert)])).toEqual([
      arrived,
    ]);
  });

  it("stays out of the month's dollar totals", () => {
    const now = new Date(credit.occurredAt);
    expect(summariseMonthlyFlow([entry(credit)], now)).toEqual(
      summariseMonthlyFlow([], now)
    );
  });
});

describe("a naira payment's shared receipt", () => {
  it("names who paid, their bank and what the bank took", () => {
    expect(receipt(credit)).toMatchObject({
      headline: "Received from Tobi Adeyemi",
      amount: "₦50,000",
      status: { label: "Completed", tone: "done" },
      reference: null,
    });
    expect(detail(credit, "From")).toBe("Tobi Adeyemi");
    expect(detail(credit, "To")).toBe("ada");
    expect(detail(credit, "Bank fee")).toBe("₦50");
    expect(detail(credit, "Converted to")).toBeUndefined();
  });

  it("says what it became once converted", () => {
    expect(detail({ ...credit, usdcMinor: "33300000" }, "Converted to")).toBe(
      "$33.30"
    );
  });

  it("never claims a returned payment was received", () => {
    expect(receipt({ ...credit, status: "reversed" })).toMatchObject({
      headline: "Bank transfer from Tobi Adeyemi",
      status: { label: "Returned" },
    });
  });

  it("leads a convert with the dollars", () => {
    expect(receipt(convert)).toMatchObject({
      headline: "Moved to dollars",
      amount: "$33.30",
    });
    expect(detail(convert, "You converted")).toBe("₦50,000");
    expect(detail(convert, "Bank fee")).toBe("₦25");
  });
});
