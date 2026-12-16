import React from "react";
import { ActivityIndicator, Alert, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import BalanceView from "@/components/BalanceView";
import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { ErrorState } from "@/components/ui/feature/ErrorState";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { PillButton } from "@/components/ui/kit";
import { JarArt } from "@/components/jars/JarArt";
import { JarProgress } from "@/components/jars/JarProgress";
import { useCloseJar, useJar } from "@/hooks/useJars";
import { usePalette } from "@/hooks/usePalette";
import { formatMoney } from "@/utils/balances";
import { formatKeepUntil, minorToDollars, type JarDetail } from "@/utils/jars";

export default function JarScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { data: jar, isPending, isError, refetch } = useJar(id);
  if (isPending)
    return (
      <FeatureScreen>
        <ActivityIndicator className="mt-24" />
      </FeatureScreen>
    );
  if (isError)
    return (
      <ErrorState
        onRetry={() => void refetch()}
        onClose={() => router.back()}
      />
    );
  return <JarView jar={jar} />;
}

function JarView({ jar }: { jar: JarDetail }) {
  const router = useRouter();
  const palette = usePalette();
  const close = useCloseJar();
  const value = minorToDollars(jar.valueMinor);
  const earned = minorToDollars(jar.earnedMinor);
  const target = minorToDollars(jar.targetMinor);
  const empty = jar.valueMinor === "0" && !jar.pending;
  const move = (direction: "in" | "out") =>
    router.push({ pathname: "/jars/move", params: { id: jar.id, direction } });

  const confirmClose = () =>
    Alert.alert("Close this jar?", "It is empty, so nothing moves.", [
      { text: "Keep it", style: "cancel" },
      {
        text: "Close jar",
        style: "destructive",
        onPress: () =>
          void close.mutateAsync(jar.id).then(
            () => router.back(),
            () => Alert.alert("That did not work", "Try again in a moment.")
          ),
      },
    ]);

  return (
    <FeatureScreen
      footer={
        <View className="flex-row gap-2.5">
          <PillButton
            className="flex-1"
            title="Add money"
            onPress={() => move("in")}
            disabled={!jar.depositsOpen || jar.pending}
          />
          <PillButton
            className="flex-1"
            tone="quiet"
            title="Move to Cash"
            onPress={() => move("out")}
            disabled={
              !jar.withdrawalsOpen || jar.pending || jar.availableMinor === "0"
            }
          />
        </View>
      }
    >
      <View className="flex-row items-center gap-3">
        <JarArt art={jar.art} size={56} />
        <Typography
          accessibilityRole="header"
          weight="700"
          numberOfLines={2}
          className="flex-1 text-[22px] leading-[27px] text-ink"
        >
          {jar.name}
        </Typography>
        <HapticPressable
          accessibilityRole="button"
          accessibilityLabel="Edit jar"
          hitSlop={10}
          onPress={() =>
            router.push({ pathname: "/jars/new", params: { id: jar.id } })
          }
          className="size-10 items-center justify-center rounded-full bg-foreground/[0.05]"
        >
          <Ionicons name="pencil" size={16} color={palette.ink} />
        </HapticPressable>
      </View>

      <View className="mt-7">
        {value === null ? (
          <Typography variant="h3" weight="700">
            —
          </Typography>
        ) : (
          <BalanceView variant="h3" weight="700" amount={value.toFixed(2)} />
        )}
        <Typography
          weight="500"
          className="mt-1 text-[14px] text-foreground/50"
        >
          {earned !== null && earned > 0
            ? `+$${formatMoney(earned)} earned`
            : "Earning"}
          {jar.apy !== null ? ` · ${(jar.apy * 100).toFixed(2)}% a year` : ""}
        </Typography>
      </View>

      {target !== null && value !== null && (
        <View className="mt-6 gap-2">
          <JarProgress value={value} target={target} />
          <Typography weight="500" className="text-[13px] text-foreground/50">
            {value >= target
              ? `You reached your $${formatMoney(target)} target`
              : `$${formatMoney(target - value)} to go of $${formatMoney(target)}`}
          </Typography>
        </View>
      )}

      <View className="mt-6 flex-row items-center gap-3 rounded-[18px] bg-foreground/[0.04] p-4">
        <Ionicons
          name={jar.kept ? "lock-closed" : "lock-open"}
          size={18}
          color={palette.ink}
        />
        <Typography
          weight="500"
          className="flex-1 text-[13px] leading-[18px] text-foreground/70"
        >
          {jar.kept && jar.keepUntil
            ? `Kept until ${formatKeepUntil(jar.keepUntil)}. Taking money out sooner gives up the interest it earned, plus 1%.`
            : "Move it back to Cash whenever you want, with nothing to pay."}
        </Typography>
      </View>

      {jar.pending && (
        <Typography
          weight="500"
          className="mt-4 text-[13px] text-foreground/50"
        >
          A move is on its way. This updates once it lands.
        </Typography>
      )}

      {jar.activity.length > 0 && (
        <>
          <Typography weight="600" className="mb-1 mt-8 text-[15px] text-ink">
            Activity
          </Typography>
          {jar.activity.map((row) => {
            const amount = minorToDollars(row.amountMinor);
            const penalty = minorToDollars(row.penaltyMinor);
            return (
              <View
                key={row.signature}
                className="flex-row items-center gap-3 py-3"
              >
                <View className="size-10 items-center justify-center rounded-full bg-foreground/[0.05]">
                  <Ionicons
                    name={row.direction === "in" ? "arrow-down" : "arrow-up"}
                    size={17}
                    color={palette.ink}
                  />
                </View>
                <View className="flex-1">
                  <Typography weight="600" className="text-[15px] text-ink">
                    {row.direction === "in" ? "Added" : "Moved to Cash"}
                  </Typography>
                  <Typography
                    weight="500"
                    className="text-[12px] text-foreground/45"
                  >
                    {row.status === "pending"
                      ? "On its way"
                      : new Date(row.at).toLocaleDateString("en-US", {
                          day: "numeric",
                          month: "short",
                        })}
                    {penalty ? ` · $${formatMoney(penalty)} early charge` : ""}
                  </Typography>
                </View>
                <Typography weight="600" className="text-[15px] text-ink">
                  {amount === null
                    ? "—"
                    : `${row.direction === "in" ? "+" : "−"}$${formatMoney(amount)}`}
                </Typography>
              </View>
            );
          })}
        </>
      )}

      {empty && (
        <HapticPressable
          accessibilityRole="button"
          onPress={confirmClose}
          className="mt-8 self-center px-4 py-2"
        >
          <Typography weight="600" className="text-[14px] text-destructive">
            Close jar
          </Typography>
        </HapticPressable>
      )}
    </FeatureScreen>
  );
}
