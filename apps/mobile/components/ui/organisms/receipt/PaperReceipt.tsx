import React from "react";
import { Image, View } from "react-native";
import Svg, {
  Defs,
  Ellipse,
  RadialGradient,
  Rect,
  Stop,
} from "react-native-svg";

import { Typography } from "@/components/ui/atoms/Typography";
import { cn } from "@/utils/cn";
import type { ReceiptContent } from "@/utils/receipt";
import { DashedRule, ReceiptStatus } from "./parts";

const LOCKUP_INK = require("@/assets/images/logo/prydd-lockup-black.png");

const DISPLAY = { fontFamily: "Montserrat_900Black" } as const;

// The receipt is a picture that leaves the app, so it is always the same ink
// on the same paper: nothing here follows the app's light or dark mode.
const LIGHT = "#F1F1EE";
const NIGHT = "#17191D";

/** A dark stage lit by two spotlights, one from each top corner. */
function Backdrop() {
  return (
    <View className="absolute inset-0">
      <Svg
        width="100%"
        height="100%"
        viewBox="0 0 360 640"
        preserveAspectRatio="xMidYMin slice"
      >
        <Defs>
          <RadialGradient id="spot" cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor={LIGHT} stopOpacity={0.5} />
            <Stop offset="0.45" stopColor={LIGHT} stopOpacity={0.16} />
            <Stop offset="1" stopColor={LIGHT} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect width="360" height="640" fill={NIGHT} />
        <Ellipse
          cx="0"
          cy="-20"
          rx="130"
          ry="560"
          fill="url(#spot)"
          transform="rotate(-27 0 -20)"
        />
        <Ellipse
          cx="360"
          cy="-20"
          rx="130"
          ry="560"
          fill="url(#spot)"
          transform="rotate(27 360 -20)"
        />
      </Svg>
    </View>
  );
}

/**
 * The shared receipt: a ticket on a dark sheet, sized for a phone screen so it
 * fills a story or a chat instead of sitting in it as a small card.
 */
export function PaperReceipt({ content }: { content: ReceiptContent }) {
  return (
    <View className="w-[360px] bg-white">
      <View className="min-h-[566px] justify-between overflow-hidden rounded-b-[40px] bg-[#17191D] px-[28px] pb-[36px] pt-[52px]">
        <Backdrop />

        <View>
          <Typography className="text-[12px] leading-[16px] text-[#F1F1EE]/70">
            Prydd receipt
          </Typography>
          <Typography
            weight="500"
            numberOfLines={3}
            adjustsFontSizeToFit
            className="mt-[8px] text-[32px] uppercase leading-[34px] tracking-[-1px] text-[#F1F1EE]"
            style={DISPLAY}
          >
            {content.headline}
          </Typography>
        </View>

        <View className="mt-[28px] overflow-hidden rounded-[20px]">
          <View className="bg-white px-[20px] pb-[6px] pt-[20px]">
            <View className="mb-[10px] flex-row items-center justify-between">
              <Image
                source={LOCKUP_INK}
                className="h-[15px] w-[88px]"
                resizeMode="contain"
              />
              <View className="rounded-full bg-neutral-100 px-[10px] py-[4px]">
                <Typography className="text-[11px] leading-[14px] text-black/60">
                  {content.type}
                </Typography>
              </View>
            </View>

            <Line label="Amount" last={content.details.length === 0}>
              <Typography
                weight="500"
                numberOfLines={1}
                adjustsFontSizeToFit
                className="text-right text-[22px] leading-[28px] tracking-[-0.4px] text-black"
              >
                {content.amount}
              </Typography>
            </Line>
            {content.details.map((detail, index) => (
              <Line
                key={detail.label}
                label={detail.label}
                last={index === content.details.length - 1}
              >
                <Typography
                  numberOfLines={1}
                  className="text-right text-[13px] leading-[20px] text-black"
                >
                  {detail.value}
                </Typography>
              </Line>
            ))}
          </View>

          {/* The stub tears off along the dashes; the notches are the sheet
            showing through where a ticket is punched. */}
          <View className="bg-neutral-100 px-[20px] pb-[16px] pt-[16px]">
            <View className="absolute inset-x-[16px] top-0">
              <DashedRule />
            </View>
            <View className="absolute -left-[9px] -top-[9px] h-[18px] w-[18px] rounded-full bg-[#17191D]" />
            <View className="absolute -right-[9px] -top-[9px] h-[18px] w-[18px] rounded-full bg-[#17191D]" />
            <View className="flex-row justify-between">
              <View>
                <Typography className="text-[11px] leading-[14px] text-black/60">
                  Status
                </Typography>
                <View className="mt-[3px]">
                  <ReceiptStatus status={content.status} />
                </View>
              </View>
              {content.reference ? (
                <View className="items-end">
                  <Typography className="text-[11px] leading-[14px] text-black/60">
                    Reference
                  </Typography>
                  <Typography
                    weight="500"
                    className="mt-[3px] text-[13px] leading-[20px] text-black"
                  >
                    {content.reference}
                  </Typography>
                </View>
              ) : null}
            </View>
          </View>
        </View>
      </View>

      <View className="flex-row items-center justify-between px-[28px] pb-[28px] pt-[26px]">
        <Image
          source={LOCKUP_INK}
          className="h-[13px] w-[76px]"
          resizeMode="contain"
        />
        <Typography className="text-[12px] leading-[16px] text-black/60">
          prydd.co · {content.year}
        </Typography>
      </View>
    </View>
  );
}

function Line({
  label,
  last,
  children,
}: {
  label: string;
  last: boolean;
  children: React.ReactNode;
}) {
  return (
    <View
      className={cn(
        "flex-row items-center justify-between py-[9px]",
        !last && "border-b border-black/10"
      )}
    >
      <Typography className="text-[13px] leading-[20px] text-black/60">
        {label}
      </Typography>
      <View className="ml-[20px] shrink">{children}</View>
    </View>
  );
}
