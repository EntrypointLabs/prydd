import React from "react";
import Renderer, { act } from "react-test-renderer";

import { NamedAccountPanel } from "@/components/ui/organisms/naira/NamedAccountPanel";
import { useNamedAccount } from "@/hooks/useNamedAccount";
import type { NamedAccountView } from "@/utils/named-account";

jest.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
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
  Card: "Card",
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
jest.mock("@/hooks/useDisplayRates", () => ({ useDisplayRates: jest.fn() }));
jest.mock("@/hooks/useNamedAccount", () => ({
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

/** What the sheet's footer ends on for this answer from the server. */
function footer(view: NamedAccountView) {
  (useNamedAccount as jest.Mock).mockReturnValue({ data: view });
  let tree!: Renderer.ReactTestRenderer;
  act(() => {
    tree = Renderer.create(<NamedAccountPanel onLeave={jest.fn()} />);
  });
  const named = (type: string) =>
    tree.root.findAll((node) => (node.type as unknown) === type);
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
