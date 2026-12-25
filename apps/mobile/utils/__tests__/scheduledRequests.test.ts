import { ApiError } from "@/utils/apiClient";
import { sendUntilAnswered } from "@/utils/scheduledRequests";

jest.mock("@/utils/errors", () => ({
  handleApiError: jest.fn(),
}));
jest.mock("@/utils/toast", () => ({ showToast: jest.fn() }));
jest.mock("@/utils/storage/authStorage", () => ({ authStorage: {} }));
jest.mock("@/utils/devSeed", () => ({ SEED_DEMO: false }));

const quick = { attempts: 3, waitMs: 0 };

describe("sendUntilAnswered", () => {
  it("asks again when no answer came back", async () => {
    const send = jest
      .fn()
      .mockRejectedValueOnce(new Error("Network request failed"))
      .mockResolvedValueOnce(undefined);
    await expect(sendUntilAnswered(send, quick)).resolves.toEqual({
      status: "done",
    });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("stops at a refusal", async () => {
    const send = jest.fn().mockRejectedValue(new ApiError("no", 400));
    const { status } = await sendUntilAnswered(send, quick);
    expect(status).toBe("refused");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("does not call silence a failure", async () => {
    const send = jest.fn().mockRejectedValue(new ApiError("bad gateway", 502));
    const { status } = await sendUntilAnswered(send, quick);
    expect(status).toBe("unconfirmed");
    expect(send).toHaveBeenCalledTimes(3);
  });
});
