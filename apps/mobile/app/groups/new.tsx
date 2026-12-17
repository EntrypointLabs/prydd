import React, { useState } from "react";
import { ActivityIndicator, ScrollView, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { PillButton } from "@/components/ui/kit";
import { PersonMark } from "@/components/groups/GroupParts";
import { JarArt } from "@/components/jars/JarArt";
import { useAccount } from "@/hooks/useAccount";
import { useCreateGroup, useGroupSigner } from "@/hooks/useGroups";
import { usePalette } from "@/hooks/usePalette";
import { apiClient, apiErrorStatus } from "@/utils/apiClient";
import { cn } from "@/utils/cn";
import { SEED_DEMO } from "@/utils/devSeed";
import {
  GROUP_KINDS,
  GROUP_LIMITS,
  GROUP_MAX_OTHERS,
  GROUP_PRESETS,
  dollarsToRaw,
  normaliseName,
  type GroupKind,
} from "@/utils/groups";
import { JAR_ARTS, JAR_ART_LABELS, type JarArt as Art } from "@/utils/jars";

export default function NewGroupScreen() {
  const router = useRouter();
  const palette = usePalette();
  const { data: account } = useAccount();
  const create = useCreateGroup();
  const signer = useGroupSigner();
  const [kind, setKind] = useState<GroupKind>("joint");
  const [art, setArt] = useState<Art>(GROUP_PRESETS.joint.art);
  const [name, setName] = useState("");
  const [limit, setLimit] = useState<number>(GROUP_PRESETS.joint.dailyLimit);
  const [people, setPeople] = useState<string[]>([]);
  const [typed, setTyped] = useState("");
  const [checking, setChecking] = useState(false);
  const [personError, setPersonError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Held from the first tap until this screen is left, so a slow fetch of the
  // new group between creating it and setting it up cannot make a second one.
  const [submitting, setSubmitting] = useState(false);
  const preset = GROUP_PRESETS[kind];
  const full = people.length >= GROUP_MAX_OTHERS;
  const busy = submitting || create.isPending || signer.busy;

  const pickKind = (next: GroupKind) => {
    setKind(next);
    setArt(GROUP_PRESETS[next].art);
    setLimit(GROUP_PRESETS[next].dailyLimit);
  };

  const addPerson = async () => {
    const handle = normaliseName(typed);
    if (!handle) return;
    setPersonError(null);
    if (people.includes(handle)) {
      setPersonError(`@${handle} is already in`);
      return;
    }
    setChecking(true);
    try {
      const found = SEED_DEMO
        ? { address: `Demo${handle}` }
        : await apiClient.lookupPryddName(handle);
      if (found.address === account?.address) {
        setPersonError("You are already in the group.");
        return;
      }
      setPeople((now) => [...now, handle]);
      setTyped("");
    } catch (e) {
      setPersonError(
        apiErrorStatus(e) === 404
          ? `No one has the name @${handle}`
          : `Could not check @${handle}. Try again.`
      );
    } finally {
      setChecking(false);
    }
  };

  const submit = async () => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    let id: string;
    try {
      ({ id } = await create.mutateAsync({
        name: (name.trim() || preset.placeholder).slice(0, 40),
        kind,
        art,
        memberNames: people,
        dailyLimitRaw: dollarsToRaw(limit),
      }));
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "The group was not made. Try again."
      );
      setSubmitting(false);
      return;
    }
    // The group exists now, so leave this screen whatever happens next: the
    // group's own screen offers to finish setting up, and staying here would
    // let a second tap make a second group.
    if (!SEED_DEMO) {
      try {
        await signer.finishSetup(await apiClient.getGroup(id));
      } catch {}
    }
    router.replace(`/groups/${id}`);
  };

  return (
    <FeatureScreen
      avoidKeyboard
      footer={
        <>
          {error && (
            <Typography
              weight="500"
              className="mb-3 text-center text-[13px] text-destructive"
            >
              {error}
            </Typography>
          )}
          <PillButton
            title={
              people.length === 0 ? "Add someone to start" : "Create group"
            }
            onPress={() => void submit()}
            loading={busy}
            disabled={people.length === 0}
          />
        </>
      }
    >
      <Typography
        accessibilityRole="header"
        weight="700"
        className="text-[28px] leading-[34px] tracking-[-0.4px] text-ink"
      >
        New group
      </Typography>

      <View className="mt-5 flex-row gap-2.5">
        {GROUP_KINDS.map((option) => {
          const selected = option === kind;
          return (
            <HapticPressable
              key={option}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              accessibilityLabel={`${GROUP_PRESETS[option].title}. ${GROUP_PRESETS[option].line}`}
              onPress={() => pickKind(option)}
              className={cn(
                "grow basis-0 rounded-[20px] p-4",
                selected
                  ? "border-2 border-ink bg-foreground/[0.04]"
                  : "border-2 border-transparent bg-foreground/[0.04]"
              )}
            >
              <JarArt art={GROUP_PRESETS[option].art} size={44} />
              <Typography weight="700" className="mt-3 text-[15px] text-ink">
                {GROUP_PRESETS[option].title}
              </Typography>
              <Typography
                weight="500"
                className="mt-0.5 text-[12px] leading-[16px] text-foreground/55"
              >
                {GROUP_PRESETS[option].line}
              </Typography>
            </HapticPressable>
          );
        })}
      </View>

      <Label>Name and picture</Label>
      <View className="h-14 flex-row items-center rounded-[18px] bg-foreground/[0.04] px-4">
        <TextInput
          value={name}
          onChangeText={setName}
          maxLength={40}
          placeholder={preset.placeholder}
          placeholderTextColor={palette.fg(0.35)}
          accessibilityLabel="Group name"
          returnKeyType="done"
          className="flex-1 font-inter-semibold text-[17px] text-ink"
        />
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        className="-mx-5 mt-2.5"
        contentContainerClassName="gap-2 px-5"
      >
        {JAR_ARTS.map((option) => (
          <HapticPressable
            key={option}
            accessibilityRole="radio"
            accessibilityLabel={JAR_ART_LABELS[option]}
            accessibilityState={{ selected: option === art }}
            onPress={() => setArt(option)}
            className={cn(
              "size-14 items-center justify-center rounded-[16px] bg-foreground/[0.04]",
              option === art
                ? "border-2 border-ink"
                : "border-2 border-transparent"
            )}
          >
            <JarArt art={option} size={38} />
          </HapticPressable>
        ))}
      </ScrollView>

      <Label>{`People · ${people.length + 1} of ${GROUP_MAX_OTHERS + 1}`}</Label>
      <View className="flex-row flex-wrap gap-2">
        <Chip person={{ userId: "me", name: null, isMe: true }} label="You" />
        {people.map((handle) => (
          <Chip
            key={handle}
            person={{ userId: handle, name: handle, isMe: false }}
            label={`@${handle}`}
            onRemove={() => setPeople((now) => now.filter((p) => p !== handle))}
          />
        ))}
      </View>
      {!full && (
        <View className="mt-2.5 h-14 flex-row items-center rounded-[18px] bg-foreground/[0.04] pl-4 pr-1.5">
          <Typography weight="600" className="text-[17px] text-foreground/40">
            @
          </Typography>
          <TextInput
            value={typed}
            onChangeText={(t) => {
              setTyped(t);
              setPersonError(null);
            }}
            onSubmitEditing={() => void addPerson()}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="Their Prydd name"
            placeholderTextColor={palette.fg(0.35)}
            accessibilityLabel="Prydd name to add"
            returnKeyType="done"
            className="ml-0.5 flex-1 font-inter-semibold text-[17px] text-ink"
          />
          <HapticPressable
            accessibilityRole="button"
            accessibilityLabel="Add person"
            disabled={!typed.trim() || checking}
            onPress={() => void addPerson()}
            className={cn(
              "h-11 items-center justify-center rounded-full bg-ink px-5",
              (!typed.trim() || checking) && "opacity-30"
            )}
          >
            {checking ? (
              <ActivityIndicator size="small" color={palette.background} />
            ) : (
              <Typography weight="600" className="text-[14px] text-background">
                Add
              </Typography>
            )}
          </HapticPressable>
        </View>
      )}
      {personError && (
        <Typography
          weight="500"
          className="mt-1.5 text-[12px] text-destructive"
        >
          {personError}
        </Typography>
      )}

      <Label>Each person can pay alone</Label>
      <View className="flex-row gap-2">
        {GROUP_LIMITS.map((option) => (
          <HapticPressable
            key={option}
            accessibilityRole="radio"
            accessibilityState={{ selected: option === limit }}
            accessibilityLabel={`$${option} a day`}
            onPress={() => setLimit(option)}
            className={cn(
              "h-11 grow basis-0 items-center justify-center rounded-full",
              option === limit ? "bg-ink" : "bg-foreground/[0.05]"
            )}
          >
            <Typography
              weight="600"
              className={cn(
                "text-[14px]",
                option === limit ? "text-background" : "text-ink"
              )}
            >
              ${option}
            </Typography>
          </HapticPressable>
        ))}
      </View>
      <Typography
        weight="500"
        className="mt-2.5 text-[13px] leading-[18px] text-foreground/55"
      >
        {`Up to $${limit} a day each, no one to ask. Anything bigger waits until one other person approves.`}
      </Typography>
    </FeatureScreen>
  );
}

function Chip({
  person,
  label,
  onRemove,
}: {
  person: { userId: string; name: string | null; isMe: boolean };
  label: string;
  onRemove?: () => void;
}) {
  const palette = usePalette();
  return (
    <View className="h-10 flex-row items-center gap-2 rounded-full bg-foreground/[0.05] pl-1 pr-3">
      <PersonMark person={person} size={32} />
      <Typography weight="600" className="text-[14px] text-ink">
        {label}
      </Typography>
      {onRemove && (
        <HapticPressable
          accessibilityRole="button"
          accessibilityLabel={`Remove ${label}`}
          hitSlop={10}
          onPress={onRemove}
        >
          <Ionicons name="close" size={15} color={palette.fg(0.5)} />
        </HapticPressable>
      )}
    </View>
  );
}

function Label({ children }: { children: string }) {
  return (
    <Typography weight="600" className="mb-2.5 mt-7 text-[15px] text-ink">
      {children}
    </Typography>
  );
}
