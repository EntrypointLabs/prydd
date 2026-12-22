import React, { useState } from "react";
import { View, type LayoutRectangle, type ViewStyle } from "react-native";
import type { ImageSource } from "expo-image";
import Animated, {
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  withTiming,
} from "react-native-reanimated";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { RaisedSurface } from "@/components/ui/atoms/RaisedSurface";
import { RingedMark } from "@/components/ui/atoms/RingedMark";
import { Typography } from "@/components/ui/atoms/Typography";
import { EASE_OUT } from "@/components/ui/motion/tokens";

const THUMB: ViewStyle = { position: "absolute", left: 0, top: 3.5 };

/** Choices side by side, each with its mark; the raised pill slides to the one chosen. */
export function SegmentedToggle<T extends string>({
  options,
  value,
  onChange,
}: {
  options: readonly { value: T; label: string; mark: ImageSource | number }[];
  value: T;
  onChange: (value: T) => void;
}) {
  const reduceMotion = useReducedMotion();
  const [slots, setSlots] = useState<Partial<Record<T, LayoutRectangle>>>({});
  const slot = slots[value];
  const x = slot?.x ?? 0;
  const width = slot?.width ?? 0;
  const measured = Object.keys(slots).length === options.length;

  const place = useDerivedValue(() => {
    const move = (to: number) =>
      reduceMotion || !measured
        ? to
        : withTiming(to, { duration: 280, easing: EASE_OUT });
    return { x: move(x), width: move(width) };
  }, [x, width, measured, reduceMotion]);
  const thumb = useAnimatedStyle(() => ({
    width: place.value.width,
    transform: [{ translateX: place.value.x }],
  }));

  return (
    <View
      accessibilityRole="tablist"
      className="h-[34px] flex-row gap-[3.5px] self-center rounded-full bg-[#F6F6F6] p-[3.5px] dark:bg-card"
    >
      <Animated.View style={[THUMB, thumb]}>
        <RaisedSurface
          lift="pill"
          radius={13.5}
          className="h-[27px] bg-[#FBFBFB] dark:bg-[#2E2F2A]"
        />
      </Animated.View>
      {options.map((option) => (
        <HapticPressable
          key={option.value}
          feedback="selection"
          accessibilityRole="tab"
          accessibilityLabel={option.label}
          accessibilityState={{ selected: option.value === value }}
          hitSlop={{ top: 10, bottom: 10 }}
          onPress={() => onChange(option.value)}
          onLayout={(event) => {
            const { layout } = event.nativeEvent;
            setSlots((all) => ({ ...all, [option.value]: layout }));
          }}
          className="h-[27px] flex-row items-center gap-[8px] pl-[6px] pr-[10px]"
        >
          <RingedMark source={option.mark} size={19} />
          <Typography
            weight="600"
            className="text-[14px] leading-[17px] tracking-[-0.4px] text-foreground"
          >
            {option.label}
          </Typography>
        </HapticPressable>
      ))}
    </View>
  );
}
