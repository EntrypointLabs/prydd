import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Image, type ImageSource } from "expo-image";
import { useIsFocused } from "expo-router";
import Animated, {
  Easing,
  type SharedValue,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import Svg, {
  Circle,
  ClipPath,
  Defs,
  FeGaussianBlur,
  Filter,
  G,
  Image as SvgImage,
} from "react-native-svg";

import type { AccountMark } from "@/constants/accountMarks";
import { cn } from "@/utils/cn";

// Measured frame by frame from Plasma's account pill, scaled to a 402pt screen.
// The marks ride a circle whose centre sits to the right of the active one, so
// the next one rises from the lower right and the last leaves to the upper
// right; the pill's outline cuts both off.
const TURN_EVERY_MS = 2000;
const TURN_MS = 420;
const TURN_EASING = Easing.bezier(0.42, 0, 0.58, 1);
const WHEEL_RADIUS = 36.75;
const SLOT_ANGLE = (36.7 * Math.PI) / 180;
const NEIGHBOUR_OPACITY = 0.67;
// In points: react-native-svg applies stdDeviation on screen, not in the
// viewBox's units.
const NEIGHBOUR_BLUR = 0.5;

/**
 * The mark blurred inside a box 15% larger on every side, so the blur can
 * spread past its edge. An SVG filter rather than expo-image's blurRadius,
 * which fills in a flag file's transparent corners and turns it into a square.
 */
function SoftMark({ source }: { source: ImageSource | number }) {
  return (
    <View className="absolute -left-[15%] -top-[15%] h-[130%] w-[130%]">
      <Svg width="100%" height="100%" viewBox="0 0 130 130">
        <Defs>
          <Filter
            id="soft"
            filterUnits="userSpaceOnUse"
            x="0"
            y="0"
            width="130"
            height="130"
          >
            <FeGaussianBlur stdDeviation={NEIGHBOUR_BLUR} />
          </Filter>
          <ClipPath id="round">
            <Circle cx={65} cy={65} r={50} />
          </ClipPath>
        </Defs>
        <G filter="url(#soft)">
          <SvgImage
            href={typeof source === "number" ? source : source.uri}
            x={15}
            y={15}
            width={100}
            height={100}
            clipPath="url(#round)"
          />
        </G>
      </Svg>
    </View>
  );
}

function Slot({
  source,
  slot,
  position,
}: {
  source: ImageSource | number;
  slot: number;
  position: SharedValue<number>;
}) {
  const placement = useAnimatedStyle(() => {
    const d = slot - position.get();
    const angle = d * SLOT_ANGLE;
    return {
      opacity: interpolate(
        Math.abs(d),
        [0, 1],
        [1, NEIGHBOUR_OPACITY],
        "clamp"
      ),
      transform: [
        { translateX: WHEEL_RADIUS * (1 - Math.cos(angle)) },
        { translateY: WHEEL_RADIUS * Math.sin(angle) },
      ],
    };
  });

  // A mark sharpens as it reaches the centre. The soft copy underneath comes
  // in almost at once, so the pair never thins out mid-turn.
  const sharp = useAnimatedStyle(() => ({
    opacity: interpolate(
      Math.abs(slot - position.get()),
      [0, 1],
      [1, 0],
      "clamp"
    ),
  }));
  const soft = useAnimatedStyle(() => ({
    opacity: interpolate(
      Math.abs(slot - position.get()),
      [0, 0.15],
      [0, 1],
      "clamp"
    ),
  }));

  return (
    <Animated.View
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, placement]}
    >
      <Animated.View style={[StyleSheet.absoluteFill, soft]}>
        <SoftMark source={source} />
      </Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, sharp]}>
        <Image source={source} className="size-full rounded-full" />
      </Animated.View>
    </Animated.View>
  );
}

/**
 * Round flags and logos that take turns at the centre, one every two seconds.
 * The wheel draws past its own box, so whatever holds it has to clip it. A
 * single mark, or reduced motion, holds the first one still.
 */
export function MarkWheel({
  marks,
  className,
}: {
  marks: readonly AccountMark[];
  /** Sets the size of the active mark. */
  className?: string;
}) {
  const reduceMotion = useReducedMotion();
  const focused = useIsFocused();
  const turning = marks.length > 1 && !reduceMotion;
  const [turn, setTurn] = useState(0);
  const turnRef = useRef(0);
  const position = useSharedValue(0);

  useEffect(() => {
    if (!turning || !focused) return;
    const timer = setInterval(() => {
      turnRef.current += 1;
      setTurn(turnRef.current);
      position.set(
        withTiming(turnRef.current, {
          duration: TURN_MS,
          easing: TURN_EASING,
        })
      );
    }, TURN_EVERY_MS);
    return () => clearInterval(timer);
  }, [turning, focused, position]);

  if (!turning) {
    return (
      <Image
        source={marks[0].source}
        className={cn("rounded-full bg-foreground/10", className)}
      />
    );
  }

  // The two leaving and the two arriving: one turn moves the upper
  // neighbour out, the centre up, the lower neighbour in and one more into
  // the lower slot.
  const slots = [turn - 2, turn - 1, turn, turn + 1];
  return (
    <View className={className}>
      {slots.map((slot) => (
        <Slot
          key={slot}
          slot={slot}
          source={
            marks[((slot % marks.length) + marks.length) % marks.length].source
          }
          position={position}
        />
      ))}
    </View>
  );
}
