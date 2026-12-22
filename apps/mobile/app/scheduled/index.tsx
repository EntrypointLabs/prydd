import React, { useRef, useState } from "react";
import { ActivityIndicator } from "react-native";
import { useRouter } from "expo-router";
import type { BottomSheetModal } from "@gorhom/bottom-sheet";

import { FeatureIntro } from "@/components/ui/feature/FeatureIntro";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { ErrorState } from "@/components/ui/feature/ErrorState";
import { PillButton } from "@/components/ui/kit";
import { SendModal } from "@/components/ui/organisms/modals/SendModal";
import { SendFlowModal } from "@/components/ui/organisms/send/SendFlowModal";
import type { SendMode } from "@/components/ui/organisms/send/bankAccount";
import {
  DetailSection,
  ScheduleHero,
  ScheduleRow,
  scheduleAmount,
  useSymbolOf,
} from "@/components/scheduled/ScheduleParts";
import { useSchedules } from "@/hooks/useScheduled";
import { doMoreItem } from "@/utils/doMore";
import {
  dayLabel,
  scheduleStatus,
  type Schedule,
  type ScheduleDraft,
  type ScheduledRun,
} from "@/utils/scheduled";
import { startDraft } from "@/utils/scheduleDraft";

/**
 * Scheduled transfers: what is set up, and the way to set up another. With
 * none yet, the page is the feature's intro.
 */
export default function ScheduledTransfersScreen() {
  const router = useRouter();
  const schedules = useSchedules();
  const symbolOf = useSymbolOf();
  const sendFlowRef = useRef<BottomSheetModal>(null);
  const [choosing, setChoosing] = useState(false);
  const [mode, setMode] = useState<SendMode>("crypto");

  const start = () => setChoosing(true);
  const openFlow = (next: SendMode) => {
    setMode(next);
    sendFlowRef.current?.present();
  };
  const schedule = (draft: ScheduleDraft) =>
    router.push({
      pathname: "/scheduled/new",
      params: { draft: startDraft(draft) },
    });

  const sheets = (
    <>
      <SendModal
        visible={choosing}
        onClose={() => setChoosing(false)}
        onSendToWallet={() => openFlow("crypto")}
        onSendToBank={() => openFlow("bank")}
      />
      <SendFlowModal ref={sendFlowRef} mode={mode} onSchedule={schedule} />
    </>
  );

  const intro = doMoreItem("scheduled-transfers")?.intro;
  const list = schedules.data ?? [];
  const upcoming = upcomingRuns(list);
  const next = list
    .filter((item) => item.status === "active" && item.nextRunAt)
    .sort((a, b) => (a.nextRunAt ?? "").localeCompare(b.nextRunAt ?? ""))[0];
  const heroLine = next?.nextRunAt
    ? `Next: ${scheduleAmount(next, symbolOf)} to ${next.recipientLabel.split(" ")[0]} on ${dayLabel(next.nextRunAt)}`
    : "Money that goes out on its own dates.";

  if (schedules.isError) {
    return (
      <ErrorState
        onRetry={() => void schedules.refetch()}
        onClose={() =>
          router.canGoBack() ? router.back() : router.replace("/(tabs)")
        }
      />
    );
  }

  if (schedules.isSuccess && list.length === 0 && intro) {
    return (
      <>
        <FeatureIntro
          {...intro}
          cta={{ title: "Schedule a payment", onPress: start }}
        />
        {sheets}
      </>
    );
  }

  return (
    <>
      <FeatureScreen
        footer={
          schedules.isSuccess ? (
            <PillButton title="Schedule a payment" onPress={start} />
          ) : undefined
        }
      >
        <ScheduleHero title="Scheduled transfers" line={heroLine} />
        {schedules.isPending ? (
          <ActivityIndicator className="mt-16" />
        ) : (
          <>
            {upcoming.length ? (
              <DetailSection title="Upcoming">
                {upcoming.map(({ schedule: item, run }) => (
                  <ScheduleRow
                    key={run.id}
                    schedule={item}
                    amount={scheduleAmount(item, symbolOf)}
                    detail={upcomingLine(run)}
                    attention={!["approved", "sending"].includes(run.status)}
                    onPress={() => router.push(`/scheduled/${item.id}`)}
                  />
                ))}
              </DetailSection>
            ) : null}
            <DetailSection title="Scheduled">
              {list.map((item) => {
                const status = scheduleStatus(item);
                return (
                  <ScheduleRow
                    key={item.id}
                    schedule={item}
                    amount={scheduleAmount(item, symbolOf)}
                    detail={status.text}
                    attention={status.attention}
                    onPress={() => router.push(`/scheduled/${item.id}`)}
                  />
                );
              })}
            </DetailSection>
          </>
        )}
      </FeatureScreen>
      {sheets}
    </>
  );
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const PENDING: ScheduledRun["status"][] = [
  "approved",
  "sending",
  "due",
  "failed",
  "needs_reapproval",
];

/** Payments going out in the next week, and any waiting on the Consumer. */
function upcomingRuns(schedules: Schedule[]) {
  const horizon = Date.now() + WEEK_MS;
  return schedules
    .filter((schedule) => schedule.status === "active")
    .flatMap((schedule) =>
      schedule.runs
        .filter(
          (run) =>
            PENDING.includes(run.status) &&
            (run.status !== "approved" ||
              new Date(run.dueAt).getTime() <= horizon)
        )
        .map((run) => ({ schedule, run }))
    )
    .sort(
      (a, b) =>
        new Date(a.run.dueAt).getTime() - new Date(b.run.dueAt).getTime()
    );
}

function upcomingLine(run: ScheduledRun): string {
  if (run.status === "sending") return "Sending now";
  if (run.status === "due") return "Due today. Tap to send";
  if (run.status === "failed") return "Did not go out. Tap to retry";
  if (run.status === "needs_reapproval") return "Needs your approval";
  const date = new Date(run.dueAt);
  const days = Math.round(
    (new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime() -
      new Date(new Date().setHours(0, 0, 0, 0)).getTime()) /
      (24 * 60 * 60 * 1000)
  );
  const when =
    days <= 0
      ? "Today"
      : days === 1
        ? "Tomorrow"
        : date.toLocaleDateString(undefined, { weekday: "long" });
  return `Scheduled · ${when}`;
}
