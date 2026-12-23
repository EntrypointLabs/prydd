import React from "react";
import { ActivityIndicator, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";

import { tokenAmount, useSymbolOf } from "@/components/scheduled/ScheduleParts";
import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import type { Surface } from "@/components/ui/glass";
import { useHeldPaymentActions } from "@/hooks/useHeldPayments";
import { useSecondsUntil } from "@/hooks/useSecondsUntil";
import { cn } from "@/utils/cn";
import { clockLabel, isStuck, type HeldPayment } from "@/utils/heldPayments";

/** Where the payment stands, in the words of its card's first line. */
export function heldTitle(payment: HeldPayment): string {
  if (isStuck(payment)) return "Did not go out";
  if (payment.state === "sent") return "Sent";
  return payment.state === "sending" ? "Sending" : "Pending send";
}

export function useHeldAmount(payment: HeldPayment): string {
  return tokenAmount(
    payment.amountRaw,
    payment.mint,
    payment.decimals,
    useSymbolOf()(payment.mint)
  );
}

export function HeldGlyph({
  payment,
  surface,
}: {
  payment: HeldPayment;
  surface: Surface;
}) {
  return (
    <Ionicons
      name={
        isStuck(payment)
          ? "alert-circle"
          : payment.state === "sent"
            ? "checkmark-circle"
            : "time"
      }
      size={17}
      color={surface.colors.caption}
    />
  );
}

/** "$600.00 → Tolu". A long name gives way before the amount does. */
export function HeldRoute({
  payment,
  surface,
}: {
  payment: HeldPayment;
  surface: Surface;
}) {
  const amount = useHeldAmount(payment);
  return (
    <View className="flex-row items-center gap-1.5">
      <Typography
        weight="600"
        className={cn("text-[16px] tabular-nums leading-[21px]", surface.ink)}
      >
        {amount}
      </Typography>
      <Ionicons name="arrow-forward" size={14} color={surface.colors.caption} />
      <Typography
        weight="600"
        numberOfLines={1}
        // A shortened address is told apart by its ends, a name by its start.
        ellipsizeMode={
          payment.recipientLabel.includes("...") ? "middle" : "tail"
        }
        className={cn("shrink text-[16px] leading-[21px]", surface.ink)}
      >
        {payment.recipientLabel}
      </Typography>
    </View>
  );
}

const PILL = "h-[34px] items-center justify-center rounded-full";

/**
 * A quiet way to stop a held payment beside the time left, which turns into a
 * spinner as it goes and a tick once it has.
 */
export function HeldControls({
  payment,
  surface,
  ignorePress,
}: {
  payment: HeldPayment;
  surface: Surface;
  /** True when the touch was a swipe across a banner, not a press. */
  ignorePress?: () => boolean;
}) {
  const seconds = useSecondsUntil(payment.dueAt);
  const { busy, confirmCancel } = useHeldPaymentActions();
  const waiting = payment.state === "waiting" && seconds > 0;
  const face = waiting ? "clock" : payment.state === "sent" ? "sent" : "going";
  return (
    <View className="flex-row items-center gap-2">
      {waiting ? (
        <Animated.View exiting={FadeOut.duration(200)}>
          <HapticPressable
            onPress={() => {
              if (!ignorePress?.()) confirmCancel(payment);
            }}
            disabled={busy !== null}
            hitSlop={{ top: 6, bottom: 6, left: 6 }}
            accessibilityRole="button"
            accessibilityLabel="Cancel this payment"
            className={cn(PILL, "px-3", surface.chip, busy && "opacity-40")}
          >
            <Typography weight="500" className={cn("text-[14px]", surface.ink)}>
              Cancel
            </Typography>
          </HapticPressable>
        </Animated.View>
      ) : null}
      <View
        pointerEvents="none"
        className={cn(PILL, "min-w-[66px] px-3.5", surface.primaryButton)}
      >
        <Animated.View
          key={face}
          entering={FadeIn.duration(240)}
          exiting={FadeOut.duration(120)}
        >
          {face === "clock" ? (
            <Typography
              weight="600"
              className={cn(
                "text-[14px] tabular-nums",
                surface.primaryButtonText
              )}
            >
              {clockLabel(seconds)}
            </Typography>
          ) : face === "sent" ? (
            <Typography className={surface.primaryButtonText}>
              <Ionicons name="checkmark" size={18} />
            </Typography>
          ) : (
            <ActivityIndicator
              size="small"
              className={surface.primaryButtonText}
            />
          )}
        </Animated.View>
      </View>
    </View>
  );
}
