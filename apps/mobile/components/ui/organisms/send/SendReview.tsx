import React, { useEffect, useState } from "react";
import { BackHandler, Switch, View } from "react-native";
import Animated, {
  Easing,
  FadeIn,
  FadeInRight,
  FadeOut,
  ReduceMotion,
  useReducedMotion,
} from "react-native-reanimated";
import { Ionicons } from "@expo/vector-icons";
import { TokenMark } from "@/components/ui/atoms/TokenMark";
import { Typography } from "@/components/ui/atoms/Typography";
import { Footnote, PillButton } from "@/components/ui/kit";
import { Keypad } from "@/components/ui/molecules";
import { usePalette } from "@/hooks/usePalette";
import type { SendStart } from "@/hooks/useSendExecutor";
import { useSingleFlight } from "@/hooks/useSingleFlight";
import { cn } from "@/utils/cn";
import { formatAmount } from "@/utils/helper";
import {
  addressParts,
  pressAmountKey,
  type RecipientHistory,
} from "@/utils/sendCheck";
import { toRawAmount, type SwapToken } from "@/utils/swap";
import { waitLabel } from "@/utils/timeLock";
import { BankHeading, BankSheetFooter, BankSheetTop } from "./BankSheetParts";

const ARRIVE_MS = 240;

export interface SendReviewDetails {
  /** As typed on the keypad: plain digits, no grouping. */
  amount: string;
  token: SwapToken;
  /** The amount in dollars, when the token is not dollars already. */
  worth?: string;
  recipient: string;
  name?: string;
  history: RecipientHistory;
  /** Ask for the amount again before sending. */
  retype: boolean;
  fee?: { charged: string; theyGet: string };
  /** A wait before it goes out: the time lock's, or one offered. */
  wait?: { seconds: number; required: boolean };
  send: (waitSeconds: number | null) => Promise<SendStart>;
}

/**
 * The last look before a send that deserves one. What is on it is what cannot
 * be taken back: how much, and the whole address it goes to.
 */
export function SendReview({
  onBack,
  onChangeRecipient,
  onSending,
  ...details
}: SendReviewDetails & {
  onBack: () => void;
  onChangeRecipient: () => void;
  onSending: () => void;
}) {
  const reduceMotion = useReducedMotion();
  const [retyping, setRetyping] = useState(false);
  const [typed, setTyped] = useState("");
  const [choseToWait, setChoseToWait] = useState(false);
  const waiting = details.wait?.required || choseToWait;
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const back = () => {
    if (busy) return;
    setFailure(null);
    if (!retyping) return onBack();
    setTyped("");
    setRetyping(false);
  };

  useEffect(() => {
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => {
        back();
        return true;
      }
    );
    return () => subscription.remove();
  });

  const singleFlight = useSingleFlight();
  const confirm = () =>
    singleFlight(async () => {
      setBusy(true);
      setFailure(null);
      let start: SendStart;
      try {
        start = await details.send(
          waiting && details.wait ? details.wait.seconds : null
        );
      } catch {
        start = {
          status: "failed",
          reason: "Something went wrong. Nothing has been sent.",
        };
      }
      // Left busy on the way out so the button does not flash back while the
      // sheet closes.
      if (start.status === "sending") return onSending();
      setBusy(false);
      if (start.status === "failed") setFailure(start.reason);
    });

  const arrive = reduceMotion
    ? FadeIn.duration(ARRIVE_MS).reduceMotion(ReduceMotion.Never)
    : FadeInRight.duration(ARRIVE_MS).easing(Easing.out(Easing.cubic));

  return (
    <Animated.View
      entering={arrive}
      exiting={FadeOut.duration(150)}
      className="absolute inset-0"
    >
      <BankSheetTop leave="back" onPress={back} disabled={busy} />
      <Animated.View
        key={retyping ? "retype" : "review"}
        entering={retyping ? arrive : undefined}
        className="flex-1"
      >
        {retyping ? (
          <Retype
            {...details}
            typed={typed}
            onKey={(key) => {
              if (busy) return;
              setFailure(null);
              setTyped((prev) =>
                pressAmountKey(prev, key, details.token.decimals)
              );
            }}
          />
        ) : details.history.resembles ? (
          <Lookalike
            {...details}
            resembles={details.history.resembles}
            waiting={waiting}
            onWaitingChange={setChoseToWait}
          />
        ) : (
          <Details
            {...details}
            waiting={waiting}
            onWaitingChange={setChoseToWait}
          />
        )}
        <BankSheetFooter>
          {failure ? (
            <Footnote tone="error" className="pb-3 text-center">
              {failure}
            </Footnote>
          ) : null}
          {details.history.resembles && !retyping ? (
            <View className="flex-row gap-3">
              <PillButton
                title="Send anyway"
                tone="quiet"
                className="flex-1 px-3"
                onPress={() => setRetyping(true)}
              />
              <PillButton
                title="Change address"
                className="flex-1 px-3"
                onPress={onChangeRecipient}
              />
            </View>
          ) : details.retype && !retyping ? (
            <PillButton title="Continue" onPress={() => setRetyping(true)} />
          ) : (
            <PillButton
              title={
                waiting && details.wait
                  ? `Send in ${waitLabel(details.wait.seconds)}`
                  : `Send ${amountLabel(details)}`
              }
              disabled={retyping && !sameAmount(typed, details)}
              loading={busy}
              onPress={() => void confirm()}
            />
          )}
        </BankSheetFooter>
      </Animated.View>
    </Animated.View>
  );
}

/** Compared in the token's smallest unit, where 1.5 and 1.50 are the same. */
function sameAmount(
  typed: string,
  { amount, token }: Pick<SendReviewDetails, "amount" | "token">
): boolean {
  return (
    toRawAmount(typed, token.decimals) === toRawAmount(amount, token.decimals)
  );
}

function amountLabel({
  amount,
  token,
}: Pick<SendReviewDetails, "amount" | "token">): string {
  return `${grouped(amount, token.decimals)} ${token.symbol}`;
}

function grouped(amount: string, decimals: number): string {
  return formatAmount({
    amount,
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  });
}

interface WaitChoice {
  waiting: boolean;
  onWaitingChange: (waiting: boolean) => void;
}

function Details({
  waiting,
  onWaitingChange,
  ...details
}: SendReviewDetails & WaitChoice) {
  const { token, worth, recipient, name, history, fee, wait } = details;
  const amount = amountLabel(details);
  return (
    <View className="flex-1 px-5">
      <View className="flex-1 items-center justify-center">
        <TokenMark
          mint={token.mint}
          label={token.symbol}
          iconUrl={token.iconUrl}
          size={48}
        />
        <Typography
          weight="700"
          accessibilityRole="header"
          accessibilityLabel={`You are sending ${amount}`}
          numberOfLines={1}
          className={cn(
            "mt-4 tracking-tight text-foreground",
            amount.length > 14
              ? "text-[30px] leading-[38px]"
              : "text-[44px] leading-[52px]"
          )}
        >
          {amount}
        </Typography>
        {worth ? (
          <Typography
            weight="500"
            className="mt-1 text-[16px] text-foreground/60"
          >
            {worth}
          </Typography>
        ) : null}
      </View>

      <View className="gap-4 rounded-3xl bg-foreground/[0.04] p-5">
        <FullAddress label={name ? `To ${name}` : "To"} address={recipient} />
        <FeeLine fee={waiting ? undefined : fee} />
      </View>

      <WaitRow
        wait={wait}
        waiting={waiting}
        onWaitingChange={onWaitingChange}
      />

      <View className="mt-4 flex-row items-start gap-2.5 px-2">
        <View className="pt-0.5">
          <CautionMark size={16} />
        </View>
        <Typography
          weight="500"
          className="flex-1 text-[14px] leading-5 text-foreground/70"
        >
          {[
            history.paidBefore === false &&
              "You haven't sent to this address before.",
            waiting
              ? "Once it goes out, it can't be undone."
              : "Sends can't be undone.",
          ]
            .filter(Boolean)
            .join(" ")}
        </Typography>
      </View>
    </View>
  );
}

/** Here the address is the news, so it takes the place of the amount. */
function Lookalike({
  recipient,
  resembles,
  fee,
  wait,
  waiting,
  onWaitingChange,
}: SendReviewDetails & WaitChoice & { resembles: string }) {
  return (
    <View className="flex-1">
      <View className="px-5 pb-4 pt-2">
        <CautionMark size={40} />
      </View>
      <BankHeading
        title="Not the address you use"
        subtitle="Only the start and end match. Scammers make addresses like this to be paid by mistake."
      />
      <View className="mx-5 mt-6 gap-4 rounded-3xl bg-foreground/[0.04] p-5">
        <FullAddress
          label="You're sending to"
          address={recipient}
          other={resembles}
        />
        <FullAddress
          label="The one you use"
          address={resembles}
          other={recipient}
        />
        <FeeLine fee={waiting ? undefined : fee} />
      </View>
      <View className="px-5">
        <WaitRow
          wait={wait}
          waiting={waiting}
          onWaitingChange={onWaitingChange}
        />
      </View>
    </View>
  );
}

function WaitRow({
  wait,
  waiting,
  onWaitingChange,
}: Pick<SendReviewDetails, "wait"> & WaitChoice) {
  const palette = usePalette();
  if (!wait) return null;
  return (
    <View className="mt-3 flex-row items-center gap-3 rounded-3xl bg-foreground/[0.04] px-5 py-4">
      <View className="flex-1">
        <Typography weight="600" className="text-[15px] text-foreground">
          {wait.required
            ? `Your time lock holds this ${waitLabel(wait.seconds)}`
            : `Wait ${waitLabel(wait.seconds)} first`}
        </Typography>
        <Typography
          weight="500"
          className="mt-0.5 text-[13px] text-foreground/60"
        >
          You can cancel any time before it goes.
        </Typography>
      </View>
      {wait.required ? null : (
        <Switch
          accessibilityLabel={`Wait ${waitLabel(wait.seconds)} before sending`}
          value={waiting}
          onValueChange={onWaitingChange}
          trackColor={{ true: palette.ink, false: palette.fg(0.15) }}
          // The knob has to stand off an ink track in either theme.
          thumbColor={palette.dark && waiting ? "#000000" : "#FFFFFF"}
          ios_backgroundColor={palette.fg(0.15)}
        />
      )}
    </View>
  );
}

function FeeLine({ fee }: Pick<SendReviewDetails, "fee">) {
  if (!fee) return null;
  return (
    <Typography weight="500" className="text-[14px] text-foreground/60">
      {`They get ${fee.theyGet} after the ${fee.charged} new recipient fee.`}
    </Typography>
  );
}

function CautionMark({ size }: { size: number }) {
  const palette = usePalette();
  return <Ionicons name="warning" size={size} color={palette.warning} />;
}

/**
 * Every character of an address, never shortened. The part worth reading is
 * in full ink: the ends, or against another address, where they differ.
 */
function FullAddress({
  label,
  address,
  other,
}: {
  label: string;
  address: string;
  other?: string;
}) {
  const [head, middle, tail] = addressParts(address, other);
  const ends = other ? "text-foreground/45" : "text-foreground";
  const between = other ? "text-foreground" : "text-foreground/60";
  return (
    <View accessible accessibilityLabel={`${label}: ${address}`}>
      <Typography weight="500" className="text-[13px] text-foreground/60">
        {label}
      </Typography>
      <Typography
        weight="600"
        className="mt-1 text-[16px] leading-6 tracking-wide"
      >
        <Typography weight={other ? "500" : "700"} className={ends}>
          {head}
        </Typography>
        <Typography weight={other ? "700" : "500"} className={between}>
          {middle}
        </Typography>
        <Typography weight={other ? "500" : "700"} className={ends}>
          {tail}
        </Typography>
      </Typography>
    </View>
  );
}

function Retype({
  typed,
  onKey,
  ...details
}: SendReviewDetails & { typed: string; onKey: (key: string) => void }) {
  const { amount, token } = details;
  const wrong = typed.length >= amount.length && !sameAmount(typed, details);
  const shown = typed.endsWith(".")
    ? `${grouped(typed.slice(0, -1), token.decimals)}.`
    : typed || "0";
  return (
    <View className="flex-1">
      <BankHeading
        title="Type the amount again"
        subtitle={`To send ${amountLabel(details)}, enter it once more.`}
      />
      <View className="flex-1 items-center justify-center px-5">
        <Typography
          weight="700"
          numberOfLines={1}
          accessibilityLabel={`Typed ${shown} ${token.symbol}`}
          className={cn(
            "tracking-tight",
            shown.length > 10
              ? "text-[36px] leading-[44px]"
              : "text-[56px] leading-[66px]",
            typed ? "text-foreground" : "text-foreground/20"
          )}
        >
          {shown}
        </Typography>
        <View className="mt-2 h-5">
          {wrong ? (
            <Animated.View entering={FadeIn.duration(200)}>
              <Footnote tone="error">
                That isn&apos;t the amount you entered.
              </Footnote>
            </Animated.View>
          ) : null}
        </View>
      </View>
      <View className="px-4">
        <Keypad onKeyPress={onKey} />
      </View>
    </View>
  );
}
