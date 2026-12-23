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
import { PillButton } from "@/components/ui/kit/PillButton";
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
import { CRYPTO_MARK, FIAT_MARKS } from "@/constants/accountMarks";
import { ScreenThemeProvider } from "@/contexts/ScreenThemeContext";
import { usePalette } from "@/hooks/usePalette";
import { useSheetScale } from "@/hooks/useSheetScale";
import { useWalletAddress } from "@/hooks/useWalletAddress";
import { analytics } from "@/utils/analytics";

const WAYS = [
  { value: "fiat", label: "Fiat", mark: FIAT_MARKS[0].source },
  { value: "crypto", label: "Crypto", mark: CRYPTO_MARK.source },
] as const;

type Way = (typeof WAYS)[number]["value"];

/** Everything someone needs to pay the Consumer: their naira account, or their wallet address. */
export const BankDetailsSheet = forwardRef<BottomSheetModal>((_props, ref) => {
  const palette = usePalette();
  const { pt } = useSheetScale();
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
      handleStyle={{ padding: pt(10) }}
      handleIndicatorStyle={{ display: "none" }}
      backgroundStyle={{
        backgroundColor: palette.background,
        borderRadius: pt(39),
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
  const { pt, text } = useSheetScale();
  const [way, setWay] = useState<Way>("fiat");

  return (
    <BottomSheetView className="h-full flex-1">
      <View
        className="items-center"
        // MEASURED-LAYOUT (scaled to the screen width by useSheetScale)
        style={{ paddingTop: pt(13), paddingBottom: pt(30), gap: pt(5) }}
      >
        <Typography
          accessibilityRole="header"
          weight="600"
          style={text("title")}
        >
          Account details
        </Typography>
        <Typography
          weight="500"
          className="text-foreground/30"
          style={text("note")}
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
  const { pt, text } = useSheetScale();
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
          className="bg-[#F6F6F6] dark:bg-muted"
          // MEASURED-LAYOUT (scaled to the screen width by useSheetScale)
          style={{ height: pt(48) }}
          textStyle={text("action")}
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
