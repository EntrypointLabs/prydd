import React from "react";
import Renderer, { act } from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import VerifyIdentityScreen from "@/app/verify-identity";
import { apiClient } from "@/utils/apiClient";

const mockShowAccountDetails = jest.fn();
const forNaira = { for: "naira-account", autoConvert: "1" };
let mockParams: Record<string, string> = forNaira;

jest.mock("react-native", () => ({ TextInput: "TextInput", View: "View" }));
jest.mock("@expo/vector-icons/Ionicons", () => "Ionicons");
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => mockParams,
  useNavigation: () => ({ setOptions: jest.fn() }),
  useRouter: () => ({ canGoBack: () => true, back: jest.fn() }),
}));
jest.mock("@/components/ui/atoms/HapticPressable", () => "HapticPressable");
jest.mock("@/components/ui/atoms/Typography", () => ({
  Typography: "Typography",
}));
jest.mock("@/components/ui/feature/FeatureScreen", () => ({
  FeatureScreen: ({
    children,
    footer,
  }: {
    children: React.ReactNode;
    footer?: React.ReactNode;
  }) => [children, footer],
}));
jest.mock("@/components/ui/feature/Illustration", () => ({
  Illustration: "Illustration",
}));
jest.mock("@/components/ui/kit/Footnote", () => ({ Footnote: "Footnote" }));
jest.mock("@/components/ui/kit/PillButton", () => ({
  PillButton: "PillButton",
}));
jest.mock("@/components/ui/organisms/ScreenVerificationCodeInput", () => ({
  ScreenVerificationCodeInput: "ScreenVerificationCodeInput",
}));
jest.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ isAuthenticated: true, user: { id: "ada" } }),
}));
jest.mock("@/contexts/ModalFlowContext", () => ({
  useModalFlow: () => ({ showAccountDetails: mockShowAccountDetails }),
}));
jest.mock("@/hooks/useNow", () => ({ useNow: () => 0 }));
jest.mock("@/hooks/usePalette", () => ({
  usePalette: () => ({ fg: () => "" }),
}));
jest.mock("@/utils/analytics", () => ({ analytics: { track: jest.fn() } }));
jest.mock("@/utils/fiat", () => ({
  fiatErrorCode: jest.fn(),
  fiatErrorMessage: jest.fn(),
}));
jest.mock("@/utils/apiClient", () => ({
  apiClient: {
    fiatLimits: jest.fn(),
    namedAccount: jest.fn(),
    openNamedAccount: jest.fn(),
    startVerification: jest.fn(),
    verification: jest.fn(),
    verificationConsent: jest.fn(),
  },
}));

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const api = apiClient as unknown as Record<string, jest.Mock>;
const view = (status?: string, offered = true) => ({
  available: offered,
  convertAvailable: offered,
  verified: true,
  account: status ? { status } : null,
  entries: [],
});

let client: QueryClient;
let tree: Renderer.ReactTestRenderer;

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
const named = (type: string) =>
  tree.root.findAll((node) => (node.type as unknown) === type);
const shown = () => named("Typography").map((text) => text.props.children);
const button = () => named("PillButton")[0].props;
const press = async () => {
  await act(async () => button().onPress());
  await settle();
};

const screen = () => (
  <QueryClientProvider client={client}>
    <VerifyIdentityScreen />
  </QueryClientProvider>
);

async function arrive() {
  await act(async () => {
    tree = Renderer.create(screen());
  });
  await settle();
}

/** Goes through the BVN step on a check that passes straight away. */
async function passTheCheck() {
  api.verification.mockResolvedValueOnce({ status: "unverified" });
  api.startVerification.mockResolvedValue({ status: "verified" });
  await arrive();
  await press();
  act(() => named("TextInput")[0].props.onChangeText("22222222222"));
  await press();
}

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = forNaira;
  client = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Infinity, retry: false },
      mutations: { gcTime: Infinity },
    },
  });
  api.fiatLimits.mockResolvedValue({});
  api.verificationConsent.mockResolvedValue({ version: "1", text: "Consent" });
  api.verification.mockResolvedValue({ status: "verified" });
  api.namedAccount.mockResolvedValue(view());
  api.openNamedAccount.mockReturnValue(new Promise(() => {}));
});

afterEach(async () => {
  await act(async () => tree.unmount());
  client.clear();
});

describe("arriving already verified", () => {
  it("offers to open the account instead of saying it is opening", async () => {
    await arrive();
    expect(shown()).toContain("You're all set to create your naira account.");
    expect(button().title).toBe("Create account");
    expect(api.openNamedAccount).not.toHaveBeenCalled();

    await press();
    expect(api.openNamedAccount).toHaveBeenCalledWith(true);
    expect(mockShowAccountDetails).toHaveBeenCalled();
    expect(shown()).toContain("Your naira account is opening now.");
  });

  it("says nothing about an account while they are switched off", async () => {
    api.namedAccount.mockResolvedValue(view(undefined, false));
    await arrive();
    expect(shown().join(" ")).not.toContain("naira account");
    expect(button().title).toBe("Done");
  });

  it.each([
    ["opening", "Your naira account is opening now."],
    ["enabled", "Your naira account is ready."],
    ["disabled", "Your naira account is paused."],
    ["closed", "Your naira account was closed."],
  ])("shows an account that is already %s", async (status, message) => {
    api.namedAccount.mockResolvedValue(view(status));
    await arrive();
    expect(shown()).toContain(message);
    await press();
    expect(api.openNamedAccount).not.toHaveBeenCalled();
    expect(mockShowAccountDetails).toHaveBeenCalled();
  });
});

describe("passing the check", () => {
  it("doesn't claim an account is opening when the check was for limits", async () => {
    mockParams = {};
    await passTheCheck();
    mockParams = forNaira;
    await act(async () => tree.update(screen()));
    await settle();
    expect(api.openNamedAccount).not.toHaveBeenCalled();
    expect(shown()).toContain("You're all set to create your naira account.");
    expect(button().title).toBe("Create account");
  });

  it("opens the account by itself and says so", async () => {
    await passTheCheck();
    expect(api.openNamedAccount).toHaveBeenCalledTimes(1);
    expect(shown()).toContain("Your naira account is opening now.");
    expect(button().title).toBe("See your account");
  });

  it("says when the account could not be opened, and tries again", async () => {
    api.openNamedAccount.mockRejectedValueOnce(new Error("offline"));
    await passTheCheck();
    expect(shown()).toContain(
      "Your naira account didn't open.\nTry again in a moment."
    );
    await press();
    expect(api.openNamedAccount).toHaveBeenCalledTimes(2);
  });
});
