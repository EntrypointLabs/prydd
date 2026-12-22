import React from "react";
import { View } from "react-native";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";

import { IconSymbol } from "@/components/ui/atoms/IconSymbol";

const GLOW = {
  green: ["#5AC450", "#89DB93", "#B9EBC0"],
  purple: ["#5911F5", "#9867F6", "#BE9EF9"],
  orange: ["#EB5929", "#F09970", "#F7C3A9"],
} as const;

/** A small rounded tile lit from its centre, with a white symbol on it. */
export function GlowTile({
  tone,
  symbol,
  symbolSize,
}: {
  tone: keyof typeof GLOW;
  symbol: React.ComponentProps<typeof IconSymbol>["name"];
  symbolSize: number;
}) {
  const [centre, middle, edge] = GLOW[tone];
  return (
    <View
      className="h-[24px] w-[24px] items-center justify-center overflow-hidden rounded-[7px]"
      style={{ borderCurve: "continuous" }}
    >
      <View className="absolute inset-0">
        <Svg width={24} height={24}>
          <Defs>
            <RadialGradient id="glow" cx="50%" cy="50%" r="70%">
              <Stop offset="0" stopColor={centre} />
              <Stop offset="0.54" stopColor={middle} />
              <Stop offset="1" stopColor={edge} />
            </RadialGradient>
          </Defs>
          <Rect width={24} height={24} fill="url(#glow)" />
        </Svg>
      </View>
      <IconSymbol
        name={symbol}
        size={symbolSize}
        weight="semibold"
        color="#FFFFFF"
      />
    </View>
  );
}
