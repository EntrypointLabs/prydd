import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Image } from "expo-image";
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
  Defs,
  FeGaussianBlur,
  Filter,
  G,
  Image as SvgImage,
} from "react-native-svg";

import { cn } from "@/utils/cn";
import { currencyFlagUrl } from "@/utils/currencies";

// Measured frame by frame from Plasma's account pill, scaled to a 402pt screen.
// The flags ride a circle whose centre sits to the right of the active flag,
// so the next one rises from the lower right and the last leaves to the upper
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
 * The flag blurred inside a box 15% larger on every side, so the blur can
 * spread past the flag's edge. An SVG filter rather than expo-image's
 * blurRadius, which fills in the flag file's transparent corners and turns the
 * flag into a square.
 */
function SoftFlag({ uri }: { uri?: string }) {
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
        </Defs>
        <G filter="url(#soft)">
          <SvgImage href={uri} x={15} y={15} width={100} height={100} />
        </G>
      </Svg>
    </View>
  );
}

function Slot({
  code,
  slot,
  position,
}: {
  code: string;
  slot: number;
  position: SharedValue<number>;
}) {
  const uri = currencyFlagUrl(code) ?? undefined;

  const placement = useAnimatedStyle(() => {
    const d = slot - position.value;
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

  // A flag sharpens as it reaches the centre. The soft copy underneath comes
  // in almost at once, so the pair never thins out mid-turn.
  const sharp = useAnimatedStyle(() => ({
    opacity: interpolate(
      Math.abs(slot - position.value),
      [0, 1],
      [1, 0],
      "clamp"
    ),
  }));
  const soft = useAnimatedStyle(() => ({
    opacity: interpolate(
      Math.abs(slot - position.value),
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
        <SoftFlag uri={uri} />
      </Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, sharp]}>
        <Image source={{ uri }} className="size-full rounded-full" />
      </Animated.View>
    </Animated.View>
  );
}

/**
 * Round currency flags that take turns at the centre, one every two seconds.
 * The wheel draws past its own box, so whatever holds it has to clip it. One
 * currency, or reduced motion, holds the first flag still.
 */
export function FlagWheel({
  codes,
  className,
}: {
  codes: readonly string[];
  /** Sets the size of the active flag. */
  className?: string;
}) {
  const reduceMotion = useReducedMotion();
  const focused = useIsFocused();
  const turning = codes.length > 1 && !reduceMotion;
  const [turn, setTurn] = useState(0);
  const turnRef = useRef(0);
  const position = useSharedValue(0);

  useEffect(() => {
    if (!turning || !focused) return;
    const timer = setInterval(() => {
      turnRef.current += 1;
      setTurn(turnRef.current);
      position.value = withTiming(turnRef.current, {
        duration: TURN_MS,
        easing: TURN_EASING,
      });
    }, TURN_EVERY_MS);
    return () => clearInterval(timer);
  }, [turning, focused, position]);

  if (!turning) {
    return (
      <Image
        source={{ uri: currencyFlagUrl(codes[0]) ?? undefined }}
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
          code={codes[((slot % codes.length) + codes.length) % codes.length]}
          position={position}
        />
      ))}
    </View>
  );
}
