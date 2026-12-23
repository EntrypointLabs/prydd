import React from "react";
import { View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { Typography } from "@/components/ui/atoms/Typography";
import { useSurfaceFor } from "@/components/ui/glass";
import { isStuck, type HeldPayment } from "@/utils/heldPayments";
import { HeldControls, HeldGlyph, HeldRoute, heldTitle } from "./HeldParts";

/** A held payment in a Home banner's shape. */
export function HeldBannerFace({ payment }: { payment: HeldPayment }) {
  // The banner is a solid card, so it reads the same over a photo.
  const surface = useSurfaceFor(false);
  const stuck = isStuck(payment);
  return (
    <View className="flex-1 flex-row items-center pl-[18px] pr-4">
      <View className="flex-1 gap-1">
        <View className="flex-row items-center gap-1.5">
          <HeldGlyph payment={payment} surface={surface} />
          <Typography
            weight="600"
            numberOfLines={1}
            className="text-[14px] leading-[18px] text-foreground/55"
          >
            {heldTitle(payment)}
          </Typography>
        </View>
        <HeldRoute payment={payment} surface={surface} />
      </View>
      {stuck ? (
        <Ionicons
          name="chevron-forward"
          size={18}
          color={surface.colors.caption}
        />
      ) : (
        // Room for the controls, which lie over the card's own press.
        <View className="w-[146px]" />
      )}
    </View>
  );
}

export function HeldBannerControls({
  payment,
  ignorePress,
}: {
  payment: HeldPayment;
  ignorePress: () => boolean;
}) {
  return (
    <HeldControls
      payment={payment}
      surface={useSurfaceFor(false)}
      ignorePress={ignorePress}
    />
  );
}

/** The one banner with no wash: a plain card, set apart from the offers. */
export function HeldBannerSurface() {
  return (
    <View className="absolute inset-0 rounded-[24px] border border-foreground/[0.08] bg-[#FAFAFA] dark:bg-card" />
  );
}
