import { apiClient } from "@/utils/apiClient";

jest.mock("@/utils/errors", () => ({
  handleError: jest.fn(),
  ErrorCode: {},
  ENTRY_SESSION_SEND_MESSAGE: "",
}));
jest.mock("@/utils/toast", () => ({ showToast: jest.fn() }));
jest.mock("@/utils/storage/authStorage", () => ({ AuthStorage: {} }));
jest.mock("@/utils/devSeed", () => ({ SEED_DEMO: false }));

describe("the app icon read", () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("tells the server which platform is asking, and never from a cache", async () => {
    const answer = { season: null };
    const fetchMock = jest
      .fn()
      .mockResolvedValue({ ok: true, status: 200, json: async () => answer });
    global.fetch = fetchMock;

    await expect(apiClient.getAppIcon("android")).resolves.toEqual(answer);
    expect(fetchMock).toHaveBeenCalledWith(
      "http://backend.test/app-icon?platform=android",
      { cache: "no-store" }
    );
  });

  it("fails on a failed response, so the caller keeps its last answer", async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 503 });

    await expect(apiClient.getAppIcon("ios")).rejects.toThrow("/app-icon");
  });
});
