import {
  checkedHistory,
  addressParts,
  pressAmountKey,
  sendCheck,
  withContacts,
} from "@/utils/sendCheck";

const known = { paidBefore: true, resembles: null };
const stranger = { paidBefore: false, resembles: null };
const PAID = `7xKX${"a".repeat(36)}9fQ2`;
const COPY = `7xKX${"b".repeat(36)}9fQ2`;

describe("sendCheck", () => {
  it("leaves an ordinary repeat payment alone", () => {
    expect(sendCheck(known, 99.99)).toBe("none");
  });

  it("shows where a first send is going, however small", () => {
    expect(sendCheck(stranger, 1)).toBe("review");
  });

  it("asks for the amount again on a large first send", () => {
    expect(sendCheck(stranger, 100)).toBe("retype");
  });

  it("reviews a large repeat payment and retypes a very large one", () => {
    expect(sendCheck(known, 100)).toBe("review");
    expect(sendCheck(known, 1_000)).toBe("retype");
  });

  it("never waves through an address that only looks familiar", () => {
    expect(sendCheck({ paidBefore: false, resembles: PAID }, 0.01)).toBe(
      "retype"
    );
  });

  it("reviews a send when the history could not be read", () => {
    expect(sendCheck({ paidBefore: null, resembles: null }, 1)).toBe("review");
  });

  it("treats an amount without a price as a large one", () => {
    expect(sendCheck(known, null)).toBe("retype");
  });
});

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
    expect(addressParts(PAID).join("")).toBe(PAID);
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

describe("checkedHistory", () => {
  const before = { paidBefore: true, resembles: null };

  it("treats an address as never paid when the last check failed", () => {
    expect(checkedHistory({ data: before, isError: false })).toEqual(before);
    const history = checkedHistory({ data: before, isError: true });
    expect(history.paidBefore).toBeNull();
    expect(sendCheck(history, 20)).toBe("review");
    expect(checkedHistory({ isError: true }).paidBefore).toBeNull();
  });

  it("keeps a warning from an earlier check", () => {
    const data = { paidBefore: false, resembles: "Abcd" };
    expect(checkedHistory({ data, isError: true }).resembles).toBe("Abcd");
  });
});
