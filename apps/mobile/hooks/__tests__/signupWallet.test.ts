import React from "react";
import Renderer, { act } from "react-test-renderer";
import { useEnsureSolanaWallet } from "../useEnsureSolanaWallet";
import { usePasskeyLogin } from "../usePasskeyLogin";

const mockCreate = jest.fn();
const mockSignup = jest.fn();
const mockLogout = jest.fn();
const mockComplete = jest.fn();
let mockUser: { id: string } | null;
let mockWallet: {
  status: string;
  wallets: { address: string }[];
  create: typeof mockCreate;
};
jest.mock("@privy-io/expo", () => ({
  useEmbeddedSolanaWallet: () => mockWallet,
  usePrivy: () => ({ user: mockUser, logout: mockLogout }),
  useIdentityToken: () => ({}),
}));
jest.mock("@privy-io/expo/passkey", () => ({
  useLoginWithPasskey: () => ({}),
  useSignupWithPasskey: () => ({ signupWithPasskey: mockSignup }),
}));
jest.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ completePasskeySession: mockComplete }),
}));
jest.mock("@/utils/systemPrompt", () => ({
  withSystemPrompt: (fn: () => unknown) => fn(),
}));
jest.mock("@/utils/analytics", () => ({
  errorReason: jest.fn(),
  trackFlow: () => ({
    started: jest.fn(),
    failed: jest.fn(),
    succeeded: jest.fn(),
  }),
}));
jest.mock("@sentry/react-native", () => ({}));
jest.mock("react-native", () => ({ Platform: { OS: "ios" } }));

const probe = React.createRef<{
  ensure: ReturnType<typeof useEnsureSolanaWallet>;
  login: ReturnType<typeof usePasskeyLogin>;
}>();
let root: Renderer.ReactTestRenderer;
function Probe() {
  const ensure = useEnsureSolanaWallet();
  const login = usePasskeyLogin();
  React.useImperativeHandle(probe, () => ({ ensure, login }));
  return null;
}
function render() {
  act(() => root.update(React.createElement(Probe)));
}
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  jest.useFakeTimers();
  jest.resetAllMocks();
  mockUser = { id: "old" };
  mockWallet = {
    status: "connected",
    wallets: [{ address: "old-address" }],
    create: mockCreate,
  };
  act(() => {
    root = Renderer.create(React.createElement(Probe));
  });
});
afterEach(() => {
  act(() => root.unmount());
  jest.useRealTimers();
});
it("waits for the correct user and creates once after delayed not-created", async () => {
  mockCreate.mockResolvedValue(null);
  const ready = probe.current!.ensure("new");
  mockUser = { id: "new" };
  mockWallet = { ...mockWallet, status: "disconnected", wallets: [] };
  render();
  await jest.advanceTimersByTimeAsync(300);
  expect(mockCreate).not.toHaveBeenCalled();
  mockWallet = { ...mockWallet, status: "not-created" };
  render();
  await jest.advanceTimersByTimeAsync(900);
  expect(mockCreate).toHaveBeenCalledTimes(1);
  mockWallet = {
    ...mockWallet,
    status: "connected",
    wallets: [{ address: "new-address" }],
  };
  render();
  await jest.advanceTimersByTimeAsync(150);
  await expect(ready).resolves.toBe("new-address");
});
it("does not compete with automatic creation", async () => {
  mockWallet = { ...mockWallet, status: "creating", wallets: [] };
  render();
  const ready = probe.current!.ensure("old");
  await jest.advanceTimersByTimeAsync(9000);
  mockWallet = {
    ...mockWallet,
    status: "connected",
    wallets: [{ address: "ready" }],
  };
  render();
  await jest.advanceTimersByTimeAsync(150);
  await expect(ready).resolves.toBe("ready");
  expect(mockCreate).not.toHaveBeenCalled();
});
it("bounds a stalled creation", async () => {
  mockCreate.mockReturnValue(new Promise(() => {}));
  mockWallet = { ...mockWallet, status: "not-created", wallets: [] };
  render();
  const check = expect(probe.current!.ensure("old")).rejects.toThrow(
    "wallet unavailable"
  );
  await jest.advanceTimersByTimeAsync(15150);
  await check;
  expect(mockCreate).toHaveBeenCalledTimes(1);
});
it("retries only the matching unfinished signup without registering again", async () => {
  mockUser = null;
  render();
  mockSignup.mockResolvedValue({ user: { id: "new" } });
  mockComplete.mockResolvedValueOnce(false).mockResolvedValue(true);
  await act(async () => {
    expect(await probe.current!.login.signUp("proof")).toBe(false);
  });
  mockUser = { id: "new" };
  render();
  await act(async () => {
    expect(await probe.current!.login.signUp("proof")).toBe(true);
  });
  expect(mockSignup).toHaveBeenCalledTimes(1);
  expect(mockLogout).not.toHaveBeenCalled();
  expect(mockComplete).toHaveBeenCalledTimes(2);
});

it.each([
  ["changed identity", "different", "proof"],
  ["new signup proof", "new", "replacement"],
  ["ended Privy session", null, "proof"],
])("does not reuse registration after %s", async (_, id, token) => {
  mockUser = null;
  render();
  mockSignup
    .mockResolvedValueOnce({ user: { id: "new" } })
    .mockResolvedValueOnce({ user: { id: "fresh" } });
  mockComplete.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await act(async () => {
    await probe.current!.login.signUp("proof");
  });
  mockUser = id ? { id } : null;
  render();
  await act(async () => {
    await probe.current!.login.signUp(token!);
  });
  expect(mockSignup).toHaveBeenCalledTimes(2);
  expect(mockComplete).toHaveBeenLastCalledWith(
    { id: "fresh" },
    token,
    undefined
  );
});
it("accepts the automatic wallet when the explicit request loses the race", async () => {
  mockCreate.mockRejectedValue(new Error("already created"));
  mockWallet = { ...mockWallet, status: "not-created", wallets: [] };
  render();
  const ready = probe.current!.ensure("old");
  await jest.advanceTimersByTimeAsync(450);
  mockWallet = {
    ...mockWallet,
    status: "connected",
    wallets: [{ address: "auto" }],
  };
  render();
  await jest.advanceTimersByTimeAsync(150);
  await expect(ready).resolves.toBe("auto");
  expect(mockCreate).toHaveBeenCalledTimes(1);
});
