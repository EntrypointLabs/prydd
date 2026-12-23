import React, { useEffect, useState } from "react";
import { BackHandler, View } from "react-native";
import Animated, {
  Easing,
  FadeIn,
  FadeInRight,
  FadeOut,
  ReduceMotion,
  useReducedMotion,
} from "react-native-reanimated";
import { Ionicons } from "@expo/vector-icons";
import { Typography } from "@/components/ui/atoms/Typography";
import { Footnote, PillButton } from "@/components/ui/kit";
import { usePalette } from "@/hooks/usePalette";
import type { SendStart } from "@/hooks/useSendExecutor";
import { useSingleFlight } from "@/hooks/useSingleFlight";
import { addressParts } from "@/utils/sendCheck";
import { BankHeading, BankSheetFooter, BankSheetTop } from "./BankSheetParts";

const ARRIVE_MS = 240;

/**
 * Stops a send to an address that only looks like one the Consumer uses. The
 * safe way out is the main button; sending anyway is still one tap.
 */
export function LookalikeWarning({
  recipient,
  resembles,
  footnote,
  proceedTitle,
  onSend,
  onBack,
  onChangeRecipient,
  onSending,
}: {
  recipient: string;
  resembles: string;
  /** What else the send comes with, such as a fee. */
  footnote: string | null;
  proceedTitle: string;
  onSend: () => Promise<SendStart>;
  onBack: () => void;
  onChangeRecipient: () => void;
  onSending: () => void;
}) {
  const reduceMotion = useReducedMotion();
  const palette = usePalette();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const back = () => {
    if (!busy) onBack();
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
        start = await onSend();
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

  return (
    <Animated.View
      entering={
        reduceMotion
          ? FadeIn.duration(ARRIVE_MS).reduceMotion(ReduceMotion.Never)
          : FadeInRight.duration(ARRIVE_MS).easing(Easing.out(Easing.cubic))
      }
      exiting={FadeOut.duration(150)}
      className="absolute inset-0"
    >
      <BankSheetTop leave="back" onPress={back} disabled={busy} />
      <View className="flex-1">
        <View className="px-5 pb-4 pt-2">
          <Ionicons name="warning" size={40} color={palette.warning} />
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
        </View>
        {footnote ? (
          <View className="mx-5 mt-4 px-2">
            <Footnote>{footnote}</Footnote>
          </View>
        ) : null}
      </View>
      <BankSheetFooter>
        {failure ? (
          <Footnote tone="error" className="pb-3 text-center">
            {failure}
          </Footnote>
        ) : null}
        <View className="flex-row gap-3">
          <PillButton
            title={proceedTitle}
            tone="quiet"
            className="flex-1 px-3"
            loading={busy}
            onPress={() => void confirm()}
          />
          <PillButton
            title="Change address"
            className="flex-1 px-3"
            disabled={busy}
            onPress={onChangeRecipient}
          />
        </View>
      </BankSheetFooter>
    </Animated.View>
  );
}

/** Every character of an address, with the part that gives a copy away in full ink. */
function FullAddress({
  label,
  address,
  other,
}: {
  label: string;
  address: string;
  other: string;
}) {
  const [head, middle, tail] = addressParts(address, other);
  return (
    <View accessible accessibilityLabel={`${label}: ${address}`}>
      <Typography weight="500" className="text-[13px] text-foreground/60">
        {label}
      </Typography>
      <Typography
        weight="600"
        className="mt-1 text-[16px] leading-6 tracking-wide"
      >
        <Typography weight="500" className="text-foreground/45">
          {head}
        </Typography>
        <Typography weight="700" className="text-foreground">
          {middle}
        </Typography>
        <Typography weight="500" className="text-foreground/45">
          {tail}
        </Typography>
      </Typography>
    </View>
  );
}
