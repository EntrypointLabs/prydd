import React from "react";
import type { ImageSourcePropType } from "react-native";
import { Image } from "expo-image";

import type { JarArt as JarArtName } from "@/utils/jars";

const ART: Record<JarArtName, ImageSourcePropType> = {
  rent: require("@/assets/illustrations/jars/rent.webp"),
  travel: require("@/assets/illustrations/jars/travel.webp"),
  "rainy-day": require("@/assets/illustrations/jars/rainy-day.webp"),
  home: require("@/assets/illustrations/jars/home.webp"),
  car: require("@/assets/illustrations/jars/car.webp"),
  education: require("@/assets/illustrations/jars/education.webp"),
  wedding: require("@/assets/illustrations/jars/wedding.webp"),
  gift: require("@/assets/illustrations/jars/gift.webp"),
  health: require("@/assets/illustrations/jars/health.webp"),
  business: require("@/assets/illustrations/jars/business.webp"),
};

export function JarArt({ art, size }: { art: JarArtName; size: number }) {
  return (
    <Image
      source={ART[art]}
      style={{ width: size, height: size }}
      contentFit="contain"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    />
  );
}
