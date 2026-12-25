import React from "react";
import { View } from "react-native";

/** How far a Jar is towards its target, as a thin bar. */
export function JarProgress({
  value,
  target,
}: {
  value: number;
  target: number;
}) {
  const share = target > 0 ? Math.min(value / target, 1) : 0;
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: 100, now: Math.round(share * 100) }}
      className="h-1.5 overflow-hidden rounded-full bg-foreground/[0.08]"
    >
      {/* MEASURED-LAYOUT: the fill's width is the share of the target. */}
      <View
        className="h-full rounded-full bg-ink"
        style={{ width: `${share * 100}%` }}
      />
    </View>
  );
}
