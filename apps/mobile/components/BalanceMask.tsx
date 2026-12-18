import React from "react";
import { View } from "react-native";

import { Typography, TypographyProps } from "./ui/atoms/Typography";
import { RollingText } from "./ui/motion/RollingText";

export const BALANCE_MASK = "*****";

// Inter draws its asterisk small and up at the cap line. Measured against the
// figure it stands in for, these put each one in the digits' band, spaced
// wider than the digits. All are fractions of the font size.
const SCALE = 1.4;
const DROP = 0.22;
// Scaling from each glyph's centre pushes the first one past the left edge
// the figure starts at; this brings it back.
const INDENT = 0.05;
const SPACING = 0.146;

type BalanceMaskProps = Omit<TypographyProps, "children"> & {
  fontSize: number;
  /** Roll the asterisks in, the way a rolling figure's digits arrive. */
  rolling?: boolean;
};

/** Stands in for a hidden amount, in the space the amount would fill. */
export function BalanceMask({
  fontSize,
  rolling = false,
  style,
  ...typography
}: BalanceMaskProps) {
  const glyph = [
    style,
    {
      fontSize,
      letterSpacing: fontSize * SPACING,
      transform: [
        { translateX: fontSize * INDENT },
        { translateY: fontSize * DROP },
        { scale: SCALE },
      ],
    },
  ];
  if (rolling) {
    return <RollingText {...typography} text={BALANCE_MASK} style={glyph} />;
  }
  return (
    <View className="flex-row">
      {Array.from(BALANCE_MASK, (char, i) => (
        <Typography key={i} {...typography} style={glyph}>
          {char}
        </Typography>
      ))}
    </View>
  );
}
