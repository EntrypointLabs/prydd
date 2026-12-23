import React, { useState } from "react";
import { StyleSheet, View, type LayoutRectangle } from "react-native";
import type { ImageSource } from "expo-image";
import { GlassView } from "expo-glass-effect";
import * as Haptics from "expo-haptics";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  interpolate,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { runOnJS } from "react-native-worklets";

import { LIQUID_GLASS } from "@/components/ui/atoms/Glass";
import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { RaisedSurface } from "@/components/ui/atoms/RaisedSurface";
import { RingedMark } from "@/components/ui/atoms/RingedMark";
import { Typography } from "@/components/ui/atoms/Typography";
import { usePalette } from "@/hooks/usePalette";
import { useSheetScale } from "@/hooks/useSheetScale";

const GLIDE = { damping: 32, stiffness: 320, mass: 0.8 };
const LIFT = { damping: 28, stiffness: 540, mass: 1 };
/** Dips below its resting size and back, which is what makes letting go feel soft. */
const DROP = { damping: 14, stiffness: 300, mass: 1 };
/** Chases the thumb a beat behind it, so the gap between them is its speed. */
const TRAIL = { damping: 24, stiffness: 160, mass: 0.6 };

/**
 * Choices side by side, each with its mark. Tap one and the thumb flows there,
 * or drag it across. Where the system has liquid glass, the thumb turns to glass
 * while it is held or moving. The marks and words stay above it, so neither ever
 * blurs or bends.
 */
export function SegmentedToggle<T extends string>({
  options,
  value,
  onChange,
}: {
  options: readonly { value: T; label: string; mark: ImageSource | number }[];
  value: T;
  onChange: (value: T) => void;
}) {
  const { pt, text } = useSheetScale();
  const palette = usePalette();
  const still = useReducedMotion();
  const [slots, setSlots] = useState<Partial<Record<T, LayoutRectangle>>>({});

  const last = options.length - 1;
  const index = options.findIndex((option) => option.value === value);
  const stops = options.map((_, i) => i);
  const lefts = options.map((option) => slots[option.value]?.x ?? 0);
  const widths = options.map((option) => slots[option.value]?.width ?? 0);
  const centres = lefts.map((left, i) => left + widths[i] / 2);
  const measured = Object.keys(slots).length === options.length;

  const position = useSharedValue(index);
  const grabbedAt = useSharedValue(0);
  const nearest = useSharedValue(index);
  const held = useSharedValue(0);
  const pull = useSharedValue(0);
  const [glass, setGlass] = useState(false);

  const glideTo = (stop: number) => {
    "worklet";
    position.set(still ? stop : withSpring(stop, GLIDE));
  };
  useAnimatedReaction(
    () => index,
    (stop, previous) => {
      if (previous === null || stop === previous) return;
      nearest.set(stop);
      glideTo(stop);
    },
    [index, still]
  );

  const trail = useDerivedValue(() =>
    still ? position.get() : withSpring(position.get(), TRAIL)
  );

  const speed = useDerivedValue(() =>
    Math.min(Math.abs(position.get() - trail.get()), 1)
  );
  const lifted = useDerivedValue(
    () =>
      held.get() + Math.max(0, 1 - held.get()) * Math.min(1, speed.get() * 4)
  );
  useAnimatedReaction(
    () => lifted.get() > 0.08,
    (now, before) => {
      if (LIQUID_GLASS && before !== null && now !== before) {
        runOnJS(setGlass)(now);
      }
    }
  );

  const tick = () => void Haptics.selectionAsync();
  const choose = (stop: number) => {
    if (stop !== index) onChange(options[stop].value);
  };

  const drag = Gesture.Pan()
    .enabled(measured)
    // Up and down belong to the sheet, which closes on a swipe.
    .activeOffsetX([-5, 5])
    .failOffsetY([-12, 12])
    .onBegin(() => {
      held.set(still ? 0 : withSpring(1, LIFT));
    })
    .onStart(() => {
      grabbedAt.set(interpolate(position.get(), stops, centres));
    })
    .onUpdate((event) => {
      const to = interpolate(
        grabbedAt.get() + event.translationX,
        centres,
        stops
      );
      const within = Math.min(last, Math.max(0, to));
      position.set(within);
      pull.set(still ? 0 : Math.tanh((to - within) * 2));
      const stop = Math.round(within);
      if (stop !== nearest.get()) {
        nearest.set(stop);
        runOnJS(tick)();
      }
    })
    .onEnd((event) => {
      const flung = position.get() + (event.velocityX / centres[last]) * 0.12;
      const stop = Math.min(last, Math.max(0, Math.round(flung)));
      nearest.set(stop);
      glideTo(stop);
      runOnJS(choose)(stop);
    })
    .onFinalize(() => {
      held.set(still ? 0 : withSpring(0, DROP));
      pull.set(still ? 0 : withSpring(0, DROP));
    });

  const height = pt(27);
  const inset = pt(3.5);
  const swell = { x: pt(8), y: pt(3) };
  const stretch = { x: pt(3.4), y: pt(1.3) };
  const thumb = useAnimatedStyle(() => {
    const tension = Math.min(1, Math.max(speed.get(), Math.abs(pull.get())));
    const width =
      interpolate(position.get(), stops, widths, "clamp") +
      lifted.get() * swell.x * 2 +
      tension * stretch.x;
    const tall = lifted.get() * swell.y * 2 - tension * stretch.y;
    // Pulled past an end, the far edge stays put and the near one gives.
    const centre =
      interpolate(position.get(), stops, centres) +
      (pull.get() * stretch.x) / 2;
    return {
      width,
      height: height + tall,
      top: inset - tall / 2,
      transform: [{ translateX: centre - width / 2 }],
    };
  });
  const slot = {
    height,
    gap: pt(8),
    paddingLeft: pt(6),
    paddingRight: pt(10),
  };

  return (
    <GestureDetector gesture={drag}>
      <View
        accessibilityRole="tablist"
        className="z-10 flex-row self-center rounded-full bg-[#F6F6F6] dark:bg-card"
        // MEASURED-LAYOUT (scaled to the screen width by useSheetScale)
        style={{ height: pt(34), padding: inset, gap: inset }}
      >
        {measured ? (
          <Animated.View
            pointerEvents="none"
            className="absolute left-0"
            style={thumb}
          >
            <RaisedSurface
              lift="pill"
              radius={height}
              className="h-full bg-[#FBFBFB] dark:bg-[#2E2F2A]"
            >
              {LIQUID_GLASS ? (
                <GlassView
                  glassEffectStyle={{
                    style: glass ? "regular" : "none",
                    animate: true,
                    animationDuration: 0.18,
                  }}
                  tintColor={palette.dark ? "#3C3D37" : "#FFFFFF"}
                  colorScheme={palette.dark ? "dark" : "light"}
                  style={StyleSheet.absoluteFill}
                />
              ) : null}
            </RaisedSurface>
          </Animated.View>
        ) : null}
        {options.map((option, i) => (
          <HapticPressable
            key={option.value}
            feedback="selection"
            scaleOnPress={false}
            accessibilityRole="tab"
            accessibilityLabel={option.label}
            accessibilityState={{ selected: i === index }}
            hitSlop={{ top: 10, bottom: 10 }}
            onPress={() => choose(i)}
            onLayout={(event) => {
              const { layout } = event.nativeEvent;
              setSlots((all) => ({ ...all, [option.value]: layout }));
            }}
            className="flex-row items-center"
            style={slot}
          >
            <RingedMark source={option.mark} size={pt(19)} />
            <Typography weight="600" style={text("body")}>
              {option.label}
            </Typography>
          </HapticPressable>
        ))}
      </View>
    </GestureDetector>
  );
}
