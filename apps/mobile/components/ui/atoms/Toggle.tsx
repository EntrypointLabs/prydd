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

const TRACK = { width: 44, height: 26, inset: 2 };
const KNOB = TRACK.height - TRACK.inset * 2;
const TRAVEL = TRACK.width - TRACK.height;

interface ToggleProps {
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
  accessibilityLabel?: string;
  /** For a layout scaled to the screen; 1 is the standard 44 by 26 switch. */
  scale?: number;
}

export function Toggle({
  value,
  onValueChange,
  disabled = false,
  accessibilityLabel,
  scale = 1,
}: ToggleProps) {
  const palette = usePalette();
  const on = useDerivedValue(() => withTiming(value ? 1 : 0), [value]);
  const trackOff = palette.fg(0.1);
  const trackOn = palette.ink;
  // The knob has to stand off an ink track in either theme.
  const knobOn = palette.dark ? palette.background : "#FFFFFF";

  const track = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(on.get(), [0, 1], [trackOff, trackOn]),
  }));
  const knob = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(on.get(), [0, 1], ["#FFFFFF", knobOn]),
    transform: [{ translateX: on.get() * TRAVEL * scale }],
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
        // REANIMATED-EXCEPTION + MEASURED-LAYOUT (scale set by the caller)
        style={[
          track,
          {
            width: TRACK.width * scale,
            height: TRACK.height * scale,
            paddingHorizontal: TRACK.inset * scale,
          },
        ]}
        className="justify-center rounded-full"
      >
        <Animated.View
          // REANIMATED-EXCEPTION + MEASURED-LAYOUT (scale set by the caller)
          style={[knob, { width: KNOB * scale, height: KNOB * scale }]}
          className="rounded-full shadow-sm"
        />
      </Animated.View>
    </Pressable>
  );
}
