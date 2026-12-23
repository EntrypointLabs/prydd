import React, { useState } from "react";
import { View } from "react-native";
import { FontAwesome6, Ionicons } from "@expo/vector-icons";
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  LinearTransition,
  ReduceMotion,
} from "react-native-reanimated";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { useOnPhoto, useSurface } from "@/components/ui/glass";
import { usePalette } from "@/hooks/usePalette";
import { useSecondsUntil } from "@/hooks/useSecondsUntil";
import { cn } from "@/utils/cn";
import { isStuck, stuckReason, type HeldPayment } from "@/utils/heldPayments";
import {
  type ControlTone,
  HeldControls,
  HeldRecipient,
  useHeldAmount,
} from "./HeldParts";
import { TimeLockSheet } from "./HeldSheets";

const RESIZE = LinearTransition.duration(280)
  .easing(Easing.out(Easing.cubic))
  .reduceMotion(ReduceMotion.System);

export interface HeldRow {
  held: HeldPayment;
  onPress?: () => void;
}

/** Greys taken from the ink, so the card sits as lightly on either page. */
function useCardTone() {
  const surface = useSurface();
  const onPhoto = useOnPhoto();
  const { dark, fg, primaryForeground } = usePalette();
  if (onPhoto)
    return {
      card: "border-white/[0.18] bg-white/10",
      line: "bg-white/[0.12]",
      quiet: "text-white/[0.56]",
      quietColor: "rgba(255,255,255,0.56)",
      ink: surface.ink,
      controls: {
        cancel: surface.chip,
        cancelText: surface.ink,
        pill: surface.primaryButton,
        pillText: surface.primaryButtonText,
        pillColor: "#000000",
      },
    };
  return {
    card: dark
      ? "border-foreground/[0.08] bg-foreground/[0.03]"
      : "border-foreground/[0.06] bg-foreground/[0.012]",
    line: "bg-foreground/[0.08]",
    quiet: dark ? "text-foreground/40" : "text-foreground/30",
    quietColor: fg(dark ? 0.4 : 0.3),
    ink: surface.ink,
    controls: {
      cancel: dark ? "bg-foreground/10" : "bg-foreground/[0.035]",
      cancelText: surface.ink,
      pill: surface.primaryButton,
      pillText: surface.primaryButtonText,
      pillColor: primaryForeground,
    },
  };
}

/**
 * Sends waiting out a time lock, in place among the day's rows. One on its own
 * says what it is waiting for; back-to-back ones share a card and drop that
 * line, so several stay short.
 */
export function HeldCard({ rows }: { rows: HeldRow[] }) {
  const tone = useCardTone();
  const [explaining, setExplaining] = useState(false);
  const alone = rows.length === 1;
  return (
    <Animated.View
      entering={FadeIn.duration(280)}
      exiting={FadeOut.duration(200)}
      layout={RESIZE}
    >
      <View
        className={cn(
          "my-3 overflow-hidden rounded-[16px] border px-[15px] pb-4 pt-[15px]",
          tone.card
        )}
      >
        <View className="flex-row items-center">
          <View
            className="h-[14px] w-[14px] items-center justify-center rounded-[3px]"
            // DYNAMIC-COLOR
            style={{ backgroundColor: tone.quietColor }}
          >
            <FontAwesome6 name="arrow-up" size={9} solid color="#FFFFFF" />
          </View>
          <Typography
            weight="500"
            className={cn("ml-[7px] flex-1 leading-[18px]", tone.quiet)}
          >
            {alone ? title(rows[0].held) : `${rows.length} pending sends`}
          </Typography>
          <HapticPressable
            onPress={() => setExplaining(true)}
            hitSlop={14}
            accessibilityRole="button"
            accessibilityLabel="About the time lock"
          >
            <Ionicons
              name="information-circle-outline"
              size={18}
              color={tone.quietColor}
            />
          </HapticPressable>
        </View>
        {rows.map((row, index) => (
          <Animated.View
            key={row.held.id}
            entering={FadeIn.duration(280)}
            exiting={FadeOut.duration(200)}
            layout={RESIZE}
            className={cn(
              "pl-[21px]",
              alone ? "mt-2" : index === 0 ? "mt-3" : "mt-5"
            )}
          >
            <Send row={row} tone={tone} alone={alone} />
          </Animated.View>
        ))}
        {alone ? (
          <Animated.View entering={FadeIn.duration(280)} className="pl-[21px]">
            <Wait row={rows[0]} tone={tone} />
          </Animated.View>
        ) : null}
      </View>
      <TimeLockSheet
        visible={explaining}
        waitSeconds={rows[0].held.waitSeconds}
        onClose={() => setExplaining(false)}
      />
    </Animated.View>
  );
}

type CardTone = ReturnType<typeof useCardTone>;

function Send({
  row: { held, onPress },
  tone,
  alone,
}: {
  row: HeldRow;
  tone: CardTone;
  alone: boolean;
}) {
  const amount = useHeldAmount(held);
  return (
    <View className="flex-row items-center gap-3">
      <HapticPressable
        className="flex-1 flex-row items-center gap-2"
        onPress={onPress}
        hitSlop={{ top: 8, bottom: 8 }}
        accessibilityRole="button"
        accessibilityLabel={`${title(held)}, ${amount} to ${held.recipientLabel}. Details`}
      >
        <Typography weight="600" className={cn("leading-[20px]", tone.ink)}>
          {amount}
        </Typography>
        <FontAwesome6
          name="arrow-right"
          size={11}
          solid
          color={tone.quietColor}
        />
        <HeldRecipient
          payment={held}
          weight="600"
          className={cn("shrink leading-[20px]", tone.ink)}
        />
      </HapticPressable>
      {alone ? null : isStuck(held) ? (
        <Options tone={tone.controls} onPress={onPress} />
      ) : (
        <HeldControls payment={held} size="row" tone={tone.controls} />
      )}
    </View>
  );
}

function Wait({
  row: { held, onPress },
  tone,
}: {
  row: HeldRow;
  tone: CardTone;
}) {
  const waiting = useSecondsUntil(held.dueAt) > 0 && held.state === "waiting";
  const stuck = isStuck(held);
  return (
    <>
      <View className={cn("mt-2.5 h-px", tone.line)} />
      <Typography
        weight="500"
        className={cn(
          "mt-[15px] max-w-[260px] leading-[17px]",
          stuck ? tone.ink : tone.quiet
        )}
      >
        {stuck
          ? stuckReason(held)
          : waiting
            ? "Wait until the countdown is finished to complete the send."
            : "It is going out now."}
      </Typography>
      <View className="mt-4 flex-row">
        {stuck ? (
          <Options tone={tone.controls} onPress={onPress} />
        ) : (
          <HeldControls payment={held} size="card" tone={tone.controls} />
        )}
      </View>
    </>
  );
}

/** For one that did not go out: trying again and giving up are both inside. */
function Options({
  tone,
  onPress,
}: {
  tone: ControlTone;
  onPress?: () => void;
}) {
  return (
    <HapticPressable
      onPress={onPress}
      hitSlop={10}
      accessibilityRole="button"
      className={cn(
        "h-[32px] items-center justify-center rounded-full px-4",
        tone.cancel
      )}
    >
      <Typography weight="500" className={tone.cancelText}>
        See options
      </Typography>
    </HapticPressable>
  );
}

function title(held: HeldPayment): string {
  if (isStuck(held)) return "Did not go out";
  return held.state === "waiting" ? "Pending send" : "Sending";
}
