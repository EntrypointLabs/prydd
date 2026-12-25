import React from "react";
import { Image, View } from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { Illustration } from "@/components/ui/feature/Illustration";
import { PlusCard } from "@/components/plus/PlusCard";
import { chargedFor, FREE, type FeeLine } from "@/constants/Fees";
import { usePalette } from "@/hooks/usePalette";
import { usePlus } from "@/hooks/usePlus";
import { analytics } from "@/utils/analytics";

const DISPLAY = { fontFamily: "Montserrat_900Black" } as const;

/** Every fee Prydd charges, on one page, before anyone meets it in a flow. */
export default function FeesScreen() {
  const member = usePlus().data?.member === true;
  return (
    <FeatureScreen>
      <Hero />
      <View className="mt-6 gap-6">
        {chargedFor(member).map((line) => (
          <FeeRow key={line.label} line={line} member={member} />
        ))}
      </View>
      {member ? null : <PlusOffer />}
      <Typography
        weight="600"
        accessibilityRole="header"
        className="mb-5 mt-8 text-[16px] text-ink"
      >
        No Prydd fee
      </Typography>
      <View className="gap-6">
        {FREE.map((line) => (
          <FeeRow key={line.label} line={line} member={member} />
        ))}
      </View>
    </FeatureScreen>
  );
}

function Hero() {
  return (
    <View className="overflow-hidden rounded-[28px] bg-muted px-6 pb-5 pt-7">
      <Typography
        accessibilityRole="header"
        className="max-w-[200px] text-[34px] uppercase leading-[34px] tracking-[-1px] text-ink"
        style={DISPLAY}
      >
        What Prydd charges
      </Typography>
      <Typography
        weight="500"
        className="mt-2 max-w-[180px] text-[14px] leading-[20px] text-foreground/60"
      >
        Three fees. Nothing else goes to us.
      </Typography>
      <View className="absolute -bottom-3 -right-3">
        <Illustration name="split" size={140} />
      </View>
      <View className="h-6" />
    </View>
  );
}

function FeeRow({ line, member }: { line: FeeLine; member: boolean }) {
  const reduced = member ? line.plus : undefined;
  const price = reduced ?? line.standard;
  return (
    <View
      accessible
      accessibilityLabel={`${line.label}: ${price ?? "free"}${reduced ? `, instead of ${line.standard}` : ""}. ${line.detail}`}
      className="flex-row items-center gap-4"
    >
      <Image
        source={line.icon}
        className="size-9 rounded-[10px]"
        resizeMode="contain"
      />
      <View className="flex-1">
        <Typography
          weight="600"
          className="text-[15px] leading-[20px] text-ink"
        >
          {line.label}
        </Typography>
        <Typography
          weight="500"
          className="mt-0.5 text-[13px] leading-[19px] text-foreground/60"
        >
          {line.detail}
        </Typography>
      </View>
      {price ? (
        <View className="items-end">
          <Typography
            className="text-[22px] leading-[28px] tracking-[-0.5px] text-ink"
            style={DISPLAY}
          >
            {price}
          </Typography>
          {reduced ? (
            <Typography
              weight="500"
              className="text-[13px] text-foreground/60 line-through"
            >
              {line.standard}
            </Typography>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function PlusOffer() {
  const router = useRouter();
  const palette = usePalette();
  const [swap] = chargedFor(false);
  return (
    <HapticPressable
      accessibilityRole="button"
      onPress={() => {
        analytics.track("feature_opened", { feature: "plus", source: "fees" });
        router.push("/plus");
      }}
      className="mt-6 flex-row items-center gap-4 rounded-3xl bg-foreground/[0.04] p-4"
    >
      <PlusCard width={34} />
      <Typography weight="600" className="flex-1 text-[14px] text-ink">
        {`Swaps are ${swap.plus} with Prydd Plus`}
      </Typography>
      <Ionicons name="chevron-forward" size={16} color={palette.fg(0.4)} />
    </HapticPressable>
  );
}
