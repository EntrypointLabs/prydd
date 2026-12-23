import React from "react";
import { View } from "react-native";
import Animated, { useReducedMotion } from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";

import { Enter } from "@/components/wrapped/motion";
import { PryddMark } from "@/components/wrapped/PryddMark";

const ROWS = [1, 2, 3, 4] as const;
/** Which marks are lights, as row and place, and how far into the cycle each twinkles. */
const LIGHTS: Record<string, number> = {
  "1-0": 0,
  "2-2": 1.1,
  "3-1": 2.3,
  "3-3": 0.6,
  "1-1": 1.7,
};
const LIGHT_PLACES = Object.keys(LIGHTS);

const STAR =
  "M12 1.6l2.9 6.6 7.2.7-5.4 4.8 1.6 7-6.3-3.7-6.3 3.7 1.6-7L1.9 8.9l7.2-.7z";

/**
 * A Christmas tree made of the Prydd symbol: ten of them stacked in rows under
 * a star. `lights` colours a few of them like bulbs, and `star` the star.
 * With `grow` the rows arrive from the top down and the lights twinkle.
 */
export function PryddTree({
  width,
  color,
  star: starColor = color,
  lights,
  grow = false,
}: {
  width: number;
  color: string;
  star?: string;
  lights?: readonly string[];
  grow?: boolean;
}) {
  const still = useReducedMotion();
  const mark = width / 4.6;
  const gap = mark * 0.16;
  const star = mark * 0.9;

  const row = (count: number, index: number) => (
    <View
      className="flex-row justify-center"
      // MEASURED-LAYOUT: every size here follows the tree's width.
      style={{ gap, marginTop: index === 0 ? gap * 0.6 : gap }}
    >
      {Array.from({ length: count }, (_, place) => {
        const at = `${index}-${place}`;
        const light = LIGHTS[at];
        // A bulb is lit most of the time and dips once, briefly.
        const twinkle =
          grow && !still && light !== undefined
            ? {
                animationName: {
                  "0%": { opacity: 1 },
                  "78%": { opacity: 1 },
                  "88%": { opacity: 0.35 },
                  "100%": { opacity: 1 },
                },
                animationDuration: "2.8s",
                animationDelay: `${light}s`,
                animationIterationCount: "infinite",
                animationTimingFunction: "ease-in-out",
              }
            : undefined;
        const bulb =
          lights && light !== undefined
            ? lights[LIGHT_PLACES.indexOf(at) % lights.length]
            : color;
        return (
          <Animated.View key={place} style={twinkle as never}>
            <PryddMark size={mark} color={bulb} />
          </Animated.View>
        );
      })}
    </View>
  );

  const top = (
    <Svg width={star} height={star} viewBox="0 0 24 24">
      <Path d={STAR} fill={starColor} />
    </Svg>
  );

  return (
    <View
      className="items-center"
      // MEASURED-LAYOUT (size set by the caller)
      style={{ width }}
      accessible
      accessibilityRole="image"
      accessibilityLabel="A Christmas tree made of the Prydd logo"
    >
      {grow ? (
        <Enter step={ROWS.length + 1} from="small">
          {top}
        </Enter>
      ) : (
        top
      )}
      {ROWS.map((count, index) =>
        grow ? (
          <Enter key={count} step={index} from="below">
            {row(count, index)}
          </Enter>
        ) : (
          <View key={count}>{row(count, index)}</View>
        )
      )}
      <View
        className="rounded-b-[3px]"
        // MEASURED-LAYOUT + DYNAMIC-COLOR (follows the tree's width; colour set by the caller)
        style={{
          width: mark * 0.5,
          height: mark * 0.55,
          marginTop: gap,
          backgroundColor: color,
          opacity: 0.55,
        }}
      />
    </View>
  );
}
