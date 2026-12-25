import {
  heldNaira,
  nairaAsDollars,
  namedAccountOffered,
  NamedAccountViewSchema,
  paymentDollars,
  paymentFee,
  paymentNaira,
  paymentNet,
  type NamedAccount,
  type NamedAccountEntry,
} from "../named-account";

const view = {
  available: true,
  convertAvailable: true,
  verified: true,
  account: null,
  entries: [],
};
const account: NamedAccount = {
  status: "enabled",
  accountNumber: "9876543210",
  accountName: "JIT/ADA OBI",
  bankName: "Nombank MFB",
  availableMinor: "4995000",
  convertibleMinor: "4992500",
  movingMinor: null,
  autoConvert: false,
};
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
  occurredAt: new Date(2026, 11, 22, 14, 2).toISOString(),
};

describe("offering a naira account", () => {
  it("waits until its naira can be turned into dollars", () => {
    expect(namedAccountOffered(undefined)).toBe(false);
    expect(namedAccountOffered({ ...view, convertAvailable: false })).toBe(
      false
    );
    expect(namedAccountOffered({ ...view, available: false })).toBe(false);
    expect(namedAccountOffered(view)).toBe(true);
  });

  it("reads a server that has no convert yet as not offering one", () => {
    const parsed = NamedAccountViewSchema.parse({
      available: true,
      verified: false,
      account: null,
    });
    expect(namedAccountOffered(parsed)).toBe(false);
    expect(parsed.entries).toEqual([]);
  });
});

describe("naira held in the account", () => {
  it("is only shown when there is some", () => {
    expect(heldNaira(account)).toEqual({
      amountMinor: "4995000",
      state: "ready",
    });
    const empty = { ...account, convertibleMinor: null };
    expect(heldNaira({ ...empty, availableMinor: "0" })).toBeNull();
    expect(heldNaira({ ...empty, availableMinor: null })).toBeNull();
  });

  it("follows the naira on its way to dollars, not the kobo left behind", () => {
    const left = { ...account, availableMinor: "50", convertibleMinor: null };
    expect(heldNaira({ ...left, movingMinor: "4992500" })).toEqual({
      amountMinor: "4992500",
      state: "moving",
    });
    expect(heldNaira(left)).toBeNull();
  });

  it("keeps showing held naira while a new payment converts", () => {
    expect(heldNaira({ ...account, movingMinor: "1250000" })).toEqual({
      amountMinor: "4995000",
      state: "ready",
    });
  });

  it("shows naira too little to move without offering to", () => {
    expect(
      heldNaira({ ...account, availableMinor: "9000", convertibleMinor: null })
    ).toEqual({ amountMinor: "9000", state: "too_little" });
  });

  it("is worth no more than the rate gives", () => {
    expect(nairaAsDollars("5000000", 1506)).toBe("$33.20");
  });
});

describe("what a payment came to", () => {
  it("takes the bank's fee off what was received", () => {
    expect(paymentNaira(credit)).toBe("₦50,000");
    expect(paymentFee(credit)).toBe("₦50");
    expect(paymentNet(credit)).toBe("₦49,950");
  });

  it("has no fee to show when the bank took none", () => {
    expect(paymentFee({ ...credit, feeMinor: "0" })).toBeNull();
  });

  it("shows dollars only once there are some", () => {
    expect(paymentDollars(credit)).toBeNull();
    expect(paymentDollars({ ...credit, usdcMinor: "33309999" })).toBe("$33.30");
  });

  it("counts the bank's fee on top of money sent out", () => {
    expect(paymentNet({ ...credit, direction: "debit" })).toBe("₦50,000");
  });
});
