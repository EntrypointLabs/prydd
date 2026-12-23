import React, { useState } from "react";
import { View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  useAnimatedStyle,
  withTiming,
} from "react-native-reanimated";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { useOnPhoto, useSurface } from "@/components/ui/glass";
import { useHeldPaymentActions } from "@/hooks/useHeldPayments";
import { cn } from "@/utils/cn";
import { isStuck, stuckReason, type HeldPayment } from "@/utils/heldPayments";
import {
  HeldControls,
  HeldGlyph,
  HeldRoute,
  heldTitle,
  useHeldAmount,
} from "./HeldParts";

/**
 * Sends waiting out a time lock, above the list of what already happened. The
 * space opens and closes with them, so the list below never jumps.
 */
export function HeldCards({
  payments,
  onOpen,
}: {
  payments: HeldPayment[];
  onOpen: (payment: HeldPayment) => void;
}) {
  const [height, setHeight] = useState(0);
  const space = useAnimatedStyle(() => ({
    height: withTiming(height, {
      duration: 320,
      easing: Easing.out(Easing.cubic),
    }),
  }));
  return (
    <Animated.View style={space}>
      <View
        className="absolute inset-x-0 top-0"
        onLayout={({ nativeEvent }) => setHeight(nativeEvent.layout.height)}
      >
        {payments.map((payment) => (
          <Animated.View
            key={payment.id}
            entering={FadeIn.duration(320)}
            exiting={FadeOut.duration(200)}
          >
            <HeldCard payment={payment} onOpen={() => onOpen(payment)} />
          </Animated.View>
        ))}
      </View>
    </Animated.View>
  );
}

function HeldCard({
  payment,
  onOpen,
}: {
  payment: HeldPayment;
  onOpen: () => void;
}) {
  const surface = useSurface();
  const onPhoto = useOnPhoto();
  const quiet = onPhoto ? surface.copy : "text-foreground/55";
  const amount = useHeldAmount(payment);
  const title = heldTitle(payment);
  return (
    <View
      className={cn(
        "mb-6 rounded-[18px] border px-4 pb-4 pt-3.5",
        onPhoto
          ? "border-white/[0.18] bg-white/10"
          : "border-foreground/[0.08] bg-[#FAFAFA] dark:bg-card"
      )}
    >
      <HapticPressable
        onPress={onOpen}
        accessibilityRole="button"
        accessibilityLabel={`${title}. ${amount} to ${payment.recipientLabel}. Details`}
      >
        <View className="flex-row items-center">
          <View className="w-[25px]">
            <HeldGlyph payment={payment} surface={surface} />
          </View>
          <Typography
            weight="600"
            className={cn("flex-1 text-[14px] leading-[20px]", quiet)}
          >
            {title}
          </Typography>
          <Ionicons
            name="information-circle-outline"
            size={20}
            color={surface.colors.caption}
          />
        </View>
        <View className="ml-[25px] mt-1.5">
          <HeldRoute payment={payment} surface={surface} />
        </View>
      </HapticPressable>
      <View className={cn("ml-[25px] mt-3 border-t pt-3", surface.divider)}>
        <Typography
          weight="500"
          className={cn("text-[14px] leading-[18px]", quiet)}
        >
          {explain(payment)}
        </Typography>
        <View className="mt-3.5 self-start">
          {isStuck(payment) ? (
            <SendAgain payment={payment} />
          ) : (
            <HeldControls payment={payment} surface={surface} />
          )}
        </View>
      </View>
    </View>
  );
}

function SendAgain({ payment }: { payment: HeldPayment }) {
  const surface = useSurface();
  const { busy, sendAgain } = useHeldPaymentActions();
  return (
    <HapticPressable
      onPress={() => void sendAgain(payment)}
      disabled={busy !== null}
      hitSlop={6}
      accessibilityRole="button"
      className={cn(
        "h-[34px] items-center justify-center rounded-full px-4",
        surface.primaryButton,
        busy && "opacity-40"
      )}
    >
      <Typography
        weight="600"
        className={cn("text-[14px]", surface.primaryButtonText)}
      >
        {payment.state === "failed" ? "Try again" : "Approve again"}
      </Typography>
    </HapticPressable>
  );
}

function explain(payment: HeldPayment): string {
  if (isStuck(payment)) return stuckReason(payment);
  if (payment.state === "sent") return "It is on its way.";
  return payment.state === "sending"
    ? "It is going out now and can no longer be cancelled."
    : "It goes out when the countdown ends. You can cancel until then.";
}
