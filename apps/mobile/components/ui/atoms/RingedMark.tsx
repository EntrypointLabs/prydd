import React from "react";
import { View } from "react-native";
import { Image, type ImageSource } from "expo-image";

/** A round flag or logo with a faint ring, so a white band does not melt into a white card. */
export function RingedMark({
  source,
  size,
}: {
  source: ImageSource | number;
  size: number;
}) {
  return (
    <View
      className="overflow-hidden rounded-full border border-foreground/[0.07]"
      // MEASURED-LAYOUT (size set by the caller)
      style={{ width: size, height: size }}
    >
      <Image
        source={source}
        // MEASURED-LAYOUT (size set by the caller)
        style={{ width: size - 2, height: size - 2, borderRadius: size / 2 }}
        contentFit="cover"
        transition={150}
      />
    </View>
  );
}
