import React, { useState } from "react";
import { View, type ViewStyle } from "react-native";
import Animated, {
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  withTiming,
} from "react-native-reanimated";

import { EASE_OUT } from "./tokens";

const CLIP: ViewStyle = { overflow: "hidden" };

/**
 * Opens and closes a block in place: the space grows as the content fades in,
 * so what sits below slides rather than jumps. The children stay mounted while
 * it is closed, and must keep something to show while it closes.
 */
export function Reveal({
  open,
  children,
}: {
  open: boolean;
  children: React.ReactNode;
}) {
  const reduceMotion = useReducedMotion();
  const [height, setHeight] = useState(0);
  const progress = useDerivedValue(
    () =>
      reduceMotion
        ? Number(open)
        : withTiming(Number(open), { duration: 320, easing: EASE_OUT }),
    [open, reduceMotion]
  );
  const animated = useAnimatedStyle(
    () => ({ height: height * progress.value, opacity: progress.value }),
    [height]
  );

  return (
    <Animated.View
      style={[CLIP, animated]}
      pointerEvents={open ? "auto" : "none"}
      accessibilityElementsHidden={!open}
      importantForAccessibility={open ? "auto" : "no-hide-descendants"}
    >
      <View
        className="absolute inset-x-0 top-0"
        onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
      >
        {children}
      </View>
    </Animated.View>
  );
}
