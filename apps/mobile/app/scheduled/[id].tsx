import React, { useState } from "react";
import { ActivityIndicator, Alert, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQueryClient } from "@tanstack/react-query";
import { Ionicons } from "@expo/vector-icons";

import { Typography } from "@/components/ui/atoms/Typography";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { ErrorState } from "@/components/ui/feature/ErrorState";
import { PillButton } from "@/components/ui/kit";
import { BankReview } from "@/components/ui/organisms/send/AmountStep";
import {
  DetailSection,
  RecipientMark,
  ScheduleHero,
  scheduleAmount,
  StackedLine,
  tokenAmount,
  useSymbolOf,
} from "@/components/scheduled/ScheduleParts";
import {
  SCHEDULES_KEY,
  useSchedule,
  useScheduleSigning,
} from "@/hooks/useScheduled";
import { useSendExecutor } from "@/hooks/useSendExecutor";
import { usePalette } from "@/hooks/usePalette";
import { useBalances } from "@/hooks/useBalances";
import { apiClient } from "@/utils/apiClient";
import type { FiatOrder } from "@/utils/fiat";
import { sendUntilAnswered } from "@/utils/scheduledRequests";
import { sendRefusal } from "@/utils/sendRefusal";
import {
  openingFeeOf,
  countOfPayments,
  nextAction,
  paymentsToApprove,
  repeatPhrase,
  RUNS_PER_APPROVAL,
  scheduleStatus,
  whenLabel,
  type Schedule,
  type ScheduledRun,
} from "@/utils/scheduled";

const RUN_LABEL: Record<ScheduledRun["status"], string> = {
  approved: "Scheduled",
  sending: "Sending",
  sent: "Sent",
  failed: "Not sent",
  cancelled: "Cancelled",
  needs_reapproval: "Needs approval",
  due: "Due today",
  missed: "Missed",
};

/** One schedule: what goes out next, what went out, and the ways to act on it. */
export default function ScheduleScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const schedule = useSchedule(id);
  const leave = () =>
    router.canGoBack() ? router.back() : router.replace("/scheduled");

  if (schedule.isError) {
    return (
      <ErrorState onRetry={() => void schedule.refetch()} onClose={leave} />
    );
  }
  if (!schedule.data) {
    return (
      <FeatureScreen>
        <ActivityIndicator className="mt-16" />
      </FeatureScreen>
    );
  }
  return <ScheduleDetail schedule={schedule.data} onLeave={leave} />;
}

/** Asks again when what was prepared is not the number on the button. */
function confirmCount(count: number, note?: string): Promise<boolean> {
  return new Promise((resolve) =>
    Alert.alert(`Approve ${countOfPayments(count)}?`, note, [
      { text: "Not now", style: "cancel", onPress: () => resolve(false) },
      { text: "Approve", onPress: () => resolve(true) },
    ])
  );
}

function ScheduleDetail({
  schedule,
  onLeave,
}: {
  schedule: Schedule;
  onLeave: () => void;
}) {
  const queryClient = useQueryClient();
  const palette = usePalette();
  const symbolOf = useSymbolOf();
  const { approve, cancel } = useScheduleSigning();
  const { prepareBank, fundBank } = useSendExecutor();
  const { usdc } = useBalances();
  const insets = useSafeAreaInsets();
  const [busy, setBusy] = useState<
    "approve" | "retry" | "cancel" | "bank" | null
  >(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [review, setReview] = useState<{
    order: FiatOrder;
    runId: string;
  } | null>(null);

  const amount = scheduleAmount(schedule, symbolOf);
  const status = scheduleStatus(schedule);
  const active = schedule.status === "active";
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: SCHEDULES_KEY });

  const run = async (
    kind: NonNullable<typeof busy>,
    work: () => Promise<string | null | void>
  ) => {
    setBusy(kind);
    setFailure(null);
    try {
      const problem = await work();
      if (problem) setFailure(problem);
    } catch (error) {
      setFailure(sendRefusal(error) ?? "Something went wrong. Try again.");
    } finally {
      setBusy(null);
      void refresh();
    }
  };

  const toApprove = paymentsToApprove(schedule);

  const approveMore = () =>
    run("approve", async () => {
      const prepared = await apiClient.extendSchedule(schedule.id);
      const count = Math.min(
        prepared.runs.length,
        RUNS_PER_APPROVAL[schedule.repeat]
      );
      const opening = openingFeeOf(prepared.runs);
      const note =
        opening > 0n
          ? `The first one also pays a ${money(opening)} new recipient fee, because ${first} needs a new account for this token.`
          : undefined;
      if ((note || count !== toApprove) && !(await confirmCount(count, note)))
        return null;
      const outcome = await approve(prepared, {
        toAddress: schedule.toAddress ?? "",
        mint: schedule.mint ?? "",
        amountRaw: schedule.amountRaw ?? "0",
        feeRaw: schedule.feeRaw ?? "0",
        openingFeeRaw: opening.toString(),
        count,
      });
      return "reason" in outcome ? outcome.reason : null;
    });

  const retry = (runId: string) =>
    run("retry", () => apiClient.retryScheduledRun(runId));

  const sendDue = (runId: string) =>
    run("bank", async () => {
      const bank = schedule.bank!;
      const prepared = await prepareBank(
        bank.routeId,
        {
          bankCode: bank.bankCode,
          accountNumber: bank.accountNumber,
          accountName: bank.accountName,
          bankName: bank.bankName ?? "Bank",
        },
        bank.amountMinor
      );
      if (prepared.status === "review") {
        setReview({ order: prepared.order, runId });
        return null;
      }
      return prepared.status === "failed"
        ? prepared.reason
        : "Verify your identity to send this much.";
    });

  const confirmCancel = () =>
    Alert.alert(
      "Cancel this schedule?",
      "No more payments go out. Ones already sent stay sent.",
      [
        { text: "Keep it", style: "cancel" },
        {
          text: "Cancel schedule",
          style: "destructive",
          onPress: () =>
            void run("cancel", async () => {
              if (!(await cancel(schedule.id))) {
                return "No more payments go out, but one signed earlier is not voided yet. Try again to finish.";
              }
              onLeave();
            }),
        },
      ]
    );

  if (review && schedule.bank) {
    return (
      <View
        className="flex-1 bg-background"
        style={{ paddingTop: insets.top + 8, paddingBottom: insets.bottom }}
      >
        <BankReview
          order={review.order}
          recipient={{
            bankCode: schedule.bank.bankCode,
            accountNumber: schedule.bank.accountNumber,
            accountName: schedule.bank.accountName,
            bankName: schedule.bank.bankName ?? "Bank",
          }}
          note=""
          balanceMinor={BigInt(Math.floor(usdc * 1_000_000))}
          onBack={() => setReview(null)}
          onConfirm={async () => {
            const start = await fundBank(review.order);
            if (start.status === "sending") {
              // Unheard, the payment stays due and could be sent twice.
              await sendUntilAnswered(() =>
                apiClient.scheduledBankSent(review.runId, review.order.id)
              );
            }
            return start;
          }}
          onSending={() => {
            setReview(null);
            void refresh();
          }}
        />
      </View>
    );
  }

  const action = nextAction(schedule);
  const primary =
    action &&
    {
      send_due: {
        title: "Review today's send",
        onPress: () => "runId" in action && sendDue(action.runId),
        busy: "bank",
      },
      approve_again: {
        title: `Approve ${countOfPayments(toApprove)} again`,
        onPress: approveMore,
        busy: "approve",
      },
      approve_more: {
        title: `Approve ${countOfPayments(toApprove)}`,
        onPress: approveMore,
        busy: "approve",
      },
      retry: {
        title: "Try again",
        onPress: () => "runId" in action && retry(action.runId),
        busy: "retry",
      },
    }[action.kind];

  const opening = openingFeeOf(schedule.runs);
  const upcoming = schedule.runs.filter((r) =>
    ["approved", "sending", "due", "needs_reapproval", "failed"].includes(
      r.status
    )
  );
  const past = schedule.runs
    .filter((r) => ["sent", "missed", "cancelled"].includes(r.status))
    .reverse();
  const first = schedule.recipientLabel.split(" ")[0];
  const wallet =
    schedule.rail === "wallet" &&
    schedule.mint &&
    schedule.decimals !== null &&
    schedule.amountRaw
      ? {
          mint: schedule.mint,
          decimals: schedule.decimals,
          amountRaw: schedule.amountRaw,
          feeRaw: schedule.feeRaw ?? "0",
          symbol: symbolOf(schedule.mint),
        }
      : null;
  const money = (raw: bigint) =>
    wallet ? tokenAmount(raw, wallet.mint, wallet.decimals, wallet.symbol) : "";

  return (
    <FeatureScreen
      footer={
        active || failure ? (
          <View className="gap-3">
            {failure ? (
              <Typography
                weight="500"
                className="text-center text-[14px] text-destructive"
              >
                {failure}
              </Typography>
            ) : null}
            {primary ? (
              <PillButton
                title={primary.title}
                onPress={primary.onPress}
                loading={busy === primary.busy}
                disabled={busy !== null}
              />
            ) : null}
            <PillButton
              title="Cancel schedule"
              tone="quiet"
              onPress={confirmCancel}
              loading={busy === "cancel"}
              disabled={busy !== null}
            />
          </View>
        ) : undefined
      }
    >
      <ScheduleHero
        title={schedule.recipientLabel}
        line={
          schedule.repeat === "once"
            ? `${amount}, once`
            : `${amount} ${repeatPhrase(schedule.repeat).toLowerCase()}`
        }
      />
      {!active || status.attention ? (
        <Typography
          weight="500"
          className={
            active
              ? "mt-1 text-[15px] text-destructive"
              : "mt-1 text-[15px] text-foreground/60"
          }
        >
          {status.text}
        </Typography>
      ) : null}

      <DetailSection title="Payment details">
        {wallet ? (
          <>
            <StackedLine
              label={
                schedule.repeat === "once"
                  ? "You send exactly"
                  : "You send each time"
              }
              value={money(
                BigInt(wallet.amountRaw) +
                  BigInt(wallet.feeRaw) +
                  (schedule.repeat === "once" ? opening : 0n)
              )}
            />
            <StackedLine
              label="Fee (0.5%, at most $5)"
              value={money(BigInt(wallet.feeRaw))}
            />
            {opening > 0n ? (
              <StackedLine
                label={
                  schedule.repeat === "once"
                    ? "New recipient fee"
                    : "New recipient, first time only"
                }
                value={money(opening)}
              />
            ) : null}
            <StackedLine label={`${first} gets exactly`} value={amount} />
          </>
        ) : (
          <>
            <StackedLine label={`${first} gets`} value={amount} />
            <StackedLine label="Rate" value="Set on the day you approve it" />
          </>
        )}
      </DetailSection>

      <DetailSection title="Recipient details">
        <View className="flex-row items-center gap-3 py-2.5">
          <RecipientMark schedule={schedule} />
          <Typography weight="600" className="flex-1 text-[16px] text-ink">
            {schedule.recipientLabel}
          </Typography>
        </View>
        {schedule.bank ? (
          <>
            {schedule.bank.bankName ? (
              <StackedLine label="Bank" value={schedule.bank.bankName} />
            ) : null}
            <StackedLine
              label="Account number"
              value={schedule.bank.accountNumber}
            />
          </>
        ) : schedule.toAddress ? (
          <StackedLine
            label="Address"
            value={`${schedule.toAddress.slice(0, 4)}…${schedule.toAddress.slice(-4)}`}
          />
        ) : null}
      </DetailSection>

      <DetailSection title="Schedule details">
        <StackedLine
          label="Frequency"
          value={
            schedule.repeat === "once" ? "Once" : repeatPhrase(schedule.repeat)
          }
        />
        {active && schedule.nextRunAt ? (
          <StackedLine
            label={
              schedule.bank ? "Next reminder" : "Next payment will be sent on"
            }
            value={whenLabel(schedule.nextRunAt)}
          />
        ) : null}
        {active && wallet && schedule.repeat !== "once" ? (
          <StackedLine
            label="Approved payments left"
            value={String(schedule.approvedLeft)}
            tone={schedule.canApproveMore ? "destructive" : "ink"}
          />
        ) : null}
      </DetailSection>

      {upcoming.length ? (
        <RunList title="Coming up" runs={upcoming} iconColor={palette.ink} />
      ) : null}
      {past.length ? (
        <RunList title="Past payments" runs={past} iconColor={palette.ink} />
      ) : null}
    </FeatureScreen>
  );
}

function RunList({
  title,
  runs,
  iconColor,
}: {
  title: string;
  runs: ScheduledRun[];
  iconColor: string;
}) {
  return (
    <DetailSection title={title}>
      {runs.slice(0, 6).map((r) => (
        <View key={r.id} className="flex-row items-center gap-3 py-2.5">
          <Ionicons
            name={
              r.status === "sent"
                ? "checkmark-circle"
                : r.status === "failed" || r.status === "missed"
                  ? "alert-circle"
                  : "time"
            }
            size={18}
            color={iconColor}
          />
          <Typography weight="500" className="flex-1 text-[15px] text-ink">
            {whenLabel(r.dueAt)}
          </Typography>
          <Typography
            weight="600"
            className={
              r.status === "failed" || r.status === "missed"
                ? "text-[13px] text-destructive"
                : "text-[13px] text-foreground/60"
            }
          >
            {RUN_LABEL[r.status]}
          </Typography>
        </View>
      ))}
    </DetailSection>
  );
}
