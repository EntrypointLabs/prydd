import React from "react";
import { StyleSheet, View } from "react-native";

import { usePalette } from "@/hooks/usePalette";
import { cn } from "@/utils/cn";

const PIXEL = StyleSheet.hairlineWidth;
const LIGHT = {
  edge: 0.2,
  sides: `inset ${PIXEL}px 0 0 rgba(0,0,0,0.4), inset -${PIXEL}px 0 0 rgba(0,0,0,0.4)`,
  rim: "inset 0 2px 2px #FFFFFF, inset 0 -2px 2px #FFFFFF",
  card: {
    shade: "inset 0 4px 16px rgba(0,0,0,0.055)",
    drop: "0 9px 40px rgba(0,0,0,0.12)",
  },
  pill: {
    shade: "inset 0 2px 6px rgba(0,0,0,0.045)",
    drop: "0 4px 12px rgba(0,0,0,0.06)",
  },
};
const DARK = {
  edge: 0.14,
  sides: undefined,
  rim: "inset 0 1px 1px rgba(255,255,255,0.06)",
  card: {
    shade: "inset 0 4px 16px rgba(255,255,255,0.02)",
    drop: "0 9px 40px rgba(0,0,0,0.4)",
  },
  pill: {
    shade: "inset 0 2px 6px rgba(255,255,255,0.03)",
    drop: "0 4px 12px rgba(0,0,0,0.3)",
  },
};

/**
 * A surface lifted off the page: hairline edge, lit rim, wide soft shadow.
 *
 * The shadow is its own layer because React Native draws plain arcs on any
 * view that has one, and the edge needs the continuous corner curve.
 */
export function RaisedSurface({
  lift = "card",
  radius,
  className,
  children,
}: {
  lift?: "card" | "pill";
  radius: number;
  className?: string;
  children?: React.ReactNode;
}) {
  const palette = usePalette();
  const look = palette.dark ? DARK : LIGHT;
  const { shade, drop } = look[lift];
  return (
    <View>
      <View
        className="absolute inset-0"
        // PLATFORM-SHADOW + MEASURED-LAYOUT (radius set by the caller)
        style={{ borderRadius: radius * 1.1, boxShadow: drop }}
      />
      <View
        className={cn("overflow-hidden bg-card", className)}
        // DYNAMIC-COLOR + MEASURED-LAYOUT (edge from the palette; radius set by the caller)
        style={{
          borderRadius: radius,
          borderCurve: "continuous",
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: palette.fg(look.edge),
        }}
      >
        <View
          pointerEvents="none"
          className="absolute inset-0"
          // PLATFORM-SHADOW + MEASURED-LAYOUT (radius set by the caller)
          style={{
            borderRadius: radius * 0.955,
            boxShadow: `${look.rim}, ${shade}`,
          }}
        />
        {children}
        <View
          pointerEvents="none"
          className="absolute inset-0"
          // PLATFORM-SHADOW + MEASURED-LAYOUT (radius set by the caller)
          style={{ borderRadius: radius * 0.955, boxShadow: look.sides }}
        />
      </View>
    </View>
  );
}
