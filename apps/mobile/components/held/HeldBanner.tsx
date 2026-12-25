import React from "react";
import { View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { Typography } from "@/components/ui/atoms/Typography";
import { Illustration } from "@/components/ui/feature/Illustration";
import { cn } from "@/utils/cn";
import { isStuck, type HeldPayment } from "@/utils/heldPayments";
import {
  type ControlTone,
  HeldControls,
  HeldRecipient,
  useHeldAmount,
} from "./HeldParts";

/** The washes are light in both modes, so everything on one stays ink. */
const ON_WASH: ControlTone = {
  cancel: "bg-[#0E0F0C]/[0.08]",
  cancelText: "text-[#0E0F0C]",
  pill: "bg-[#0E0F0C]",
  pillText: "text-white",
  pillColor: "#FFFFFF",
};

/** What the banner is about, read out in place of its layout. */
export function heldWords(payment: HeldPayment): string {
  if (isStuck(payment)) return "Did not go out:";
  return payment.state === "sent" ? "Sent to" : "To";
}

/** A held payment as a Home banner: the art leads, since the controls need the end. */
export function HeldBannerFace({ payment }: { payment: HeldPayment }) {
  const amount = useHeldAmount(payment);
  const stuck = isStuck(payment);
  return (
    <View className="flex-1 flex-row items-center pl-3 pr-4">
      <Illustration name="verify" size={56} />
      <View className="ml-2 flex-1">
        <Typography
          weight="500"
          numberOfLines={1}
          className="text-[18px] leading-[23px] tracking-[-0.2px] text-[#0E0F0C]"
        >
          {amount}
        </Typography>
        <HeldRecipient
          payment={payment}
          prefix={heldWords(payment)}
          className="mt-0.5 text-[13px] leading-[17px] text-[#0E0F0C]/65"
        />
      </View>
      {stuck ? (
        <Ionicons name="chevron-forward" size={18} color="#0E0F0CA6" />
      ) : (
        // Room for the controls, which lie over the card's own press.
        <View
          className={cn(payment.state === "waiting" ? "w-[142px]" : "w-[42px]")}
        />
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
      tone={ON_WASH}
      size="banner"
      ignorePress={ignorePress}
    />
  );
}
