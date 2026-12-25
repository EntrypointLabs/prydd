import React from "react";
import Renderer, { act } from "react-test-renderer";

import { NamedAccountPanel } from "@/components/ui/organisms/naira/NamedAccountPanel";
import { useNamedAccount } from "@/hooks/useNamedAccount";
import type { NamedAccount, NamedAccountView } from "@/utils/named-account";

const mockAlert = jest.fn();
const mockConvert = jest.fn();
const mockChoose = jest.fn();

jest.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  Alert: { alert: (...args: unknown[]) => mockAlert(...args) },
  Share: {},
  View: "View",
}));
jest.mock("expo-image", () => ({ Image: "Image" }));
jest.mock("expo-haptics", () => ({}));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@/components/ui/atoms/RingedMark", () => ({
  RingedMark: "RingedMark",
}));
jest.mock("@/components/ui/atoms/Toggle", () => ({ Toggle: "Toggle" }));
jest.mock("@/components/ui/atoms/Typography", () => ({
  Typography: "Typography",
}));
jest.mock("@/components/ui/feature/FeatureIntro", () => ({
  ComingSoonButton: "ComingSoonButton",
}));
jest.mock("@/components/ui/kit/Footnote", () => ({ Footnote: "Footnote" }));
jest.mock("@/components/ui/kit/PillButton", () => ({
  PillButton: "PillButton",
}));
jest.mock("@/components/ui/motion/Reveal", () => ({ Reveal: "Reveal" }));
jest.mock("@/components/ui/motion/Rise", () => ({ Rise: "Rise" }));
jest.mock("@/components/ui/motion/RollingText", () => ({
  RollingText: "RollingText",
}));
jest.mock("@/components/ui/organisms/naira/parts", () => ({
  Card: ({
    children,
    strip,
  }: {
    children: React.ReactNode;
    strip?: React.ReactNode;
  }) => [children, strip],
  CardRule: "CardRule",
  CardTitle: "CardTitle",
  CopyRow: "CopyRow",
  SheetPanel: ({
    children,
    footer,
  }: {
    children: React.ReactNode;
    footer?: React.ReactNode;
  }) => [children, footer],
}));
jest.mock("@/hooks/useDisplayRates", () => ({ useDisplayRates: () => ({}) }));
jest.mock("@/hooks/useNamedAccount", () => ({
  useAutoConvert: (saved: boolean) => ({
    on: saved,
    choose: mockChoose,
    error: null,
  }),
  useConvertNamedAccount: () => ({
    mutate: mockConvert,
    isPending: false,
    error: null,
  }),
  useNamedAccount: jest.fn(),
  useNamedAccountOpening: () => ({ pending: false, error: null }),
  useOpenNamedAccount: () => ({ mutate: jest.fn() }),
}));
jest.mock("@/hooks/usePalette", () => ({ usePalette: () => ({}) }));
jest.mock("@/hooks/useSheetScale", () => ({
  useSheetScale: () => ({ pt: (size: number) => size, text: () => ({}) }),
}));
jest.mock("@/utils/analytics", () => ({ analytics: { track: jest.fn() } }));
jest.mock("@/utils/fiat", () => ({ fiatErrorMessage: jest.fn() }));
jest.mock("@/utils/userError", () => ({ userMessage: jest.fn() }));

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const open: NamedAccountView = {
  available: true,
  convertAvailable: true,
  verified: true,
  account: null,
  entries: [],
};

const account: NamedAccount = {
  status: "enabled",
  accountNumber: "9876543210",
  accountName: "JIT/ADA OBI",
  bankName: "Nombank MFB",
  availableMinor: "495050",
  convertibleMinor: "492500",
  movingMinor: null,
  autoConvert: false,
};

function render(view: NamedAccountView) {
  (useNamedAccount as jest.Mock).mockReturnValue({ data: view });
  let tree!: Renderer.ReactTestRenderer;
  act(() => {
    tree = Renderer.create(<NamedAccountPanel onLeave={jest.fn()} />);
  });
  return (type: string) =>
    tree.root.findAll((node) => (node.type as unknown) === type);
}

/** What the sheet's footer ends on for this answer from the server. */
function footer(view: NamedAccountView) {
  const named = render(view);
  return {
    actions: named("PillButton").map((button) => button.props.title),
    comingSoon: named("ComingSoonButton").length === 1,
  };
}

describe("creating a naira account", () => {
  it("is offered once the account is switched on and can convert", () => {
    expect(footer(open)).toEqual({
      actions: ["Create account"],
      comingSoon: false,
    });
  });

  it.each([
    ["switched off", { available: false, convertAvailable: false }],
    ["unable to convert", { convertAvailable: false }],
  ])("reads Coming soon with nothing to press while %s", (_, off) => {
    expect(footer({ ...open, ...off })).toEqual({
      actions: [],
      comingSoon: true,
    });
  });
});

describe("turning on auto-convert", () => {
  /** Flips the toggle, with the server answering with this account. */
  function toggle(on: boolean, saved: Partial<NamedAccount> = {}) {
    const [control] = render({ ...open, account })("Toggle");
    act(() => control.props.onValueChange(on));
    const [choice, { onSuccess }] = mockChoose.mock.calls[0];
    expect(choice).toBe(on);
    expect(mockAlert).not.toHaveBeenCalled();
    onSuccess({ ...open, account: { ...account, ...saved } });
  }

  beforeEach(() => jest.clearAllMocks());

  it("asks about the naira already there once the choice is saved", () => {
    toggle(true);

    expect(mockAlert).toHaveBeenCalledTimes(1);
    const [title, , buttons] = mockAlert.mock.calls[0];
    expect(title).toBe("Move ₦4,925 to dollars too?");
    expect(mockConvert).not.toHaveBeenCalled();

    const [keep, move] = buttons;
    expect(keep.onPress).toBeUndefined();
    move.onPress();
    expect(mockConvert).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["there is nothing to move", true, { convertibleMinor: null }],
    ["it is being turned off", false, {}],
  ])("asks nothing when %s", (_, on, saved) => {
    toggle(on, saved);
    expect(mockAlert).not.toHaveBeenCalled();
  });
});

describe("naira held in the account", () => {
  const button = (change: Partial<NamedAccount>) => {
    const { title, loading } = render({
      ...open,
      account: { ...account, ...change },
    })("PillButton")[0].props;
    return { title, loading };
  };

  it("offers to move it, then says it is moving until it lands", () => {
    expect(button({})).toEqual({ title: "Move to dollars", loading: false });
    expect(
      button({
        availableMinor: "50",
        convertibleMinor: null,
        movingMinor: "492500",
      })
    ).toEqual({ title: "Moving to dollars", loading: true });
  });
});
