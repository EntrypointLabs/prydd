import React from "react";
import Renderer, { act } from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as Notifications from "expo-notifications";

import { NOTICE_KIND as SERVER_KIND } from "../../../backend/src/notifications/push-sender.interface";
import { useLiveNotices } from "@/hooks/usePushRegistration";
import { approvingHere } from "@/utils/heldPayments";
import { NOTICE_KIND } from "@/utils/noticeKinds";

jest.mock("expo-notifications", () => ({
  setNotificationHandler: jest.fn(),
  addNotificationReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
}));
jest.mock("react-native", () => ({ Platform: { OS: "ios" } }));
jest.mock("expo-device", () => ({}));
jest.mock("expo-router", () => ({ router: {}, usePathname: jest.fn() }));
jest.mock("@/utils/apiClient", () => ({ apiClient: {} }));
jest.mock("@/utils/analytics", () => ({ analytics: {} }));
jest.mock("@/utils/offerInvite", () => ({}));
jest.mock("@/utils/pushDevice", () => ({}));
jest.mock("@/utils/approvalRequests", () => ({}));
jest.mock("@/utils/devSeed", () => ({ SEED_DEMO: false }));
jest.mock("@/utils/devSeedApproval", () => ({}));
jest.mock("@/utils/systemPrompt", () => ({}));
jest.mock("@/contexts/AuthContext", () => ({}));
jest.mock("@/hooks/useUserId", () => ({}));
jest.mock("@/hooks/useAccountSetupStatus", () => ({}));
jest.mock("@/hooks/usePendingChangeAcknowledgement", () => ({}));
jest.mock("@/hooks/useAwaitingPayments", () => ({}));
jest.mock("@/hooks/useHeldPayments", () => ({
  HELD_KEY: ["scheduled-transfers", "held"],
}));

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const notice = (kind: string, reference: string) => ({
  request: { content: { data: { kind, reference } } },
});
const [[handler]] = (Notifications.setNotificationHandler as jest.Mock).mock
  .calls;
const shown = (kind: string, reference = "s1") =>
  handler.handleNotification(notice(kind, reference));

it("calls every notice what the server calls it", () => {
  expect(NOTICE_KIND).toEqual(SERVER_KIND);
});

describe("a payment held while the app is open", () => {
  it("is announced on a phone that did not approve it", async () => {
    expect(await shown(SERVER_KIND.held, "theirs")).toMatchObject({
      shouldShowBanner: true,
      shouldPlaySound: true,
    });
    await approvingHere("mine", () => Promise.resolve({ status: "approved" }));
    expect(await shown(SERVER_KIND.held, "mine")).toMatchObject({
      shouldShowBanner: false,
      shouldPlaySound: false,
    });
    expect(await shown(SERVER_KIND.scheduled)).toMatchObject({
      shouldShowBanner: false,
    });
  });

  it("is fetched at once", () => {
    const client = new QueryClient();
    const invalidate = jest.spyOn(client, "invalidateQueries");
    const Listener = () => {
      useLiveNotices();
      return null;
    };
    act(() => {
      Renderer.create(
        <QueryClientProvider client={client}>
          <Listener />
        </QueryClientProvider>
      );
    });
    const [[receive]] = (
      Notifications.addNotificationReceivedListener as jest.Mock
    ).mock.calls;
    receive(notice(SERVER_KIND.held, "theirs"));
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ["scheduled-transfers", "held"],
    });
  });
});
