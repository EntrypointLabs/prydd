/*
 * Signing out keeps the app lock mounted, so it has to let go of the lock it
 * held for the Consumer who left. A lock still up when the next screen is the
 * Welcome screen is a black cover nobody can get past.
 */
import React from "react";
import TestRenderer, { act } from "react-test-renderer";

import { AppLockProvider, useAppLock } from "@/contexts/AppLockContext";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const auth = { isAuthenticated: true as boolean | null };

jest.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove: () => undefined }) },
}));
jest.mock("expo-local-authentication", () => ({}));
jest.mock("@privy-io/expo", () => ({ usePrivy: () => ({ user: null }) }));
jest.mock("@/utils/auth", () => ({ hasLinkedPasskey: () => false }));
jest.mock("@/utils/storage/authStorage", () => ({
  AuthStorage: {
    getHasPasskey: () => Promise.resolve(true),
    saveHasPasskey: () => Promise.resolve(),
  },
}));
jest.mock("@/modules/privacy-cover/src", () => ({
  privacyCover: { available: true, reveal: () => undefined },
}));
jest.mock("@/utils/systemPrompt", () => ({
  isSystemPromptOpen: () => false,
  withSystemPrompt: (run: () => unknown) => run(),
}));
jest.mock("@/utils/analytics", () => ({ analytics: { track: jest.fn() } }));
jest.mock("@/contexts/AuthContext", () => ({ useAuth: () => auth }));

type Lock = ReturnType<typeof useAppLock>;

function renderLock() {
  const seen: { current: Lock | null } = { current: null };
  function Probe() {
    seen.current = useAppLock();
    return null;
  }
  const tree = () =>
    React.createElement(AppLockProvider, null, React.createElement(Probe));
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(tree());
  });
  return {
    lock: () => seen.current as Lock,
    rerender: () => act(() => renderer.update(tree())),
  };
}

describe("app lock on sign-out", () => {
  beforeEach(() => {
    auth.isAuthenticated = true;
  });

  it("drops a held lock once the session ends", async () => {
    const { lock, rerender } = renderLock();
    await act(async () => undefined);
    expect(lock().isLocked).toBe(true);
    expect(lock().promptReady).toBe(true);

    auth.isAuthenticated = false;
    rerender();

    expect(lock().isLocked).toBe(false);
    expect(lock().promptReady).toBe(false);
  });
});
