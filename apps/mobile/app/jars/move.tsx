import React, { useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import { Typography } from "@/components/ui/atoms/Typography";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { PillButton } from "@/components/ui/kit";
import { Keypad } from "@/components/ui/molecules";
import { JarArt } from "@/components/jars/JarArt";
import { useExecuteEarn } from "@/hooks/useExecuteEarn";
import { useJar } from "@/hooks/useJars";
import { usePalette } from "@/hooks/usePalette";
import { formatMoney } from "@/utils/balances";
import { earnDepositLimit } from "@/utils/earn";
import {
  earlyBreakEstimate,
  formatKeepUntil,
  jarWithdrawal,
  minorToDollars,
  type JarDetail,
} from "@/utils/jars";
import { showToast } from "@/utils/toast";

const JAR_TOAST = "jar";

/** Adds money to a Jar from Cash, or moves it back. */
export default function JarMoveScreen() {
  const { id, direction } = useLocalSearchParams<{
    id: string;
    direction: "in" | "out";
  }>();
  const { data: jar } = useJar(id);
  if (!jar)
    return (
      <FeatureScreen>
        <ActivityIndicator className="mt-24" />
      </FeatureScreen>
    );
  return <JarMove jar={jar} out={direction === "out"} />;
}

function JarMove({ jar, out }: { jar: JarDetail; out: boolean }) {
  const router = useRouter();
  const palette = usePalette();
  const execution = useExecuteEarn();
  const [input, setInput] = useState("");
  const [message, setMessage] = useState<string | null>(null);

  const limit = out
    ? (minorToDollars(jar.availableMinor) ?? 0)
    : earnDepositLimit(jar.depositableMinor);
  const amount = Number(input || "0");
  const taking = out ? jarWithdrawal(amount, jar.availableMinor ?? "0") : null;
  const all = !!taking?.all;
  const breaking = !!taking && jar.kept && taking.minor > 0n;
  const charge = breaking ? earlyBreakEstimate(taking.minor, jar) : null;
  const chargeDollars = charge ? Number(charge.estimate) / 1e6 : 0;
  const over = taking ? taking.over : amount > limit;
  const canMove =
    execution.ready &&
    (execution.hasPending ||
      (execution.configured &&
        amount > 0 &&
        !over &&
        (out ? jar.withdrawalsOpen : jar.depositsOpen) &&
        (!charge || chargeDollars < amount)));

  // Why the button cannot be pressed, when nothing else on screen says so.
  const blocked = execution.hasPending
    ? null
    : !execution.configured || !(out ? jar.withdrawalsOpen : jar.depositsOpen)
      ? "Not available right now. Try again later."
      : charge && chargeDollars >= amount
        ? "That is less than the early charge. Choose a larger amount."
        : null;

  const press = (key: string) => {
    setMessage(null);
    setInput((current) => {
      if (key === "backspace") return current.slice(0, -1);
      if (key === ".")
        return current.includes(".") ? current : `${current || "0"}.`;
      const next = current === "0" ? key : current + key;
      const [, cents] = next.split(".");
      return cents && cents.length > 2 ? current : next;
    });
  };

  const submit = async () => {
    setMessage(null);
    let submitted = false;
    const result = await execution.execute(
      "jupiter",
      out ? "redeem" : "deposit",
      all ? limit : amount,
      all,
      undefined,
      () => {
        submitted = true;
        showToast(
          out ? "Moving to Cash" : "Adding to jar",
          <ActivityIndicator size="small" className="text-foreground" />,
          { id: JAR_TOAST, durationMs: 20_000 }
        );
        router.back();
      },
      { rail: "jar" },
      {
        id: jar.id,
        breakEarly: !!charge,
        penaltyCeilingMinor: charge?.ceiling,
      }
    );
    if (result.status === "confirmed")
      showToast(
        out ? "Moved to Cash" : "Added",
        <Ionicons name="checkmark-circle" size={16} className="text-success" />,
        { id: JAR_TOAST, tone: "success" }
      );
    else if (result.status === "failed") {
      if (submitted)
        showToast(
          "Failed",
          <Ionicons
            name="close-circle"
            size={16}
            className="text-destructive"
          />,
          { id: JAR_TOAST, tone: "failed", durationMs: 5_000 }
        );
      else setMessage(result.message);
    } else if (result.status === "pending" && !submitted)
      setMessage(
        "Your approval is saved. Check its status before trying another amount."
      );
  };

  const title = execution.hasPending
    ? "Check previous approval"
    : charge
      ? `Break early, pay $${formatMoney(chargeDollars)}`
      : out
        ? "Move to Cash"
        : "Add to jar";

  return (
    <FeatureScreen
      scroll={false}
      footer={
        <PillButton
          title={title}
          onPress={() => void submit()}
          loading={execution.isExecuting}
          disabled={!canMove}
        />
      }
    >
      <View className="flex-row items-center gap-2.5">
        <JarArt art={jar.art} size={36} />
        <Typography
          weight="600"
          numberOfLines={1}
          className="flex-1 text-[16px] text-ink"
        >
          {out ? `From ${jar.name}` : `To ${jar.name}`}
        </Typography>
      </View>

      <View className="flex-1 items-center justify-center">
        <Typography
          accessibilityLiveRegion="polite"
          weight="700"
          numberOfLines={1}
          adjustsFontSizeToFit
          className={
            over ? "text-[56px] text-destructive" : "text-[56px] text-ink"
          }
        >
          ${input || "0"}
        </Typography>
        <Typography
          weight="500"
          className="mt-1 text-[14px] text-foreground/50"
        >
          {over
            ? `You have $${formatMoney(limit)} ${out ? "in this jar" : "in Cash"}`
            : `$${formatMoney(limit)} ${out ? "in this jar" : "available in Cash"}`}
        </Typography>
        {charge && (
          <View className="mt-5 w-full flex-row items-start gap-3 rounded-[18px] bg-foreground/[0.04] p-4">
            <Ionicons name="lock-closed" size={17} color={palette.ink} />
            <Typography
              weight="500"
              className="flex-1 text-[13px] leading-[18px] text-foreground/70"
            >
              {`Kept until ${formatKeepUntil(jar.keepUntil!)}. Breaking it now costs about $${formatMoney(chargeDollars)}: the interest this money earned, plus 1%. You get about $${formatMoney(Math.max(amount - chargeDollars, 0))}.`}
            </Typography>
          </View>
        )}
        {(message ?? blocked) && (
          <Typography
            weight="500"
            className={
              message
                ? "mt-4 text-center text-[13px] text-destructive"
                : "mt-4 text-center text-[13px] text-foreground/50"
            }
          >
            {message ?? blocked}
          </Typography>
        )}
      </View>

      <Keypad onKeyPress={press} />
    </FeatureScreen>
  );
}
