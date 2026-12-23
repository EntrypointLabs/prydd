import React, { useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  useAnimatedStyle,
  withTiming,
} from "react-native-reanimated";

import { tokenAmount, useSymbolOf } from "@/components/scheduled/ScheduleParts";
import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { CancelHeldSheet } from "@/components/held/HeldSheets";
import { useHeldPaymentActions } from "@/hooks/useHeldPayments";
import { useSecondsUntil } from "@/hooks/useSecondsUntil";
import { cn } from "@/utils/cn";
import { clockLabel, type HeldPayment } from "@/utils/heldPayments";

export function useHeldAmount(payment: HeldPayment): string {
  return tokenAmount(
    payment.amountRaw,
    payment.mint,
    payment.decimals,
    useSymbolOf()(payment.mint)
  );
}

/** Who it goes to. A shortened address is told apart by its ends, a name by its start. */
export function HeldRecipient({
  payment,
  prefix,
  weight = "500",
  className,
}: {
  payment: HeldPayment;
  prefix?: string;
  weight?: "500" | "600";
  className?: string;
}) {
  return (
    <Typography
      weight={weight}
      numberOfLines={1}
      ellipsizeMode={payment.recipientLabel.includes("...") ? "middle" : "tail"}
      className={className}
    >
      {prefix ? `${prefix} ` : null}
      {payment.recipientLabel}
    </Typography>
  );
}

/** Colours for the controls, which sit on a wash on Home and on the page in Activity. */
export interface ControlTone {
  cancel: string;
  cancelText: string;
  pill: string;
  pillText: string;
  pillColor: string;
}

/** The circle is as wide as the pills are tall. */
const SIZES = {
  banner: {
    height: 34,
    clock: 66,
    pill: "h-[34px]",
    cancel: "px-3",
    gap: "gap-1.5",
    text: "text-[14px]",
    tick: 19,
    spinner: "",
  },
  card: {
    height: 32,
    clock: 78,
    pill: "h-[32px]",
    cancel: "w-[78px]",
    gap: "gap-3",
    text: "text-[13px]",
    tick: 17,
    spinner: "scale-90",
  },
  row: {
    height: 28,
    clock: 56,
    pill: "h-[28px]",
    cancel: "w-[60px]",
    gap: "gap-2",
    text: "text-[13px]",
    tick: 15,
    spinner: "scale-75",
  },
};
const CHANGE = { duration: 320, easing: Easing.out(Easing.cubic) };

/**
 * A quiet way to stop a held payment beside the time left. Once the time is up
 * the clock closes into a circle, which spins as it goes and ticks once it has.
 */
export function HeldControls({
  payment,
  tone,
  size,
  ignorePress,
}: {
  payment: HeldPayment;
  tone: ControlTone;
  size: keyof typeof SIZES;
  /** True when the touch was a swipe across a banner, not a press. */
  ignorePress?: () => boolean;
}) {
  const measure = SIZES[size];
  const seconds = useSecondsUntil(payment.dueAt);
  const { busy, cancelNow } = useHeldPaymentActions();
  const [asking, setAsking] = useState(false);
  const waiting = payment.state === "waiting" && seconds > 0;
  const face = waiting ? "clock" : payment.state === "sent" ? "sent" : "going";
  const shape = useAnimatedStyle(
    () => ({
      width: withTiming(waiting ? measure.clock : measure.height, CHANGE),
    }),
    [waiting, measure]
  );
  return (
    <View className={cn("flex-row items-center", measure.gap)}>
      {waiting ? (
        <Animated.View exiting={FadeOut.duration(200)}>
          <HapticPressable
            onPress={() => {
              if (!ignorePress?.()) setAsking(true);
            }}
            disabled={busy !== null}
            hitSlop={{ top: 10, bottom: 10, left: 8 }}
            accessibilityRole="button"
            accessibilityLabel="Cancel this payment"
            className={cn(
              "items-center justify-center rounded-full",
              measure.pill,
              measure.cancel,
              tone.cancel,
              busy && "opacity-40"
            )}
          >
            <Typography
              weight="500"
              className={cn(measure.text, tone.cancelText)}
            >
              Cancel
            </Typography>
          </HapticPressable>
        </Animated.View>
      ) : null}
      <Animated.View pointerEvents="none" style={shape}>
        <View
          className={cn(
            "items-center justify-center overflow-hidden rounded-full",
            measure.pill,
            tone.pill
          )}
        >
          <Animated.View
            key={face}
            entering={FadeIn.duration(240).delay(80)}
            exiting={FadeOut.duration(120)}
          >
            {face === "clock" ? (
              <Typography
                weight="600"
                numberOfLines={1}
                className={cn("tabular-nums", measure.text, tone.pillText)}
              >
                {clockLabel(seconds)}
              </Typography>
            ) : face === "sent" ? (
              <Ionicons
                name="checkmark"
                size={measure.tick}
                color={tone.pillColor}
              />
            ) : (
              <View className={measure.spinner}>
                <ActivityIndicator size="small" color={tone.pillColor} />
              </View>
            )}
          </Animated.View>
        </View>
      </Animated.View>
      <CancelHeldSheet
        visible={asking && waiting}
        onClose={() => setAsking(false)}
        onCancel={() => void cancelNow(payment)}
      />
    </View>
  );
}
