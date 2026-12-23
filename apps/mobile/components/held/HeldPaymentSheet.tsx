import React from "react";
import { View } from "react-native";

import { tokenAmount, useSymbolOf } from "@/components/scheduled/ScheduleParts";
import { StatusIllustration } from "@/components/ui/atoms/StatusIllustration";
import { TokenMark } from "@/components/ui/atoms/TokenMark";
import { Typography } from "@/components/ui/atoms/Typography";
import { PillButton } from "@/components/ui/kit";
import { ActionModal } from "@/components/ui/organisms/ActionModal";
import { useHeldPaymentActions } from "@/hooks/useHeldPayments";
import { useSecondsUntil } from "@/hooks/useSecondsUntil";
import { truncateAddress } from "@/utils/helper";
import { clockLabel, type HeldPayment } from "@/utils/heldPayments";

/** What is about to go out, and to exactly whom, while it can still be stopped. */
export function HeldPaymentSheet({
  payment,
  visible,
  onClose,
}: {
  /** The last one opened, so the sheet keeps its words while it closes. */
  payment: HeldPayment | null;
  visible: boolean;
  onClose: () => void;
}) {
  return (
    <ActionModal visible={visible} onClose={onClose}>
      {payment ? <Detail payment={payment} onClose={onClose} /> : null}
    </ActionModal>
  );
}

function Detail({
  payment,
  onClose,
}: {
  payment: HeldPayment;
  onClose: () => void;
}) {
  const symbol = useSymbolOf()(payment.mint);
  const seconds = useSecondsUntil(payment.dueAt);
  const { busy, confirmCancel, sendAgain } = useHeldPaymentActions();
  const amount = tokenAmount(
    payment.amountRaw,
    payment.mint,
    payment.decimals,
    symbol
  );
  const stuck =
    payment.state === "failed" || payment.state === "needs_approval";
  const waiting = payment.state === "waiting" && seconds > 0;
  const named = payment.recipientLabel !== truncateAddress(payment.toAddress);

  return (
    <View className="pt-2">
      <View className="items-center">
        <StatusIllustration scene="clock" width={120} />
        <Typography
          weight="700"
          accessibilityRole="header"
          className="mt-3 text-center text-[24px] tabular-nums leading-[30px] tracking-[-0.4px] text-foreground"
        >
          {waiting
            ? `Goes out in ${clockLabel(seconds)}`
            : stuck
              ? "It did not go out"
              : payment.state === "sent"
                ? "Sent"
                : "Going out now"}
        </Typography>
        <Typography
          weight="500"
          className="mt-1.5 text-center text-[15px] leading-[21px] text-foreground/60"
        >
          {waiting
            ? "Check it is right. You can cancel until then."
            : stuck
              ? stuckReason(payment)
              : "It can no longer be cancelled."}
        </Typography>
      </View>

      <View className="mt-5 gap-4 rounded-2xl bg-foreground/[0.04] p-4">
        <View className="flex-row items-center gap-3">
          <TokenMark mint={payment.mint} label={symbol} size={32} />
          <Typography
            weight="700"
            className="text-[20px] tabular-nums text-foreground"
          >
            {amount}
          </Typography>
        </View>
        <View accessible>
          <Typography weight="500" className="text-[13px] text-foreground/60">
            {named ? `To ${payment.recipientLabel}` : "To"}
          </Typography>
          <Typography
            weight="600"
            className="mt-1 text-[15px] leading-[22px] tracking-wide text-foreground"
          >
            {payment.toAddress}
          </Typography>
        </View>
      </View>

      <View className="mt-5 flex-row gap-3">
        {waiting || stuck ? (
          <PillButton
            title="Cancel payment"
            tone="quiet"
            className="flex-1 px-3"
            loading={busy === "cancel"}
            disabled={busy !== null}
            onPress={() => confirmCancel(payment)}
          />
        ) : null}
        <PillButton
          title={
            payment.state === "failed"
              ? "Try again"
              : payment.state === "needs_approval"
                ? "Approve again"
                : "Got it"
          }
          className="flex-1 px-3"
          loading={busy === "send"}
          disabled={busy !== null}
          onPress={stuck ? () => void sendAgain(payment) : onClose}
        />
      </View>
    </View>
  );
}

function stuckReason({ state, failureReason }: HeldPayment): string {
  if (state === "needs_approval")
    return "Your keys changed while it waited. No money moved.";
  return failureReason === "insufficient_balance"
    ? "There was not enough in your account. Add money, then try again."
    : "Something stopped it on the network. You can try again.";
}
