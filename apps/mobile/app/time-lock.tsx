import React, { useRef, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import Animated, {
  FadeIn,
  FadeOut,
  LinearTransition,
} from "react-native-reanimated";
import type { BottomSheetModal } from "@gorhom/bottom-sheet";
import { Ionicons } from "@expo/vector-icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  OptionRow,
  PickerSheet,
  WhenRow,
} from "@/components/scheduled/WhenPickers";
import { Typography } from "@/components/ui/atoms/Typography";
import { ErrorState } from "@/components/ui/feature/ErrorState";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { Illustration } from "@/components/ui/feature/Illustration";
import { Footnote, PillButton } from "@/components/ui/kit";
import { usePalette } from "@/hooks/usePalette";
import { apiClient, apiErrorCode } from "@/utils/apiClient";
import { whenLabel } from "@/utils/scheduled";
import {
  LOCK_AMOUNTS,
  LOCK_DELAYS,
  lockAmountLabel,
  waitLabel,
  type TimeLock,
  type TimeLockState,
} from "@/utils/timeLock";
import { useRouter } from "expo-router";

const DISPLAY = { fontFamily: "Montserrat_900Black" } as const;
const TIME_LOCK_KEY = ["time-lock"] as const;
const STARTING: TimeLock = { fromUsd: 500, delaySeconds: 86_400 };

/**
 * The Consumer's own wait on large sends. Tightening it is instant; anything
 * weaker takes a day, so a thief with the phone cannot simply switch it off.
 */
export default function TimeLockScreen() {
  const router = useRouter();
  const palette = usePalette();
  const state = useQuery({
    queryKey: TIME_LOCK_KEY,
    queryFn: () => apiClient.timeLock(),
  });

  if (state.isError) {
    return (
      <ErrorState
        onRetry={() => void state.refetch()}
        onClose={() =>
          router.canGoBack() ? router.back() : router.replace("/(tabs)")
        }
      />
    );
  }
  if (!state.data) {
    return (
      <FeatureScreen>
        <Hero />
        <View className="items-center py-12">
          <ActivityIndicator size="small" color={palette.fg(0.25)} />
        </View>
      </FeatureScreen>
    );
  }
  return <TimeLockSettings state={state.data} />;
}

function TimeLockSettings({ state }: { state: TimeLockState }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(STARTING);
  const amountSheet = useRef<BottomSheetModal>(null);
  const waitSheet = useRef<BottomSheetModal>(null);
  const save = useMutation({
    mutationFn: (change: { lock: TimeLock | null } | "keep") =>
      change === "keep"
        ? apiClient.keepTimeLock()
        : apiClient.setTimeLock(change.lock),
    onSuccess: (next) => {
      queryClient.setQueryData(TIME_LOCK_KEY, next);
      void queryClient.invalidateQueries({ queryKey: ["transfer-fee"] });
    },
  });

  const { lock, pending } = state;
  const shown = lock ?? draft;
  const choose = (change: Partial<TimeLock>) => {
    amountSheet.current?.dismiss();
    waitSheet.current?.dismiss();
    const next = { ...shown, ...change };
    if (
      next.fromUsd === shown.fromUsd &&
      next.delaySeconds === shown.delaySeconds
    )
      return;
    if (lock) save.mutate({ lock: next });
    else setDraft(next);
  };

  return (
    <FeatureScreen
      footer={
        <View className="gap-3">
          {save.isError ? (
            <Footnote tone="error" className="text-center">
              {apiErrorCode(save.error) === "ACCOUNT_REQUIRED"
                ? "Finish setting up your Account first."
                : "That did not save. Check your connection and try again."}
            </Footnote>
          ) : null}
          {!lock ? (
            <PillButton
              title="Turn on"
              loading={save.isPending}
              onPress={() => save.mutate({ lock: draft })}
            />
          ) : pending ? (
            <PillButton
              title={pending.lock ? "Keep it as it is" : "Keep it on"}
              loading={save.isPending}
              onPress={() => save.mutate("keep")}
            />
          ) : (
            <PillButton
              title="Turn off"
              tone="quiet"
              loading={save.isPending}
              onPress={() => save.mutate({ lock: null })}
            />
          )}
        </View>
      }
    >
      <Hero />
      {pending ? (
        <Animated.View
          entering={FadeIn.duration(240)}
          exiting={FadeOut.duration(150)}
          className="mt-5 flex-row items-start gap-3 rounded-2xl bg-muted p-4"
        >
          <PendingMark />
          <Typography
            weight="600"
            className="flex-1 text-[15px] leading-[21px] text-ink"
          >
            {pendingLine(pending)}
          </Typography>
        </Animated.View>
      ) : null}
      <Animated.View layout={LinearTransition.duration(240)}>
        <View className="mt-5 gap-2">
          <WhenRow
            label="Hold payments of"
            value={lockAmountLabel(shown.fromUsd)}
            onPress={() => amountSheet.current?.present()}
          />
          <WhenRow
            label="For"
            value={waitLabel(shown.delaySeconds)}
            onPress={() => waitSheet.current?.present()}
          />
        </View>
        <View className="mt-7 gap-5">
          <Fact
            icon="layers"
            title="Adds up over a day"
            detail="Splitting a payment does not get past it."
          />
          <Fact
            icon="business"
            title="Large bank sends are blocked"
            detail="They cannot wait. Their rate only holds for minutes."
          />
          <Fact
            icon="lock-closed"
            title="Hard to switch off"
            detail="Making it weaker takes 24 hours, and we tell you."
          />
        </View>
        <View className="mt-7">
          <Footnote>
            Prydd holds these payments, not the blockchain. Paying merchants is
            not covered.
          </Footnote>
        </View>
      </Animated.View>

      <PickerSheet ref={amountSheet} title="Hold payments of">
        {LOCK_AMOUNTS.map((fromUsd) => (
          <OptionRow
            key={fromUsd}
            label={lockAmountLabel(fromUsd)}
            selected={shown.fromUsd === fromUsd}
            onPress={() => choose({ fromUsd })}
          />
        ))}
      </PickerSheet>
      <PickerSheet ref={waitSheet} title="Hold them for">
        {LOCK_DELAYS.map((delaySeconds) => (
          <OptionRow
            key={delaySeconds}
            label={waitLabel(delaySeconds)}
            selected={shown.delaySeconds === delaySeconds}
            onPress={() => choose({ delaySeconds })}
          />
        ))}
      </PickerSheet>
    </FeatureScreen>
  );
}

function pendingLine({
  lock,
  at,
}: NonNullable<TimeLockState["pending"]>): string {
  return lock
    ? `Changes to ${lockAmountLabel(lock.fromUsd).toLowerCase()}, held ${waitLabel(lock.delaySeconds)}, on ${whenLabel(at)}.`
    : `Turns off on ${whenLabel(at)}.`;
}

function PendingMark() {
  const palette = usePalette();
  return <Ionicons name="warning" size={20} color={palette.warning} />;
}

function Hero() {
  return (
    <View className="overflow-hidden rounded-[28px] bg-muted px-6 pb-5 pt-7">
      <Typography
        accessibilityRole="header"
        className="max-w-[200px] text-[34px] uppercase leading-[34px] tracking-[-1px] text-ink"
        style={DISPLAY}
      >
        Time lock
      </Typography>
      <Typography
        weight="500"
        className="mt-2 max-w-[180px] text-[14px] leading-[20px] text-foreground/60"
      >
        Large payments wait, so you can stop one you did not make.
      </Typography>
      <View className="absolute -bottom-3 -right-3">
        <Illustration name="verify" size={140} />
      </View>
    </View>
  );
}

function Fact({
  icon,
  title,
  detail,
}: {
  icon: React.ComponentProps<typeof Ionicons>["name"];
  title: string;
  detail: string;
}) {
  const palette = usePalette();
  return (
    <View accessible className="flex-row items-center gap-4">
      <Ionicons name={icon} size={22} color={palette.ink} />
      <View className="flex-1">
        <Typography
          weight="600"
          className="text-[15px] leading-[20px] text-ink"
        >
          {title}
        </Typography>
        <Typography
          weight="500"
          className="mt-0.5 text-[13px] leading-[19px] text-foreground/60"
        >
          {detail}
        </Typography>
      </View>
    </View>
  );
}
