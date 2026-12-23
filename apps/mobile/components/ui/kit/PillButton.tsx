import React from "react";
import {
  ActivityIndicator,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { usePalette } from "@/hooks/usePalette";
import { cn } from "@/utils/cn";

/**
 * The page call to action. `solid` is the one filled button a screen
 * gets; `quiet` is everything else. `size="sm"` is the inline `h-11` action
 * used inside cards (retry, check status).
 */
export function PillButton({
  title,
  onPress,
  tone = "solid",
  size = "md",
  disabled = false,
  loading = false,
  className,
  textClassName,
  style,
  textStyle,
  accessibilityLabel,
}: {
  title: string;
  onPress: () => void;
  tone?: "solid" | "quiet";
  size?: "md" | "sm";
  disabled?: boolean;
  loading?: boolean;
  className?: string;
  textClassName?: string;
  /** For sizes worked out from the screen; everything else is a class. */
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
  accessibilityLabel?: string;
}) {
  const solid = tone === "solid";
  const inactive = disabled || loading;
  const palette = usePalette();
  return (
    <HapticPressable
      onPress={onPress}
      disabled={inactive}
      hitSlop={size === "sm" ? 4 : undefined}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityState={{ disabled: inactive, busy: loading }}
      className={cn(
        "flex-row items-center justify-center gap-2 rounded-full",
        size === "md" ? "h-14 px-6" : "h-11 self-start px-5",
        solid ? "bg-primary" : "bg-foreground/5",
        disabled && !loading && "opacity-30",
        className
      )}
      style={style}
    >
      {loading ? (
        <ActivityIndicator
          size="small"
          color={solid ? palette.primaryForeground : palette.foreground}
        />
      ) : null}
      <Typography
        weight="600"
        className={cn(
          size === "md" ? "text-[15px]" : "text-[13px]",
          solid ? "text-primary-foreground" : "text-foreground",
          textClassName
        )}
        style={textStyle}
      >
        {title}
      </Typography>
    </HapticPressable>
  );
}
