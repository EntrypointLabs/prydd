import { addressParts, pressAmountKey, withContacts } from "@/utils/sendCheck";

const known = { paidBefore: true, resembles: null };
const stranger = { paidBefore: false, resembles: null };
const PAID = `7xKX${"a".repeat(36)}9fQ2`;
const COPY = `7xKX${"b".repeat(36)}9fQ2`;

describe("withContacts", () => {
  it("catches a copy of a saved address that was never paid", () => {
    expect(withContacts(COPY, stranger, [PAID]).resembles).toBe(PAID);
  });

  it("does not accuse a saved or paid address of copying another", () => {
    expect(withContacts(COPY, stranger, [PAID, COPY]).resembles).toBeNull();
    expect(withContacts(COPY, known, [PAID]).resembles).toBeNull();
  });
});

describe("addressParts", () => {
  it("splits where two addresses stop agreeing", () => {
    expect(addressParts("abcXYdef", "abcQRdef")).toEqual(["abc", "XY", "def"]);
  });

  it("keeps the whole address when the two overlap", () => {
    expect(addressParts("aaaa", "aaaaa").join("")).toBe("aaaa");
    expect(addressParts(PAID, COPY).join("")).toBe(PAID);
  });
});

describe("pressAmountKey", () => {
  const type = (keys: string[], decimals = 2) =>
    keys.reduce((amount, key) => pressAmountKey(amount, key, decimals), "");

  it("types an amount and stops at the token's decimals", () => {
    expect(type(["1", "2", ".", "3", "4", "5"])).toBe("12.34");
    expect(type([".", "5", "."])).toBe("0.5");
    expect(type(["0", "7"])).toBe("7");
    expect(type(["7", "backspace", "backspace"])).toBe("");
  });
});
