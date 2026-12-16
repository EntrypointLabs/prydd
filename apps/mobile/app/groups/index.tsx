import React from "react";
import { ActivityIndicator, View } from "react-native";
import { useRouter } from "expo-router";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { ErrorState } from "@/components/ui/feature/ErrorState";
import { FeatureIntro } from "@/components/ui/feature/FeatureIntro";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { PillButton } from "@/components/ui/kit";
import { GroupHero, money } from "@/components/groups/GroupParts";
import { JarArt } from "@/components/jars/JarArt";
import { useGroups } from "@/hooks/useGroups";
import { doMoreItem } from "@/utils/doMore";
import type { GroupSummary } from "@/utils/groups";

const MAX_GROUPS = 10;

export default function GroupsScreen() {
  const router = useRouter();
  const { data, isPending, isError, refetch } = useGroups();
  const create = () => router.push("/groups/new");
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

  const intro = doMoreItem("group-spending")?.intro;
  if (data.groups.length === 0 && intro)
    return (
      <FeatureIntro
        {...intro}
        cta={{ title: "Create a group", onPress: create }}
      />
    );

  const waiting = data.groups.reduce((n, g) => n + g.waitingCount, 0);
  const total = data.groups.reduce((n, g) => n + BigInt(g.balanceRaw), 0n);
  return (
    <FeatureScreen
      footer={
        data.groups.length < MAX_GROUPS ? (
          <PillButton title="New group" onPress={create} />
        ) : undefined
      }
    >
      <GroupHero
        title="Groups"
        line={
          waiting > 0
            ? `${waiting} ${waiting === 1 ? "payment needs" : "payments need"} your OK`
            : `${money(String(total))} shared with the people you trust`
        }
      />
      <View className="mt-6 gap-2.5">
        {data.groups.map((group) => (
          <GroupRow
            key={group.id}
            group={group}
            onPress={() => router.push(`/groups/${group.id}`)}
          />
        ))}
      </View>
    </FeatureScreen>
  );
}

function GroupRow({
  group,
  onPress,
}: {
  group: GroupSummary;
  onPress: () => void;
}) {
  const people = `${group.memberCount} people`;
  const note =
    group.status === "setting-up"
      ? "Setting up"
      : group.waitingCount > 0
        ? `${people} · ${group.waitingCount} to approve`
        : people;
  return (
    <HapticPressable
      accessibilityRole="link"
      accessibilityLabel={`${group.name}, ${money(group.balanceRaw)}. ${note}`}
      onPress={onPress}
      className="flex-row items-center gap-3.5 rounded-[22px] bg-foreground/[0.04] p-4"
    >
      <JarArt art={group.art} size={52} />
      <View className="flex-1">
        <Typography
          weight="600"
          numberOfLines={1}
          className="text-[16px] text-ink"
        >
          {group.name}
        </Typography>
        <View className="mt-0.5 flex-row items-center gap-1.5">
          {group.waitingCount > 0 && (
            <View className="size-1.5 rounded-full bg-ink" />
          )}
          <Typography
            weight={group.waitingCount > 0 ? "600" : "500"}
            numberOfLines={1}
            className={
              group.waitingCount > 0
                ? "text-[13px] text-ink"
                : "text-[13px] text-foreground/50"
            }
          >
            {note}
          </Typography>
        </View>
      </View>
      <Typography weight="600" className="text-[16px] text-ink">
        {money(group.balanceRaw)}
      </Typography>
    </HapticPressable>
  );
}
