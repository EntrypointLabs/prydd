import React from "react";
import Animated, { FadeIn, FadeInDown, ZoomIn } from "react-native-reanimated";

import { EASE_OUT } from "@/components/ui/motion/tokens";

/** How long after a page turns its first words start to arrive. */
export const PAGE_LEAD_MS = 140;
export const STEP_MS = 110;

/**
 * One block of a page rising into place. `step` orders the blocks, so a page
 * reads top to bottom as it arrives. Classes go on the child: an animated
 * view and NativeWind cannot share one.
 */
export function Enter({
  step = 0,
  from = "below",
  children,
}: {
  step?: number;
  from?: "below" | "fade" | "small";
  children: React.ReactNode;
}) {
  const delay = PAGE_LEAD_MS + step * STEP_MS;
  const entering =
    from === "small"
      ? ZoomIn.delay(delay).springify().damping(16).stiffness(170).mass(0.9)
      : from === "fade"
        ? FadeIn.delay(delay).duration(420)
        : FadeInDown.delay(delay).duration(560).easing(EASE_OUT);
  return <Animated.View entering={entering}>{children}</Animated.View>;
}
