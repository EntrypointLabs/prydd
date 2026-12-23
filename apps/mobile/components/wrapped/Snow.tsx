import React, { useMemo } from "react";
import { View, useWindowDimensions } from "react-native";
import Animated, { useReducedMotion } from "react-native-reanimated";

const FLAKES = 34;

/** A fixed scatter, so the sky is the same every time and never clumps by chance. */
function scatter(count: number) {
  let seed = 20261225;
  const next = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  return Array.from({ length: count }, () => ({
    x: next(),
    y: next(),
    size: 2 + next() * 3.5,
    opacity: 0.18 + next() * 0.5,
    seconds: 9 + next() * 10,
    sway: (next() - 0.5) * 36,
  }));
}

const SKY = scatter(FLAKES);

/**
 * Snow falling behind a page, in whichever of ink or paper the page is not.
 * Each flake starts where the scatter put it, falls off the bottom and comes
 * back in at the top, so the sky is full from the first frame.
 */
export function Snow({ color }: { color: string }) {
  const { width, height } = useWindowDimensions();
  const still = useReducedMotion();

  const flakes = useMemo(
    () =>
      SKY.map((flake) => {
        const top = flake.y * height;
        const fall = height - top + 8;
        const landed = Math.min(99.9, Math.max(0.1, (fall / height) * 100));
        return {
          position: "absolute" as const,
          left: flake.x * width,
          top,
          width: flake.size,
          height: flake.size,
          borderRadius: flake.size / 2,
          backgroundColor: color,
          opacity: flake.opacity,
          ...(still
            ? null
            : {
                animationName: {
                  "0%": { transform: [{ translateY: 0 }, { translateX: 0 }] },
                  [`${landed}%`]: {
                    transform: [
                      { translateY: fall },
                      { translateX: flake.sway },
                    ],
                  },
                  [`${landed + 0.05}%`]: {
                    transform: [
                      { translateY: -top - 8 },
                      { translateX: flake.sway },
                    ],
                  },
                  "100%": {
                    transform: [{ translateY: 0 }, { translateX: 0 }],
                  },
                },
                animationDuration: `${flake.seconds}s`,
                animationTimingFunction: "linear",
                animationIterationCount: "infinite",
              }),
        };
      }),
    [color, height, still, width]
  );

  return (
    <View pointerEvents="none" className="absolute inset-0 overflow-hidden">
      {flakes.map((style, index) => (
        <Animated.View key={index} style={style as never} />
      ))}
    </View>
  );
}
