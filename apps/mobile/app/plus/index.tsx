import React from "react";
import { ScrollView, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import { StatusBar } from "expo-status-bar";
import Ionicons from "@expo/vector-icons/Ionicons";

import { GlassButton } from "@/components/ui/atoms/Glass";
import { OnPhotoProvider } from "@/components/ui/glass";
import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { Reveal } from "@/components/ui/layout/FeaturePreviewScreen";
import {
  PLUS_CARD_RATIO,
  PlusCard,
  PlusCardLight,
} from "@/components/plus/PlusCard";
import { PlusPerkTable } from "@/components/plus/PlusPerkTable";
import { PLUS_PITCH } from "@/constants/Plus";
import { useModalFlow } from "@/contexts/ModalFlowContext";
import { usePlus } from "@/hooks/usePlus";
import { useSendGate } from "@/hooks/useSendGate";
import { analytics, bucketAmount } from "@/utils/analytics";
import { PLUS_THRESHOLD_USD, formatUsd } from "@/utils/plus";

const DISPLAY = { fontFamily: "Montserrat_900Black" } as const;
const WORDS_MS = 260;
const TABLE_MS = 380;

/**
 * Prydd Plus, read top to bottom: the card (where the Consumer stands), the
 * one line it is about, and what it gets them. Nothing else competes.
 */
export default function PryddPlusScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { from } = useLocalSearchParams<{ from?: string }>();
  const plus = usePlus();
  const { showSendModal } = useModalFlow();
  const gateSend = useSendGate();
  const status = plus.data ?? null;
  const member = status?.member === true;
  const cardWidth = Math.min(width - 64, 320);
  const threshold = formatUsd(status?.thresholdUsd ?? PLUS_THRESHOLD_USD);

  const close = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace((from ?? "/(tabs)") as never);
  };

  const spend = () => {
    analytics.track("plus_spend_tapped", {
      spent_bucket: bucketAmount(status?.spentUsd ?? 0) ?? "0",
    });
    gateSend(() => {
      router.navigate("/(tabs)" as never);
      showSendModal();
    });
  };

  return (
    <View className="flex-1 bg-black">
      <StatusBar style="light" />

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          flexGrow: 1,
          paddingTop: insets.top + 8,
          paddingHorizontal: 24,
          paddingBottom: 24,
        }}
      >
        <View className="flex-row justify-end">
          <OnPhotoProvider value>
            <GlassButton
              radius={999}
              accessibilityRole="button"
              accessibilityLabel="Close"
              onPress={close}
              className="h-9 w-9 items-center justify-center rounded-full"
              fallbackClassName="bg-white/10"
            >
              <Ionicons name="close" size={20} color="#FFFFFFB3" />
            </GlassButton>
          </OnPhotoProvider>
        </View>

        <View className="mt-4 items-center">
          <View>
            <PlusCardLight width={cardWidth} />
            {plus.isPending ? (
              <View
                // MEASURED-LAYOUT (follows the screen width)
                style={{
                  width: cardWidth,
                  height: cardWidth / PLUS_CARD_RATIO,
                }}
              />
            ) : (
              <PlusCard width={cardWidth} status={status} entrance="rise" />
            )}
          </View>
        </View>

        <Reveal delay={WORDS_MS}>
          <Typography
            accessibilityRole="header"
            className="mt-12 text-center text-[34px] uppercase leading-[34px] tracking-[-0.6px] text-white"
            style={DISPLAY}
          >
            {PLUS_PITCH.replace(", ", ",\n")}
          </Typography>
          <Typography
            weight="500"
            className="mx-auto mt-3 max-w-[290px] text-center text-[15px] leading-[21px] text-white/60"
          >
            {member
              ? "Your perks are on, for good."
              : `Spend your first ${threshold} with Prydd and Plus is yours for good.`}
          </Typography>
        </Reveal>

        <Reveal delay={TABLE_MS}>
          <View className="mt-9">
            <PlusPerkTable />
          </View>
          {!member && (
            <Typography
              weight="500"
              className="mt-4 text-[13px] leading-[18px] text-white/55"
            >
              Sends, bank transfers and checkout payments count.
            </Typography>
          )}
        </Reveal>
      </ScrollView>

      <View
        className="px-6 pt-3"
        // MEASURED-LAYOUT (safe-area inset)
        style={{ paddingBottom: insets.bottom + 12 }}
      >
        <HapticPressable
          accessibilityRole="button"
          onPress={member ? close : spend}
          className="h-14 items-center justify-center rounded-full bg-white"
        >
          <Typography weight="600" className="text-[15px] text-black">
            {member ? "Done" : "Send and get Plus"}
          </Typography>
        </HapticPressable>
      </View>
    </View>
  );
}
