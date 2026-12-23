import React from "react";
import { View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { StatusBar } from "expo-status-bar";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { Reveal } from "@/components/ui/layout/FeaturePreviewScreen";
import { PlusCard, PlusCardLight } from "@/components/plus/PlusCard";
import { usePlus } from "@/hooks/usePlus";

const DISPLAY = { fontFamily: "Montserrat_900Black" } as const;
const CARD_DELAY_MS = 120;
const WORDS_MS = 760;
const BUTTON_MS = 1000;

/**
 * Shown once, the first time Home finds the Consumer a member: their card
 * turns over into view, and that is the whole message.
 */
export default function PlusWelcomeScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const status = usePlus().data ?? null;
  const cardWidth = Math.min(width - 64, 320);

  const done = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace("/(tabs)" as never);
  };

  return (
    <View className="flex-1 bg-black">
      <StatusBar style="light" />

      <View
        className="flex-1 items-center justify-center px-6"
        // MEASURED-LAYOUT (safe-area inset)
        style={{ paddingTop: insets.top }}
      >
        <View>
          <PlusCardLight width={cardWidth} />
          <PlusCard
            width={cardWidth}
            status={status}
            entrance="flip"
            delay={CARD_DELAY_MS}
          />
        </View>

        <Reveal delay={WORDS_MS}>
          <Typography
            accessibilityRole="header"
            className="mt-14 text-center text-[40px] uppercase leading-[38px] tracking-[-0.8px] text-white"
            style={DISPLAY}
          >
            Plus is yours
          </Typography>
          <Typography
            weight="500"
            className="mx-auto mt-3 max-w-[290px] text-center text-[15px] leading-[21px] text-white/60"
          >
            Free transfers, cheaper swaps and priority support are on, for good.
          </Typography>
        </Reveal>
      </View>

      <View
        className="px-6 pt-3"
        // MEASURED-LAYOUT (safe-area inset)
        style={{ paddingBottom: insets.bottom + 12 }}
      >
        <Reveal delay={BUTTON_MS}>
          <HapticPressable
            accessibilityRole="button"
            onPress={done}
            className="h-14 items-center justify-center rounded-full bg-white"
          >
            <Typography weight="600" className="text-[15px] text-black">
              Got it
            </Typography>
          </HapticPressable>
        </Reveal>
      </View>
    </View>
  );
}
