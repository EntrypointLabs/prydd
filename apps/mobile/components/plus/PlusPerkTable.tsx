import React from "react";
import { View } from "react-native";

import { Typography } from "@/components/ui/atoms/Typography";
import { PLUS_PERKS } from "@/constants/Plus";

/**
 * What Plus gets you, as rows that read in one pass: the thing on the left,
 * what a member gets on the right, and what everyone else gets struck through
 * beside it.
 */
export function PlusPerkTable() {
  return (
    <View className="border-t border-white/10">
      {PLUS_PERKS.map((perk) => (
        <View
          key={perk.label}
          accessible
          accessibilityLabel={`${perk.label}: ${perk.value}${perk.standard ? `, instead of ${perk.standard}` : ""}`}
          className="flex-row items-center justify-between border-b border-white/10 py-4"
        >
          <Typography
            weight="500"
            className="flex-1 pr-4 text-[15px] text-white/60"
          >
            {perk.label}
          </Typography>
          <View className="flex-row items-baseline gap-2">
            {perk.standard && (
              <Typography
                weight="500"
                className="text-[14px] tabular-nums text-white/45 line-through"
              >
                {perk.standard}
              </Typography>
            )}
            <Typography
              weight="600"
              className="text-[15px] tabular-nums text-white"
            >
              {perk.value}
            </Typography>
          </View>
        </View>
      ))}
    </View>
  );
}
