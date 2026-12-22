import React from "react";
import { Pressable } from "react-native";
import Animated, {
  interpolateColor,
  useAnimatedStyle,
  useDerivedValue,
  withTiming,
} from "react-native-reanimated";
import * as Haptics from "expo-haptics";

import { usePalette } from "@/hooks/usePalette";

const TRAVEL = 18;

interface ToggleProps {
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
  accessibilityLabel?: string;
}

export function Toggle({
  value,
  onValueChange,
  disabled = false,
  accessibilityLabel,
}: ToggleProps) {
  const palette = usePalette();
  const on = useDerivedValue(() => withTiming(value ? 1 : 0), [value]);
  const trackOff = palette.fg(0.1);
  const trackOn = palette.ink;
  // The knob has to stand off an ink track in either theme.
  const knobOn = palette.dark ? palette.background : "#FFFFFF";

  const track = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(on.value, [0, 1], [trackOff, trackOn]),
  }));
  const knob = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(on.value, [0, 1], ["#FFFFFF", knobOn]),
    transform: [{ translateX: on.value * TRAVEL }],
  }));

  const handlePress = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    onValueChange(!value);
  };

  return (
    <Pressable
      onPress={handlePress}
      disabled={disabled}
      hitSlop={10}
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value, disabled }}
    >
      <Animated.View
        style={track}
        className="h-[26px] w-[44px] justify-center rounded-full px-[2px]"
      >
        <Animated.View
          style={knob}
          className="size-[22px] rounded-full shadow-sm"
        />
      </Animated.View>
    </Pressable>
  );
}
