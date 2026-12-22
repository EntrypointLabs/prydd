import React from "react";
import { View, useWindowDimensions } from "react-native";
import { BottomSheetScrollView } from "@gorhom/bottom-sheet";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { Divider } from "@/components/ui/atoms/Divider";
import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { IconSymbol } from "@/components/ui/atoms/IconSymbol";
import { RaisedSurface } from "@/components/ui/atoms/RaisedSurface";
import { Typography } from "@/components/ui/atoms/Typography";
import { usePalette } from "@/hooks/usePalette";
import { analytics } from "@/utils/analytics";
import { copyToClipboard } from "@/utils/clipboard";
import { cn } from "@/utils/cn";

const CARD_RADIUS = 32;

/** Narrow phones trade margin for room, so a full card still clears its button. */
export function useNarrowSheet(): boolean {
  return useWindowDimensions().width < 380;
}

/** Scrolling content with its action pinned below, clear of a short phone's fold. */
export function SheetPanel({
  footer,
  children,
}: {
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { bottom } = useSafeAreaInsets();
  const margin = useNarrowSheet() ? "px-[24px]" : "px-[32px]";
  return (
    <>
      <View className="flex-1">
        <BottomSheetScrollView
          className="flex-1"
          contentContainerClassName={cn("pb-[48px] pt-[16px]", margin)}
          showsVerticalScrollIndicator={false}
        >
          {children}
        </BottomSheetScrollView>
        <EdgeFade edge="top" />
        <EdgeFade edge="bottom" />
      </View>
      <View className={margin} style={{ paddingBottom: Math.max(bottom, 24) }}>
        {footer}
      </View>
    </>
  );
}

/** Content and card shadows melt into the sheet where the list is cut off. */
function EdgeFade({ edge }: { edge: "top" | "bottom" }) {
  const { background } = usePalette();
  const top = edge === "top";
  return (
    <View
      pointerEvents="none"
      className={cn(
        "absolute inset-x-0",
        top ? "top-0 h-[16px]" : "bottom-0 h-[24px]"
      )}
    >
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={background} stopOpacity={top ? 1 : 0} />
            <Stop offset="1" stopColor={background} stopOpacity={top ? 0 : 1} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#fade)" />
      </Svg>
    </View>
  );
}

/**
 * The bank-details card every naira surface shares. `strip` is its tinted foot,
 * sized so a 26pt switch sits 19pt from both edges and follows the 32pt corner.
 */
export function Card({
  children,
  strip,
}: {
  children: React.ReactNode;
  strip?: React.ReactNode;
}) {
  const narrow = useNarrowSheet();
  return (
    <RaisedSurface radius={CARD_RADIUS}>
      <View
        className={cn(
          narrow ? "p-[24px]" : "p-[32px]",
          strip && !narrow && "pb-[30px]"
        )}
      >
        {children}
      </View>
      {strip ? (
        <View
          className={cn(
            "h-[64px] flex-row items-center bg-foreground/[0.025] pr-[19px]",
            narrow ? "pl-[24px]" : "pl-[32px]"
          )}
        >
          {strip}
        </View>
      ) : null}
    </RaisedSurface>
  );
}

export function CardTitle({
  title,
  subtitle,
}: {
  title: string;
  subtitle: string;
}) {
  return (
    <View>
      <Typography
        weight="600"
        className="text-[17px] leading-[20px] tracking-[-0.5px] text-foreground"
      >
        {title}
      </Typography>
      <Typography
        weight="500"
        className="mt-[3px] text-[14px] leading-[17px] tracking-[-0.4px] text-foreground/30"
      >
        {subtitle}
      </Typography>
    </View>
  );
}

export function CardRule({ className }: { className?: string }) {
  const palette = usePalette();
  return (
    <Divider
      type="dashed"
      color={palette.fg(0.13)}
      className={cn("my-[20px]", className)}
    />
  );
}

export function CopyRow({
  label,
  value,
  copyValue,
  copyLabel,
  receiveKind,
}: {
  label: string;
  value: string;
  copyValue?: string;
  copyLabel: string;
  receiveKind?: "address" | "account_number";
}) {
  const palette = usePalette();
  return (
    <HapticPressable
      feedback="none"
      accessibilityRole="button"
      accessibilityLabel={`Copy ${copyLabel}`}
      accessibilityValue={{ text: value }}
      hitSlop={{ top: 6, bottom: 6, left: 16, right: 16 }}
      onPress={() => {
        if (receiveKind) {
          analytics.track("receive_details_copied", { kind: receiveKind });
        }
        void copyToClipboard(copyValue ?? value, copyLabel);
      }}
    >
      <Typography
        weight="500"
        className="text-[14px] leading-[17px] tracking-[-0.4px] text-foreground/30"
      >
        {label}
      </Typography>
      <View className="mt-[4px] flex-row items-center justify-between">
        <Typography
          weight="500"
          className="flex-1 pr-[16px] text-[14px] leading-[17px] tracking-[-0.4px] text-foreground"
        >
          {value}
        </Typography>
        <View className="mr-[1px] -scale-x-100">
          <IconSymbol
            name="rectangle.portrait.on.rectangle.portrait"
            size={13}
            weight="semibold"
            color={palette.fg(0.3)}
          />
        </View>
      </View>
    </HapticPressable>
  );
}
