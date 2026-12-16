import React from "react";
import { View } from "react-native";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { TokenMark } from "@/components/ui/atoms/TokenMark";
import { Illustration } from "@/components/ui/feature/Illustration";
import { BankLogo } from "@/components/ui/organisms/send/BankLogo";
import { DISPLAY } from "@/components/ui/organisms/send/BankSheetParts";
import { Typography } from "@/components/ui/atoms/Typography";
import { useBalances } from "@/hooks/useBalances";
import { getUsdcMint } from "@/utils/cluster";
import { displayMoney, usdcAsDollars } from "@/utils/display-money";
import { formatRawAmountShort, WRAPPED_SOL_MINT } from "@/utils/swap";
import {
  dayLabel,
  repeatPhrase,
  type Schedule,
  type ScheduleDraft,
} from "@/utils/scheduled";

/** A token amount as Prydd shows money: dollars for USDC, symbol otherwise. */
export function tokenAmount(
  raw: string | bigint,
  mint: string,
  decimals: number,
  symbol: string
): string {
  if (mint === getUsdcMint()) return usdcAsDollars(raw, "nearest");
  return `${formatRawAmountShort(String(raw), decimals)} ${symbol}`;
}

export function useSymbolOf() {
  const { tokens } = useBalances();
  return (mint: string) =>
    mint === WRAPPED_SOL_MINT
      ? "SOL"
      : (tokens?.find((t) => t.mint === mint)?.symbol ?? "tokens");
}

export function scheduleAmount(
  schedule: Schedule,
  symbolOf: (mint: string) => string
): string {
  if (schedule.bank) return displayMoney("NGN", schedule.bank.amountMinor);
  return tokenAmount(
    schedule.amountRaw ?? "0",
    schedule.mint ?? "",
    schedule.decimals ?? 6,
    symbolOf(schedule.mint ?? "")
  );
}

export function draftAmount(draft: ScheduleDraft): string {
  if (draft.rail === "bank") return displayMoney("NGN", draft.amountMinor);
  return tokenAmount(draft.amountRaw, draft.mint, draft.decimals, draft.symbol);
}

/** The line under a schedule's name: how often, then what happens next. */
export function scheduleStatus(schedule: Schedule): {
  text: string;
  attention: boolean;
} {
  const failed = schedule.runs.find((r) => r.status === "failed");
  const due = schedule.runs.find((r) => r.status === "due");
  if (schedule.needsReapproval)
    return { text: "Approve again to keep it going", attention: true };
  if (due) return { text: "Due today. Tap to send", attention: true };
  if (failed) return { text: "A payment did not go out", attention: true };
  const next = schedule.nextRunAt
    ? `Next ${dayLabel(schedule.nextRunAt)}`
    : "Nothing left to send";
  return {
    text:
      schedule.repeat === "once"
        ? next
        : `${repeatPhrase(schedule.repeat)} · ${next}`,
    attention: false,
  };
}

/**
 * One line of the Scheduled transfers page, as Wise lists them: who, a line
 * about when, then the amount over where it lands.
 */
export function ScheduleRow({
  schedule,
  amount,
  detail,
  attention = false,
  onPress,
}: {
  schedule: Schedule;
  amount: string;
  detail: string;
  attention?: boolean;
  onPress: () => void;
}) {
  return (
    <HapticPressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${schedule.recipientLabel}, ${amount}, ${detail}`}
      className="flex-row items-center gap-3.5 py-3"
    >
      <RecipientMark schedule={schedule} />
      <View className="flex-1">
        <Typography
          weight="600"
          numberOfLines={1}
          className="text-[16px] text-ink"
        >
          {schedule.recipientLabel}
        </Typography>
        <Typography
          weight="500"
          numberOfLines={1}
          className={
            attention
              ? "mt-0.5 text-[13px] text-destructive"
              : "mt-0.5 text-[13px] text-foreground/60"
          }
        >
          {detail}
        </Typography>
      </View>
      <View className="items-end">
        <Typography weight="600" className="text-[16px] tabular-nums text-ink">
          {amount}
        </Typography>
        <Typography
          weight="500"
          className="mt-0.5 text-[13px] text-foreground/60"
        >
          {schedule.bank ? (schedule.bank.bankName ?? "To bank") : "To wallet"}
        </Typography>
      </View>
    </HapticPressable>
  );
}

/** A label and its value on one line, as review sheets list details. */
export function DetailLine({
  label,
  value,
  strong = false,
}: {
  label: string;
  value: string;
  strong?: boolean;
}) {
  return (
    <View className="flex-row items-center justify-between gap-4 py-2.5">
      <Typography weight="500" className="text-[14px] text-foreground/55">
        {label}
      </Typography>
      <Typography
        weight={strong ? "700" : "600"}
        numberOfLines={1}
        className="shrink text-right text-[14px] tabular-nums text-ink"
      >
        {value}
      </Typography>
    </View>
  );
}

/** A Wise-style block: a titled rule, an optional Change link, then its lines. */
export function DetailSection({
  title,
  onChange,
  children,
}: {
  title: string;
  onChange?: () => void;
  children: React.ReactNode;
}) {
  return (
    <View className="mt-7">
      <View className="flex-row items-center justify-between border-b border-foreground/10 pb-2.5">
        <Typography weight="600" className="text-[15px] text-ink">
          {title}
        </Typography>
        {onChange ? (
          <HapticPressable
            onPress={onChange}
            accessibilityRole="button"
            accessibilityLabel={`Change ${title.toLowerCase()}`}
            hitSlop={12}
          >
            <Typography weight="600" className="text-[15px] text-ink underline">
              Change
            </Typography>
          </HapticPressable>
        ) : null}
      </View>
      <View className="pt-1">{children}</View>
    </View>
  );
}

/** A label over its value, as Wise lays out a transfer's own page. */
export function StackedLine({
  label,
  value,
  tone = "ink",
}: {
  label: string;
  value: string;
  tone?: "ink" | "destructive";
}) {
  return (
    <View className="py-2.5">
      <Typography weight="500" className="text-[14px] text-foreground/60">
        {label}
      </Typography>
      <Typography
        weight="600"
        className={
          tone === "destructive"
            ? "mt-0.5 text-[16px] tabular-nums text-destructive"
            : "mt-0.5 text-[16px] tabular-nums text-ink"
        }
      >
        {value}
      </Typography>
    </View>
  );
}

/** Where the money lands: the bank's own logo, or the token being sent. */
export function RecipientMark({ schedule }: { schedule: Schedule }) {
  const symbolOf = useSymbolOf();
  const mint = schedule.mint ?? "";
  // BankLogo's lg is size-12, 42pt at this app's rem; the token matches it.
  return schedule.bank ? (
    <BankLogo
      name={schedule.bank.bankName ?? schedule.bank.accountName}
      logoKey={schedule.bank.logoKey}
      size="lg"
    />
  ) : (
    <TokenMark mint={mint} label={symbolOf(mint)} size={42} />
  );
}

/**
 * The page's opening card, as Naira limits opens: a display headline, one
 * line under it, and the calendar art tucked into the corner.
 */
export function ScheduleHero({ title, line }: { title: string; line: string }) {
  return (
    <View className="overflow-hidden rounded-[28px] bg-muted px-6 pb-5 pt-7">
      <Typography
        accessibilityRole="header"
        numberOfLines={2}
        className="max-w-[210px] text-[32px] uppercase leading-[32px] tracking-[-1px] text-ink"
        style={DISPLAY}
      >
        {title}
      </Typography>
      <Typography
        weight="500"
        className="mt-2 max-w-[200px] text-[14px] leading-[20px] text-foreground/60"
      >
        {line}
      </Typography>
      <View className="absolute -bottom-3 -right-3">
        <Illustration name="calendar" size={140} />
      </View>
      <View className="h-12" />
    </View>
  );
}
