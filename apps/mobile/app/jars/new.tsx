import React, { useState } from "react";
import { TextInput, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { PillButton } from "@/components/ui/kit";
import { JarArt } from "@/components/jars/JarArt";
import { useCreateJar, useJar, useUpdateJar } from "@/hooks/useJars";
import { usePalette } from "@/hooks/usePalette";
import { cn } from "@/utils/cn";
import {
  JAR_ARTS,
  JAR_ART_LABELS,
  formatKeepUntil,
  monthsFromToday,
  type JarArt as JarArtName,
  type JarDetail,
} from "@/utils/jars";

const LOCKS = [
  { months: 0, label: "No date" },
  { months: 3, label: "3 months" },
  { months: 6, label: "6 months" },
  { months: 12, label: "1 year" },
] as const;

/** Creates a Jar, or with `id` edits one. */
export default function JarFormScreen() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const existing = useJar(id);
  if (id && !existing.data) return <FeatureScreen>{null}</FeatureScreen>;
  return <JarForm jar={existing.data} />;
}

function JarForm({ jar }: { jar?: JarDetail }) {
  const router = useRouter();
  const palette = usePalette();
  const create = useCreateJar();
  const update = useUpdateJar();
  const [art, setArt] = useState<JarArtName>(jar?.art ?? "rent");
  const [name, setName] = useState(jar?.name ?? "");
  const [target, setTarget] = useState(
    jar?.targetMinor ? String(Number(jar.targetMinor) / 1e6) : ""
  );
  // While a Jar is kept its date can only move later, so editing starts
  // from the date it already has.
  const [lock, setLock] = useState<number | null>(jar ? null : 0);
  const [error, setError] = useState<string | null>(null);
  const busy = create.isPending || update.isPending;
  const [gridWidth, setGridWidth] = useState(0);
  const GAP = 8;
  const tile = Math.floor((gridWidth - 4 * GAP) / 5);

  const targetDollars = target.trim() === "" ? null : Number(target);
  const targetValid =
    targetDollars === null ||
    (Number.isFinite(targetDollars) && targetDollars >= 1);
  const shownName = name.trim() || JAR_ART_LABELS[art];
  const keepUntil =
    lock === null ? undefined : lock === 0 ? null : monthsFromToday(lock);
  const lockAllowed = (months: number) =>
    !jar?.kept ||
    (months > 0 && monthsFromToday(months) > (jar.keepUntil ?? ""));

  const save = async () => {
    if (!targetValid) return;
    setError(null);
    const input = {
      name: shownName.slice(0, 40),
      art,
      targetMinor:
        targetDollars === null
          ? null
          : String(Math.round(targetDollars * 100) * 10_000),
      ...(keepUntil !== undefined ? { keepUntil } : {}),
    };
    try {
      if (jar) {
        await update.mutateAsync({ id: jar.id, ...input });
        router.back();
      } else {
        const created = await create.mutateAsync(input);
        router.replace(`/jars/${created.id}`);
      }
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "That did not save. Try again."
      );
    }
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
            title={jar ? "Save" : "Create jar"}
            onPress={() => void save()}
            loading={busy}
            disabled={!targetValid}
          />
        </>
      }
    >
      <View className="items-center">
        <JarArt art={art} size={132} />
      </View>
      <TextInput
        value={name}
        onChangeText={setName}
        maxLength={40}
        placeholder={JAR_ART_LABELS[art]}
        placeholderTextColor={palette.fg(0.3)}
        accessibilityLabel="Jar name"
        returnKeyType="done"
        className="mt-3 text-center font-inter-bold text-[28px] text-ink"
      />

      {/* MEASURED-LAYOUT: five tiles to a row, sized from the row's width. */}
      <View
        onLayout={(e) => setGridWidth(e.nativeEvent.layout.width)}
        className="mt-6 flex-row flex-wrap justify-between"
        style={{ rowGap: GAP }}
      >
        {tile > 0 &&
          JAR_ARTS.map((option) => (
            <HapticPressable
              key={option}
              accessibilityRole="radio"
              accessibilityLabel={JAR_ART_LABELS[option]}
              accessibilityState={{ selected: option === art }}
              onPress={() => setArt(option)}
              style={{ width: tile, height: tile }}
              className={cn(
                "items-center justify-center rounded-[18px]",
                option === art
                  ? "border-2 border-ink bg-foreground/[0.04]"
                  : "bg-foreground/[0.04]"
              )}
            >
              <JarArt art={option} size={tile * 0.7} />
            </HapticPressable>
          ))}
      </View>

      <Label>Target (optional)</Label>
      <View className="h-14 flex-row items-center rounded-[18px] bg-foreground/[0.04] px-4">
        <Typography weight="600" className="text-[17px] text-foreground/40">
          $
        </Typography>
        <TextInput
          value={target}
          onChangeText={(t) => setTarget(t.replace(/[^\d.]/g, ""))}
          keyboardType="decimal-pad"
          placeholder="1,000"
          placeholderTextColor={palette.fg(0.3)}
          accessibilityLabel="Target amount in dollars"
          className="ml-1 flex-1 font-inter-semibold text-[17px] text-ink"
        />
      </View>
      {!targetValid && (
        <Typography
          weight="500"
          className="mt-1.5 text-[12px] text-destructive"
        >
          A target is at least $1.
        </Typography>
      )}

      <Label>Keep it until</Label>
      <View className="flex-row gap-2">
        {LOCKS.map(({ months, label }) => {
          const allowed = lockAllowed(months);
          return (
            <HapticPressable
              key={months}
              accessibilityRole="radio"
              accessibilityState={{
                selected: lock === months,
                disabled: !allowed,
              }}
              disabled={!allowed}
              onPress={() => setLock(lock === months && jar ? null : months)}
              className={cn(
                "h-11 flex-1 items-center justify-center rounded-full",
                lock === months ? "bg-ink" : "bg-foreground/[0.05]",
                !allowed && "opacity-30"
              )}
            >
              <Typography
                weight="600"
                className={cn(
                  "text-[13px]",
                  lock === months ? "text-background" : "text-ink"
                )}
              >
                {label}
              </Typography>
            </HapticPressable>
          );
        })}
      </View>
      <Typography
        weight="500"
        className="mt-2.5 text-[13px] leading-[18px] text-foreground/50"
      >
        {lock === null && jar?.keepUntil
          ? `Kept until ${formatKeepUntil(jar.keepUntil)}.`
          : lock && lock > 0
            ? `Kept until ${formatKeepUntil(monthsFromToday(lock))}. Taking it out sooner gives up the interest it earned, plus 1%.`
            : "Move it back to Cash whenever you want."}
      </Typography>
    </FeatureScreen>
  );
}

function Label({ children }: { children: string }) {
  return (
    <Typography weight="600" className="mb-2.5 mt-7 text-[15px] text-ink">
      {children}
    </Typography>
  );
}
