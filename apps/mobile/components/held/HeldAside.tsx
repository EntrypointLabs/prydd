import React from "react";
import { ActivityIndicator, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { useHeldPaymentActions } from "@/hooks/useHeldPayments";
import { useSecondsUntil } from "@/hooks/useSecondsUntil";
import { clockLabel, type HeldPayment } from "@/utils/heldPayments";

/**
 * The right side of a held payment's banner: the time left and a quiet way to
 * stop it, then a spinner as it goes and a tick once it has.
 */
export function HeldAside({
  payment,
  ignorePress,
}: {
  payment: HeldPayment;
  /** True when the touch was a swipe across the banner, not a press. */
  ignorePress: () => boolean;
}) {
  const seconds = useSecondsUntil(payment.dueAt);
  const { busy, confirmCancel } = useHeldPaymentActions();
  const waiting = payment.state === "waiting" && seconds > 0;
  const face = waiting ? "clock" : payment.state === "sent" ? "sent" : "going";
  return (
    <View className="flex-row items-center">
      {waiting ? (
        <Animated.View exiting={FadeOut.duration(200)}>
          <HapticPressable
            onPress={() => {
              if (!ignorePress()) confirmCancel(payment);
            }}
            disabled={busy !== null}
            accessibilityRole="button"
            accessibilityLabel="Cancel this payment"
            className="h-11 justify-center px-3"
          >
            <Typography
              weight="600"
              className={
                busy
                  ? "text-[14px] text-[#0E0F0C]/30"
                  : "text-[14px] text-[#0E0F0C]/65"
              }
            >
              Cancel
            </Typography>
          </HapticPressable>
        </Animated.View>
      ) : null}
      <View
        pointerEvents="none"
        className="h-10 min-w-[68px] items-center justify-center rounded-full bg-[#0E0F0C] px-3.5"
      >
        <Animated.View
          key={face}
          entering={FadeIn.duration(240)}
          exiting={FadeOut.duration(120)}
        >
          {face === "clock" ? (
            <Typography
              weight="700"
              className="text-[15px] tabular-nums text-white"
            >
              {clockLabel(seconds)}
            </Typography>
          ) : face === "sent" ? (
            <Ionicons name="checkmark" size={20} color="#FFFFFF" />
          ) : (
            <ActivityIndicator size="small" color="#FFFFFF" />
          )}
        </Animated.View>
      </View>
    </View>
  );
}
