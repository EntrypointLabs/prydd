import React from "react";
import { View } from "react-native";
import { BottomSheetScrollView } from "@gorhom/bottom-sheet";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { Divider } from "@/components/ui/atoms/Divider";
import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { IconSymbol } from "@/components/ui/atoms/IconSymbol";
import { RaisedSurface } from "@/components/ui/atoms/RaisedSurface";
import { Typography } from "@/components/ui/atoms/Typography";
import { usePalette } from "@/hooks/usePalette";
import { useSheetScale } from "@/hooks/useSheetScale";
import { analytics } from "@/utils/analytics";
import { copyToClipboard } from "@/utils/clipboard";
import { cn } from "@/utils/cn";

/** The gap from the screen to the card, and from the card to what it holds. */
const MARGIN = 32;

/** Scrolling content with its action pinned below, clear of a short phone's fold. */
export function SheetPanel({
  footer,
  children,
}: {
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { bottom } = useSafeAreaInsets();
  const { pt } = useSheetScale();
  const paddingHorizontal = pt(MARGIN);
  return (
    <>
      <View className="flex-1">
        <BottomSheetScrollView
          className="flex-1"
          contentContainerStyle={{
            paddingHorizontal,
            paddingTop: pt(16),
            paddingBottom: pt(48),
          }}
          showsVerticalScrollIndicator={false}
        >
          {children}
        </BottomSheetScrollView>
        <EdgeFade edge="top" />
        <EdgeFade edge="bottom" />
      </View>
      <View
        // MEASURED-LAYOUT (useSheetScale and the safe-area inset)
        style={{ paddingHorizontal, paddingBottom: Math.max(bottom, pt(24)) }}
      >
        {footer}
      </View>
    </>
  );
}

/** Content and card shadows melt into the sheet where the list is cut off. */
function EdgeFade({ edge }: { edge: "top" | "bottom" }) {
  const { background } = usePalette();
  const { pt } = useSheetScale();
  const top = edge === "top";
  return (
    <View
      pointerEvents="none"
      className={cn("absolute inset-x-0", top ? "top-0" : "bottom-0")}
      // MEASURED-LAYOUT (scaled to the screen width by useSheetScale)
      style={{ height: pt(top ? 16 : 24) }}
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
 * The bank-details card. `strip` is its tinted foot, sized so a 26pt switch sits
 * 19pt from both edges and follows the 32pt corner.
 */
export function Card({
  children,
  strip,
}: {
  children: React.ReactNode;
  strip?: React.ReactNode;
}) {
  const { pt } = useSheetScale();
  return (
    <RaisedSurface radius={pt(32)}>
      <View
        // MEASURED-LAYOUT (scaled to the screen width by useSheetScale)
        style={{ padding: pt(MARGIN), paddingBottom: pt(strip ? 30 : MARGIN) }}
      >
        {children}
      </View>
      {strip ? (
        <View
          className="flex-row items-center bg-foreground/[0.025]"
          // MEASURED-LAYOUT (scaled to the screen width by useSheetScale)
          style={{
            height: pt(64),
            paddingLeft: pt(MARGIN),
            paddingRight: pt(19),
          }}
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
  const { pt, text } = useSheetScale();
  return (
    <View
      // MEASURED-LAYOUT (scaled to the screen width by useSheetScale)
      style={{ gap: pt(3) }}
    >
      <Typography weight="600" style={text("title")}>
        {title}
      </Typography>
      <Typography
        weight="500"
        className="text-foreground/30"
        style={text("body")}
      >
        {subtitle}
      </Typography>
    </View>
  );
}

export function CardRule({ gap = 20 }: { gap?: number }) {
  const palette = usePalette();
  const { pt } = useSheetScale();
  return (
    <View
      // MEASURED-LAYOUT (scaled to the screen width by useSheetScale)
      style={{ paddingVertical: pt(gap) }}
    >
      <Divider
        type="dashed"
        color={palette.fg(0.13)}
        dashLength={pt(8)}
        dashGap={pt(8)}
        className="my-0"
      />
    </View>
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
  const { pt, text } = useSheetScale();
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
        className="text-foreground/30"
        style={text("body")}
      >
        {label}
      </Typography>
      <View
        className="flex-row items-center justify-between"
        // MEASURED-LAYOUT (scaled to the screen width by useSheetScale)
        style={{ marginTop: pt(4), gap: pt(16) }}
      >
        <Typography weight="500" className="flex-1" style={text("body")}>
          {value}
        </Typography>
        <View className="mr-px -scale-x-100">
          <IconSymbol
            name="rectangle.portrait.on.rectangle.portrait"
            size={pt(13)}
            weight="semibold"
            color={palette.fg(0.3)}
          />
        </View>
      </View>
    </HapticPressable>
  );
}
