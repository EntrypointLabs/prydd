import React, { useRef, useState } from "react";
import { View, useWindowDimensions } from "react-native";
import type { BottomSheetModal } from "@gorhom/bottom-sheet";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Crypto from "expo-crypto";

import { Typography } from "@/components/ui/atoms/Typography";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { Illustration } from "@/components/ui/feature/Illustration";
import { Footnote, PillButton } from "@/components/ui/kit";
import { MonthCalendar, type Day } from "@/components/scheduled/MonthCalendar";
import {
  OptionRow,
  PickerSheet,
  TimeSheet,
  WhenRow,
} from "@/components/scheduled/WhenPickers";
import {
  DetailLine,
  DetailSection,
  ScheduleHero,
  draftAmount,
  tokenAmount,
} from "@/components/scheduled/ScheduleParts";
import { SCHEDULES_KEY, useScheduleSigning } from "@/hooks/useScheduled";
import { apiClient, apiErrorStatus } from "@/utils/apiClient";
import { sendRefusal } from "@/utils/sendRefusal";
import {
  BANK_REMINDER_MINUTES,
  dayLabel,
  deviceTimeZone,
  earliestSlot,
  repeatPhrase,
  REPEATS,
  RUNS_PER_APPROVAL,
  startAt,
  TIME_SLOTS,
  timeLabel,
  whenLabel,
  type Repeat,
  type ScheduleDraft,
  type UnsignedRuns,
} from "@/utils/scheduled";
import { takeDraft } from "@/utils/scheduleDraft";

type Step = "when" | "review" | "done";

function toDay(date: Date): Day {
  return {
    year: date.getFullYear(),
    month: date.getMonth(),
    day: date.getDate(),
  };
}

/**
 * Setting up a schedule once the Send flow has picked who and how much: when
 * the first payment goes and how often, then a review, then one approval.
 */
export default function NewScheduleScreen() {
  const { draft: id } = useLocalSearchParams<{ draft: string }>();
  const [draft] = useState(() => takeDraft(id));
  if (!draft) return <Redirect href="/scheduled" />;
  return <NewSchedule draft={draft} />;
}

function NewSchedule({ draft }: { draft: ScheduleDraft }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { approve, cancel } = useScheduleSigning();
  const bank = draft.rail === "bank";

  const [now] = useState(() => new Date());
  const earliest = earliestSlot(now);
  const [day, setDay] = useState<Day>(() => toDay(earliest));
  const [minutes, setMinutes] = useState(() =>
    bank
      ? BANK_REMINDER_MINUTES
      : earliest.getHours() * 60 + earliest.getMinutes()
  );
  const [repeat, setRepeat] = useState<Repeat>("monthly");
  const [step, setStep] = useState<Step>("when");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const prepared = useRef<{ key: string; runs: UnsignedRuns } | null>(null);
  const asked = useRef<{ key: string; id: string } | null>(null);
  const dateSheet = useRef<BottomSheetModal>(null);
  const repeatSheet = useRef<BottomSheetModal>(null);
  const timeSheet = useRef<BottomSheetModal>(null);

  const today = toDay(now);
  const isToday =
    day.year === today.year &&
    day.month === today.month &&
    day.day === today.day;
  const earliestMinutes = isToday
    ? earliest.getDate() === now.getDate()
      ? earliest.getHours() * 60 + earliest.getMinutes()
      : 24 * 60
    : 0;
  const slots = TIME_SLOTS.filter((slot) => slot >= earliestMinutes);
  // A bank payment is asked for on the morning of its date, so today is only
  // open while that morning has not passed.
  const firstDay =
    bank && now.getHours() * 60 + now.getMinutes() >= BANK_REMINDER_MINUTES
      ? toDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1))
      : slots.length || bank
        ? today
        : toDay(earliest);
  const latest = toDay(
    new Date(now.getFullYear() + 1, now.getMonth(), now.getDate())
  );
  const chosenDay =
    day.year * 400 + day.month * 32 + day.day <
    firstDay.year * 400 + firstDay.month * 32 + firstDay.day
      ? firstDay
      : day;
  const chosenMinutes = bank
    ? BANK_REMINDER_MINUTES
    : slots.includes(minutes)
      ? minutes
      : (slots[0] ?? minutes);
  const start = startAt(
    chosenDay.year,
    chosenDay.month,
    chosenDay.day,
    chosenMinutes
  );

  const fee = useQuery({
    queryKey: [
      "scheduled-fee",
      draft.rail === "wallet" ? draft.mint : "",
      draft.rail === "wallet" ? draft.amountRaw : "",
      draft.rail === "wallet" ? draft.toAddress : "",
    ],
    queryFn: () =>
      draft.rail === "wallet"
        ? apiClient.scheduledTransferFee(
            draft.mint,
            draft.amountRaw,
            draft.toAddress
          )
        : Promise.resolve({ feeRaw: 0n, openingFeeRaw: 0n }),
    enabled: draft.rail === "wallet",
  });

  const amount = draftAmount(draft);
  const name =
    draft.rail === "wallet" ? draft.recipientLabel : draft.accountName;

  const confirm = async () => {
    setBusy(true);
    setFailure(null);
    try {
      if (draft.rail === "bank") {
        const key = `${repeat} ${start.toISOString()}`;
        // The last try may have been saved without the phone hearing so. The
        // same id finds it again; a changed date has to replace it.
        if (asked.current && asked.current.key !== key) {
          await cancel(asked.current.id).catch((error) => {
            if (apiErrorStatus(error) !== 404) throw error;
          });
          asked.current = null;
        }
        asked.current ??= { key, id: Crypto.randomUUID() };
        await apiClient.createBankSchedule({
          id: asked.current.id,
          recipientLabel: draft.accountName,
          routeId: draft.routeId,
          bankCode: draft.bankCode,
          accountNumber: draft.accountNumber,
          accountName: draft.accountName,
          bankName: draft.bankName,
          logoKey: draft.logoKey,
          amountMinor: draft.amountMinor,
          currency: "NGN",
          repeat,
          startsAt: start.toISOString(),
          timeZone: deviceTimeZone(),
        });
      } else {
        if (fee.data === undefined) return;
        const startsAt = start.toISOString();
        const key = `${repeat} ${startsAt}`;
        // The last try may have been approved without the phone hearing so.
        // Approving the same one again is safe; setting up a second is not.
        if (prepared.current && prepared.current.key !== key) {
          await cancel(prepared.current.runs.scheduleId);
          prepared.current = null;
        }
        prepared.current ??= {
          key,
          runs: await apiClient.createWalletSchedule({
            toAddress: draft.toAddress,
            recipientLabel: draft.recipientLabel,
            mint: draft.mint,
            amountRaw: draft.amountRaw,
            repeat,
            startsAt,
            timeZone: deviceTimeZone(),
            openingFeeRaw: fee.data.openingFeeRaw.toString(),
          }),
        };
        const outcome = await approve(prepared.current.runs, {
          toAddress: draft.toAddress,
          mint: draft.mint,
          amountRaw: draft.amountRaw,
          feeRaw: fee.data.feeRaw.toString(),
          openingFeeRaw: fee.data.openingFeeRaw.toString(),
          count: RUNS_PER_APPROVAL[repeat],
        });
        if (outcome.status === "cancelled") return;
        if (outcome.status !== "approved") {
          if (outcome.status === "failed") {
            prepared.current = null;
            void fee.refetch();
          }
          setFailure(outcome.reason);
          return;
        }
      }
      void queryClient.invalidateQueries({ queryKey: SCHEDULES_KEY });
      setStep("done");
    } catch (error) {
      setFailure(
        sendRefusal(error) ??
          (prepared.current || asked.current
            ? "Something went wrong. Try again."
            : "Something went wrong. Nothing has been scheduled.")
      );
    } finally {
      setBusy(false);
    }
  };

  if (step === "done") {
    return (
      <Done
        name={name}
        amount={amount}
        bank={bank}
        start={start}
        repeat={repeat}
        onDone={() => router.dismissTo("/scheduled")}
      />
    );
  }

  if (step === "review") {
    const fees = fee.data;
    const once = repeat === "once";
    const inToken = (raw: bigint) =>
      draft.rail === "wallet"
        ? tokenAmount(raw, draft.mint, draft.decimals, draft.symbol)
        : "";
    const problem =
      failure ??
      (fee.isError
        ? (sendRefusal(fee.error) ??
          "We could not get the fee. Check your connection and try again.")
        : null);
    const first = name.split(" ")[0];
    const toWhen = () => setStep("when");
    const repeats = repeat === "once" ? "Never" : repeatPhrase(repeat);
    return (
      <FeatureScreen
        onBack={toWhen}
        footer={
          <View className="gap-3">
            {problem ? (
              <Typography
                weight="500"
                className="text-center text-[14px] text-destructive"
              >
                {problem}
              </Typography>
            ) : null}
            <PillButton
              title="Schedule payment"
              onPress={confirm}
              loading={busy}
              disabled={!bank && fees === undefined}
            />
          </View>
        }
      >
        <Typography
          accessibilityRole="header"
          weight="700"
          className="text-[30px] leading-[36px] tracking-[-0.6px] text-ink"
        >
          Confirm and schedule
        </Typography>

        {draft.rail === "wallet" ? (
          <DetailSection title="Payment">
            <DetailLine
              label={once ? "You send" : "You send each time"}
              value={
                fees
                  ? inToken(
                      BigInt(draft.amountRaw) +
                        fees.feeRaw +
                        (once ? fees.openingFeeRaw : 0n)
                    )
                  : "…"
              }
              strong
            />
            <DetailLine
              label="Fee (0.5%, at most $5)"
              value={fees ? inToken(fees.feeRaw) : "…"}
            />
            {fees && fees.openingFeeRaw > 0n ? (
              <DetailLine
                label={
                  once ? "New recipient fee" : "New recipient, first time only"
                }
                value={inToken(fees.openingFeeRaw)}
              />
            ) : null}
            <DetailLine label={`${first} gets exactly`} value={amount} />
          </DetailSection>
        ) : (
          <DetailSection title="Payment">
            <DetailLine label={`${first} gets`} value={amount} strong />
            <DetailLine label="Rate" value="Set on the day" />
          </DetailSection>
        )}

        <DetailSection title="Recipient">
          <DetailLine label="Name" value={name} />
          {draft.rail === "wallet" ? (
            <DetailLine
              label="Address"
              value={`${draft.toAddress.slice(0, 4)}…${draft.toAddress.slice(-4)}`}
            />
          ) : (
            <>
              <DetailLine label="Bank" value={draft.bankName} />
              <DetailLine label="Account number" value={draft.accountNumber} />
            </>
          )}
        </DetailSection>

        <DetailSection title="Schedule" onChange={toWhen}>
          <DetailLine
            label={
              bank
                ? "First reminder"
                : repeat === "once"
                  ? "Sending on"
                  : "First payment"
            }
            value={whenLabel(start)}
          />
          <DetailLine label="Repeats" value={repeats} />
          {!bank && repeat !== "once" ? (
            <DetailLine
              label="This approval covers"
              value={`Next ${RUNS_PER_APPROVAL[repeat]} payments`}
            />
          ) : null}
        </DetailSection>

        <View className="mt-6">
          <Footnote>
            {bank
              ? "On each date we remind you at 8:00 AM. Approve it that day and it goes at that day's rate."
              : `${first} gets exactly ${amount} each time. Keep enough in your balance before each date.`}
          </Footnote>
        </View>
      </FeatureScreen>
    );
  }

  const pickDay = (picked: Day) => {
    setDay(picked);
    dateSheet.current?.dismiss();
  };
  const pickRepeat = (picked: Repeat) => {
    setRepeat(picked);
    repeatSheet.current?.dismiss();
  };
  const pickTime = (picked: number) => {
    setMinutes(picked);
    timeSheet.current?.dismiss();
  };
  const startDay = new Date(chosenDay.year, chosenDay.month, chosenDay.day);

  return (
    <FeatureScreen
      footer={<PillButton title="Continue" onPress={() => setStep("review")} />}
    >
      <ScheduleHero title="Schedule payment" line={`${amount} to ${name}`} />

      <View className="mt-7 gap-2">
        <WhenRow
          label={repeat === "once" ? "Date" : "First payment"}
          value={dayLabel(startDay)}
          onPress={() => dateSheet.current?.present()}
        />
        <WhenRow
          label="Repeat"
          value={REPEATS.find((option) => option.value === repeat)?.label ?? ""}
          onPress={() => repeatSheet.current?.present()}
        />
        {bank ? null : (
          <WhenRow
            label="Time"
            value={timeLabel(chosenMinutes)}
            onPress={() => timeSheet.current?.present()}
          />
        )}
      </View>

      {bank ? (
        <View className="mt-4">
          <Footnote>
            {
              "On each date we remind you at 8:00 AM to approve it at that day's rate."
            }
          </Footnote>
        </View>
      ) : null}

      <PickerSheet
        ref={dateSheet}
        title={repeat === "once" ? "Date" : "First payment"}
      >
        <MonthCalendar
          selected={chosenDay}
          earliest={firstDay}
          latest={latest}
          repeat={repeat}
          onSelect={pickDay}
        />
      </PickerSheet>

      <PickerSheet ref={repeatSheet} title="Repeat">
        {REPEATS.map((option) => (
          <OptionRow
            key={option.value}
            label={option.label}
            detail={repeatDetail(option.value, startDay)}
            selected={repeat === option.value}
            onPress={() => pickRepeat(option.value)}
          />
        ))}
      </PickerSheet>

      {bank ? null : (
        <TimeSheet
          ref={timeSheet}
          slots={slots.length ? slots : TIME_SLOTS}
          selected={chosenMinutes}
          label={timeLabel}
          onSelect={pickTime}
        />
      )}
    </FeatureScreen>
  );
}

function repeatDetail(repeat: Repeat, start: Date): string {
  const date = start.getDate();
  switch (repeat) {
    case "once":
      return "Just this payment";
    case "daily":
      return "Every day";
    case "weekly":
      return `Every ${start.toLocaleDateString(undefined, { weekday: "long" })}`;
    case "monthly":
      return date > 28
        ? `On the ${date}${ordinalSuffix(date)}, or the last day of shorter months`
        : `On the ${date}${ordinalSuffix(date)} of each month`;
  }
}

function ordinalSuffix(n: number): string {
  if (n % 100 >= 11 && n % 100 <= 13) return "th";
  return ["th", "st", "nd", "rd"][n % 10] ?? "th";
}

function Done({
  name,
  amount,
  bank,
  start,
  repeat,
  onDone,
}: {
  name: string;
  amount: string;
  bank: boolean;
  start: Date;
  repeat: Repeat;
  onDone: () => void;
}) {
  const { width } = useWindowDimensions();
  return (
    <FeatureScreen
      leave="close"
      onBack={onDone}
      footer={<PillButton title="Done" onPress={onDone} />}
    >
      <View className="items-center pt-6">
        <Illustration name="calendar" size={Math.min(width - 80, 260)} />
        <Typography
          accessibilityRole="header"
          weight="700"
          className="mt-6 text-center text-[30px] leading-[36px] tracking-[-0.8px] text-ink"
        >
          Payment scheduled
        </Typography>
        <Typography
          weight="500"
          className="mt-3 text-center text-[15px] leading-[22px] text-foreground/60"
        >
          {bank
            ? `We'll remind you on ${whenLabel(start).split(",")[0]} to send ${amount} to ${name}.`
            : `${amount} goes to ${name} on ${whenLabel(start)}${repeat === "once" ? "" : `, then ${repeatPhrase(repeat).toLowerCase()}`}. Keep enough in your balance before each date.`}
        </Typography>
      </View>
    </FeatureScreen>
  );
}
