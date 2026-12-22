import { applyAppIcon } from "@/utils/appIcon";

const mockNative = {
  current: null as string | null,
  fail: null as null | "before" | "after",
};

jest.mock("expo-alternate-app-icons", () => ({
  supportsAlternateIcons: true,
  getAppIconName: () => mockNative.current,
  setAlternateAppIcon: async (name: string | null) => {
    if (mockNative.fail === "before") throw new Error("busy");
    mockNative.current = name;
    if (mockNative.fail === "after") throw new Error("alert not shown");
    return name;
  },
}));

beforeEach(() => {
  mockNative.current = null;
  mockNative.fail = null;
});

describe("applyAppIcon", () => {
  it("names the alternate for each choice and resets for Black", async () => {
    await applyAppIcon("midnight");
    expect(mockNative.current).toBe("Midnight");
    await applyAppIcon("black");
    expect(mockNative.current).toBeNull();
  });

  it("counts a switch the system made even when it reports a failure", async () => {
    mockNative.fail = "after";
    await expect(applyAppIcon("chrome")).resolves.toBeUndefined();
    expect(mockNative.current).toBe("Chrome");
  });

  it("fails when the icon on the home screen did not change", async () => {
    mockNative.current = "Santa";
    mockNative.fail = "before";
    await expect(applyAppIcon("snow")).rejects.toThrow("busy");
  });
});
