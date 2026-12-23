import React from "react";
import { View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import Svg, { Line } from "react-native-svg";

import { Typography } from "@/components/ui/atoms/Typography";
import { cn } from "@/utils/cn";
import type { ReceiptContent, ReceiptTone } from "@/utils/receipt";

const TONE_ICON: Record<
  ReceiptTone,
  React.ComponentProps<typeof Ionicons>["name"]
> = {
  done: "checkmark-circle",
  waiting: "time",
  failed: "close-circle",
};

export function DashedRule() {
  return (
    <Svg height={1} width="100%">
      <Line
        x1="0"
        y1="0.5"
        x2="100%"
        y2="0.5"
        stroke="#000000"
        strokeOpacity={0.22}
        strokeWidth={1}
        strokeDasharray="4 4"
      />
    </Svg>
  );
}

export function ReceiptStatus({
  status,
}: {
  status: ReceiptContent["status"];
}) {
  const failed = status.tone === "failed";
  return (
    <View className="flex-row items-center">
      <Ionicons
        name={TONE_ICON[status.tone]}
        size={14}
        color={failed ? "#DC2626" : "#000000"}
      />
      <Typography
        weight="500"
        className={cn(
          "ml-[4px] text-[13px] leading-[20px]",
          failed ? "text-red-600" : "text-black"
        )}
      >
        {status.label}
      </Typography>
    </View>
  );
}
