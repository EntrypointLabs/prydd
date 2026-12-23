import { View, type ViewProps } from "react-native";
import { usePalette } from "@/hooks/usePalette";

type ThemedViewProps = ViewProps & {
  className?: string;
  lightColor?: string;
  darkColor?: string;
};

export function ThemedView({
  className,
  lightColor,
  darkColor,
  style,
  ...otherProps
}: ThemedViewProps) {
  const palette = usePalette();
  const backgroundColor =
    (palette.dark ? darkColor : lightColor) || palette.background;

  return (
    <View
      className={className}
      // DYNAMIC-COLOR (honors lightColor/darkColor overrides)
      style={[{ backgroundColor }, style]}
      {...otherProps}
    />
  );
}
