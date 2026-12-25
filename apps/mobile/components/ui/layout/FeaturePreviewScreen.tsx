import React, { useEffect } from "react";
import Ionicons from "@expo/vector-icons/Ionicons";
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from "react-native-reanimated";

export interface FeatureBenefit {
  icon: keyof typeof Ionicons.glyphMap;
  /** Ionicons takes a colour value rather than a class. */
  iconColor: string;
  title: string;
  description: string;
}

/**
 * Critically damped: the Consumer tapped a tile, they did not throw anything.
 * Overshoot belongs to motion someone launched with a gesture.
 */
const REVEAL_SPRING = { dampingRatio: 1, duration: 420 } as const;

const REVEAL_RISE = 14;

/**
 * Fades a block up into place once, on mount.
 *
 * Staggering these is the whole point: the rows arriving in sequence is what
 * makes the screen read as assembling rather than as a slide of static text.
 * Under reduced motion it degrades to the cross-fade alone, which still carries
 * the sequence without the vestibular part.
 */
export function Reveal({
  delay,
  scaleFrom,
  children,
}: {
  delay: number;
  /** Scales up into place. Reserved for the hero mark. */
  scaleFrom?: number;
  children: React.ReactNode;
}) {
  const progress = useSharedValue(0);
  const reduceMotion = useReducedMotion();

  const rise = reduceMotion ? 0 : REVEAL_RISE;
  const from = reduceMotion ? 1 : (scaleFrom ?? 1);

  useEffect(() => {
    progress.set(
      withDelay(
        delay,
        reduceMotion
          ? withTiming(1, { duration: 180 })
          : withSpring(1, REVEAL_SPRING)
      )
    );
  }, [delay, progress, reduceMotion]);

  const style = useAnimatedStyle(() => ({
    opacity: progress.get(),
    transform: [
      { translateY: (1 - progress.get()) * rise },
      { scale: from + (1 - from) * progress.get() },
    ],
  }));

  return <Animated.View style={style}>{children}</Animated.View>;
}
