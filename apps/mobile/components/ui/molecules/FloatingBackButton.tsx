import { View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { GlassButton } from "@/components/ui/atoms/Glass";
import { usePalette } from "@/hooks/usePalette";

/**
 * A back button that floats over a scrolling page. A faint fade in the page
 * colour sits behind it, so rows passing under it stay readable without
 * colliding with the button. A blur was tried and dropped: it always ends on
 * a hard line across whatever text is under it. Place it last inside the
 * page's padded container and give the scroll content room at the bottom.
 */
export function FloatingBackButton({ onPress }: { onPress: () => void }) {
  const palette = usePalette();
  return (
    <View
      pointerEvents="box-none"
      className="absolute -bottom-5 -left-5 -right-5 pt-8"
    >
      <View pointerEvents="none" className="absolute inset-0">
        <Svg width="100%" height="100%">
          <Defs>
            <LinearGradient id="back-fade" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={palette.background} stopOpacity={0} />
              <Stop
                offset="0.55"
                stopColor={palette.background}
                stopOpacity={0.55}
              />
              <Stop
                offset="1"
                stopColor={palette.background}
                stopOpacity={0.55}
              />
            </LinearGradient>
          </Defs>
          <Rect width="100%" height="100%" fill="url(#back-fade)" />
        </Svg>
      </View>
      <View pointerEvents="box-none" className="px-5 pb-5 pt-2.5">
        <GlassButton
          radius={999}
          onPress={onPress}
          className="h-14 w-14 items-center justify-center rounded-full"
          fallbackClassName="bg-card shadow-md shadow-black/10"
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <Ionicons name="chevron-back" size={22} color={palette.foreground} />
        </GlassButton>
      </View>
    </View>
  );
}
