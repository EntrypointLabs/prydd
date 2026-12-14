import AsyncStorage from "@react-native-async-storage/async-storage";

import {
  accountCreatedHere,
  displayLink,
  joinedExistingAccount,
  markAccountCreatedHere,
  referralCodeFromUrl,
} from "@/utils/referrals";

jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: { getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn() },
}));

describe("referralCodeFromUrl", () => {
  it.each([
    ["https://prydd.co/r/abc1234", "ABC1234"],
    ["https://www.prydd.co/r/ABC1234/", "ABC1234"],
    ["https://prydd.co/r/ABC1234?utm_source=x", "ABC1234"],
    ["/r/ABC1234", "ABC1234"],
    ["xend://r/ABC1234", "ABC1234"],
    ["exp+xend://r/ABC1234", "ABC1234"],
  ])("reads the code in %s", (url, code) => {
    expect(referralCodeFromUrl(url)).toBe(code);
  });

  it.each([
    "https://prydd.co/approve",
    "xend://approve/ref_123",
    "/approve/ref_123",
    "https://evil.example/r/ABC1234",
    "https://prydd.co/r/",
    "https://prydd.co/r/AB",
    "https://prydd.co/r/ABC1234/extra",
    "https://prydd.co/r/ABC-123",
    "/r/ABCDEFGHIJKLMNOPQ",
  ])("ignores %s", (url) => {
    expect(referralCodeFromUrl(url)).toBeNull();
  });
});

describe("displayLink", () => {
  it("drops the scheme", () => {
    expect(displayLink("https://prydd.co/r/ABC1234")).toBe(
      "prydd.co/r/ABC1234"
    );
  });
});

describe("joinedExistingAccount", () => {
  const account = { address: "Vault111" };

  it("asks the phone that created the Account", () => {
    expect(joinedExistingAccount(account, "Vault111")).toBe(false);
  });

  it("asks a new sign-up that has no Account yet", () => {
    expect(joinedExistingAccount(null, null)).toBe(false);
  });

  it("skips a phone added to an Account it did not create", () => {
    expect(joinedExistingAccount(account, null)).toBe(true);
  });

  it("skips a recovery onto a phone that created a different Account", () => {
    expect(joinedExistingAccount(account, "Vault222")).toBe(true);
  });
});

describe("markAccountCreatedHere", () => {
  it("remembers the address it created", async () => {
    const store = new Map<string, string>();
    jest
      .mocked(AsyncStorage.setItem)
      .mockImplementation(async (k, v) => void store.set(k, v));
    jest
      .mocked(AsyncStorage.getItem)
      .mockImplementation(async (k) => store.get(k) ?? null);

    expect(await accountCreatedHere()).toBeNull();
    await markAccountCreatedHere("Vault111");
    expect(await accountCreatedHere()).toBe("Vault111");
  });
});
