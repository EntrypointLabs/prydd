import React from "react";
import { ActivityIndicator, View } from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { ErrorState } from "@/components/ui/feature/ErrorState";
import { FeatureIntro } from "@/components/ui/feature/FeatureIntro";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { PillButton } from "@/components/ui/kit";
import { JarArt } from "@/components/jars/JarArt";
import { JarProgress } from "@/components/jars/JarProgress";
import { useJars } from "@/hooks/useJars";
import { usePalette } from "@/hooks/usePalette";
import { formatMoney } from "@/utils/balances";
import { doMoreItem } from "@/utils/doMore";
import { formatKeepUntil, minorToDollars, type Jar } from "@/utils/jars";

const MAX_OPEN_JARS = 20;

export default function JarsScreen() {
  const router = useRouter();
  const { data, isPending, isError, refetch } = useJars();
  const create = () => router.push("/jars/new");
  const leave = () =>
    router.canGoBack() ? router.back() : router.replace("/(tabs)");

  if (isPending)
    return (
      <FeatureScreen>
        <ActivityIndicator className="mt-24" />
      </FeatureScreen>
    );
  if (isError)
    return <ErrorState onRetry={() => void refetch()} onClose={leave} />;

  const intro = doMoreItem("jars")?.intro;
  if (data.jars.length === 0 && intro)
    return (
      <FeatureIntro
        {...intro}
        cta={{ title: "Create a jar", onPress: create }}
      />
    );

  const total = minorToDollars(data.totalMinor);
  return (
    <FeatureScreen
      footer={
        data.jars.length < MAX_OPEN_JARS ? (
          <PillButton title="New jar" onPress={create} />
        ) : undefined
      }
    >
      <Typography
        accessibilityRole="header"
        weight="700"
        className="text-[34px] leading-[40px] tracking-[-0.6px] text-ink"
      >
        Jars
      </Typography>
      <Typography weight="500" className="mt-1 text-[15px] text-foreground/50">
        {total === null
          ? "Total unavailable"
          : `$${formatMoney(total)} set aside`}
        {data.apy !== null ? ` · earning ${(data.apy * 100).toFixed(2)}%` : ""}
      </Typography>

      <View className="mt-7 gap-2.5">
        {data.jars.map((jar) => (
          <JarRow
            key={jar.id}
            jar={jar}
            onPress={() => router.push(`/jars/${jar.id}`)}
          />
        ))}
      </View>
    </FeatureScreen>
  );
}

function JarRow({ jar, onPress }: { jar: Jar; onPress: () => void }) {
  const palette = usePalette();
  const value = minorToDollars(jar.valueMinor);
  const target = minorToDollars(jar.targetMinor);
  const note =
    jar.kept && jar.keepUntil
      ? `Kept until ${formatKeepUntil(jar.keepUntil)}`
      : target !== null && value !== null
        ? `${Math.min(Math.round((value / target) * 100), 100)}% of $${formatMoney(target)}`
        : "Take it out any time";
  return (
    <HapticPressable
      accessibilityRole="link"
      accessibilityLabel={`${jar.name}, ${value === null ? "value unavailable" : `$${formatMoney(value)}`}. ${note}`}
      onPress={onPress}
      className="gap-3.5 rounded-[22px] bg-foreground/[0.04] p-4"
    >
      <View className="flex-row items-center gap-3.5">
        <JarArt art={jar.art} size={52} />
        <View className="flex-1">
          <Typography
            weight="600"
            numberOfLines={1}
            className="text-[16px] text-ink"
          >
            {jar.name}
          </Typography>
          <View className="mt-0.5 flex-row items-center gap-1">
            {jar.kept && (
              <Ionicons name="lock-closed" size={11} color={palette.fg(0.45)} />
            )}
            <Typography
              weight="500"
              numberOfLines={1}
              className="text-[13px] text-foreground/50"
            >
              {note}
            </Typography>
          </View>
        </View>
        <Typography weight="600" className="text-[16px] text-ink">
          {value === null ? "—" : `$${formatMoney(value)}`}
        </Typography>
      </View>
      {target !== null && value !== null && (
        <JarProgress value={value} target={target} />
      )}
    </HapticPressable>
  );
}
