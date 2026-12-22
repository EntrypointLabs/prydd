import React, { forwardRef, useCallback, useMemo, useState } from "react";
import { Share, View } from "react-native";
import {
  BottomSheetBackdropProps,
  BottomSheetModal,
  BottomSheetView,
  useBottomSheetModal,
} from "@gorhom/bottom-sheet";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Typography } from "@/components/ui/atoms/Typography";
import { PillButton } from "@/components/ui/kit";
import { BlurBackdrop } from "@/components/ui/molecules/BlurBackdrop";
import { SegmentedToggle } from "@/components/ui/molecules/SegmentedToggle";
import { Rise } from "@/components/ui/motion/Rise";
import { NamedAccountPanel } from "@/components/ui/organisms/naira/NamedAccountPanel";
import {
  Card,
  CardRule,
  CardTitle,
  CopyRow,
  SheetPanel,
} from "@/components/ui/organisms/naira/parts";
import { ScreenThemeProvider } from "@/contexts/ScreenThemeContext";
import { usePalette } from "@/hooks/usePalette";
import { useWalletAddress } from "@/hooks/useWalletAddress";
import { analytics } from "@/utils/analytics";
import { currencyFlagUrl } from "@/utils/currencies";

const WAYS = [
  {
    value: "fiat",
    label: "Fiat",
    mark: { uri: currencyFlagUrl("NGN") ?? undefined },
  },
  { value: "crypto", label: "Crypto", mark: require("@/assets/icons/sol.png") },
] as const;

type Way = (typeof WAYS)[number]["value"];

/** Everything someone needs to pay the Consumer: their naira account, or their wallet address. */
export const BankDetailsSheet = forwardRef<BottomSheetModal>((_props, ref) => {
  const palette = usePalette();
  const { top } = useSafeAreaInsets();
  const snapPoints = useMemo(() => ["100%"], []);
  const renderBackdrop = useCallback(
    (props: BottomSheetBackdropProps) => <BlurBackdrop {...props} />,
    []
  );

  return (
    <BottomSheetModal
      ref={ref}
      snapPoints={snapPoints}
      topInset={top}
      enableDynamicSizing={false}
      backdropComponent={renderBackdrop}
      enablePanDownToClose
      // Left on, the whole sheet reads out as one block with nothing to press.
      accessible={false}
      handleIndicatorStyle={{ display: "none" }}
      backgroundStyle={{
        backgroundColor: palette.background,
        borderRadius: 39,
        borderCurve: "continuous",
      }}
      containerStyle={{ zIndex: 1 }}
    >
      <ScreenThemeProvider>
        <AccountDetails />
      </ScreenThemeProvider>
    </BottomSheetModal>
  );
});

BankDetailsSheet.displayName = "BankDetailsSheet";

/** Mounted only while the sheet is open, so it starts on Fiat every time. */
function AccountDetails() {
  const { dismiss } = useBottomSheetModal();
  const [way, setWay] = useState<Way>("fiat");

  return (
    <BottomSheetView className="h-full flex-1">
      <View className="mb-[30px] items-center pt-[13px]">
        <Typography
          accessibilityRole="header"
          weight="600"
          className="text-[17px] leading-[20px] tracking-[-0.5px] text-foreground"
        >
          Account details
        </Typography>
        <Typography
          weight="500"
          className="mt-[5px] text-[13px] leading-[16px] tracking-[-0.4px] text-foreground/30"
        >
          Everything someone needs to pay you
        </Typography>
      </View>
      <SegmentedToggle options={WAYS} value={way} onChange={setWay} />
      {way === "fiat" ? (
        <NamedAccountPanel onLeave={() => dismiss()} />
      ) : (
        <WalletPanel />
      )}
    </BottomSheetView>
  );
}

function WalletPanel() {
  const address = useWalletAddress();

  if (!address) {
    return (
      <SheetPanel>
        <Rise>
          <Card>
            <CardTitle
              title="Your wallet address isn't ready yet"
              subtitle="Check your connection and open this again in a moment."
            />
          </Card>
        </Rise>
      </SheetPanel>
    );
  }

  const share = () => {
    analytics.track("receive_details_shared", { kind: "address" });
    void Share.share({ message: `Solana wallet: ${address}` });
  };

  return (
    <SheetPanel
      footer={
        <PillButton
          title="Share wallet address"
          tone="quiet"
          className="h-[48px] bg-[#F6F6F6] dark:bg-muted"
          textClassName="text-[16px] tracking-[-0.4px]"
          onPress={share}
        />
      }
    >
      <Rise>
        <Card>
          <CardTitle
            title="Wallet address"
            subtitle="Only send Solana assets to this address"
          />
          <CardRule />
          <CopyRow
            label="Solana"
            value={address}
            copyLabel="wallet address"
            receiveKind="address"
          />
        </Card>
      </Rise>
    </SheetPanel>
  );
}
