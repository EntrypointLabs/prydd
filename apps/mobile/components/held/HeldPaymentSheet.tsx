import React, { useState } from "react";
import { View } from "react-native";
import { FontAwesome6, Ionicons } from "@expo/vector-icons";
import { format } from "date-fns";
import * as Clipboard from "expo-clipboard";
import { notificationAsync, NotificationFeedbackType } from "expo-haptics";

import { useHeldAmount } from "@/components/held/HeldParts";
import { CancelHeldSheet } from "@/components/held/HeldSheets";
import { useSymbolOf } from "@/components/scheduled/ScheduleParts";
import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { TokenMark } from "@/components/ui/atoms/TokenMark";
import { Typography } from "@/components/ui/atoms/Typography";
import { PillButton } from "@/components/ui/kit";
import { ActionModal } from "@/components/ui/organisms/ActionModal";
import { statusColor } from "@/components/ui/organisms/modals/RampTransactionDetail";
import { STATUS_META } from "@/components/ui/organisms/modals/TransactionDetailModal";
import { useHeldPaymentActions } from "@/hooks/useHeldPayments";
import { usePalette } from "@/hooks/usePalette";
import { useSecondsUntil } from "@/hooks/useSecondsUntil";
import { cn } from "@/utils/cn";
import {
  clockLabel,
  isStuck,
  stuckReason,
  type HeldPayment,
} from "@/utils/heldPayments";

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

const ROW = "flex-row justify-between py-2";
const LABEL = "text-foreground/30";

function Detail({
  payment,
  onClose,
}: {
  payment: HeldPayment;
  onClose: () => void;
}) {
  const palette = usePalette();
  const symbol = useSymbolOf()(payment.mint);
  const amount = useHeldAmount(payment);
  const seconds = useSecondsUntil(payment.dueAt);
  const { busy, cancelNow, sendAgain } = useHeldPaymentActions();
  const [asking, setAsking] = useState(false);
  const stuck = isStuck(payment);
  const waiting = payment.state === "waiting" && seconds > 0;
  const sent = payment.state === "sent";
  const status = STATUS_META[stuck ? "failed" : sent ? "confirmed" : "pending"];
  const tint = statusColor(status.tone, palette);

  return (
    <View className="items-center">
      <HapticPressable
        onPress={onClose}
        className="absolute -right-4 -top-4 z-10 p-4"
        accessibilityRole="button"
        accessibilityLabel="Close"
      >
        <FontAwesome6 name="xmark" size={20} color={palette.fg(0.3)} />
      </HapticPressable>

      <View className="relative mb-3">
        <TokenMark mint={payment.mint} label={symbol} size={64} />
        <View className="absolute right-0 top-0 overflow-hidden rounded-full bg-card">
          <Ionicons name={status.icon} size={16} color={tint} />
        </View>
      </View>

      <Typography weight="600" className="mb-1 text-sm text-foreground/30">
        {stuck ? "Did not go out" : sent ? "Sent" : "Pending send"}
      </Typography>
      <Typography weight="700" className="mb-1 text-3xl text-foreground">
        {amount}
      </Typography>
      <Typography weight="600" className="mb-4 text-sm text-foreground/30">
        {format(new Date(payment.createdAt), "MMM d, yyyy 'at' h:mma")}
      </Typography>

      <View className="w-full pb-2">
        <View className={cn(ROW, "items-center")}>
          <Typography weight="600" className="text-foreground">
            {waiting ? "Goes out in" : "Status"}
          </Typography>
          <View className="flex-row items-center">
            <Typography className={cn("mr-1 tabular-nums", status.textClass)}>
              {waiting
                ? clockLabel(seconds)
                : stuck || sent
                  ? status.label
                  : "Going out now"}
            </Typography>
            <Ionicons name={status.icon} size={14} color={tint} />
          </View>
        </View>
        {stuck ? (
          <Typography weight="500" className="pb-2 text-foreground/60">
            {stuckReason(payment)}
          </Typography>
        ) : null}

        <View className={cn(ROW, "items-center gap-6")}>
          <Typography weight="600" className={LABEL}>
            To
          </Typography>
          <Typography
            weight="600"
            numberOfLines={1}
            className="shrink text-foreground"
          >
            {payment.recipientLabel}
          </Typography>
        </View>

        <View className={cn(ROW, "items-center")}>
          <Typography weight="600" className={LABEL}>
            Onchain fees
          </Typography>
          <View className="flex-row items-center">
            <Typography
              weight="500"
              className="mr-1 text-[13px] text-foreground/30"
            >
              Prydd⁺
            </Typography>
            <Typography weight="500" className="text-success">
              Covered
            </Typography>
          </View>
        </View>
      </View>

      <ConfirmAddress address={payment.toAddress} />

      <View className="mt-5 w-full flex-row gap-3">
        {waiting || stuck ? (
          <PillButton
            title="Cancel"
            tone="quiet"
            className="flex-1 px-3"
            accessibilityLabel="Cancel payment"
            loading={busy === "cancel"}
            disabled={busy !== null}
            onPress={() => setAsking(true)}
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
      <CancelHeldSheet
        visible={asking && (waiting || stuck)}
        onClose={() => setAsking(false)}
        onCancel={() => void cancelNow(payment)}
      />
    </View>
  );
}

/**
 * The whole address in fours, like a card number. A lookalike keeps the ends
 * and changes the middle, so the short form above cannot catch it.
 */
function ConfirmAddress({ address }: { address: string }) {
  const palette = usePalette();
  const fours = address.match(/.{1,4}/g) ?? [];
  const copy = async () => {
    await Clipboard.setStringAsync(address);
    void notificationAsync(NotificationFeedbackType.Success);
  };
  return (
    <HapticPressable
      onPress={() => void copy()}
      className="w-full rounded-[16px] bg-foreground/[0.035] px-4 pb-3 pt-3.5"
      accessibilityRole="button"
      accessibilityLabel={`Confirm address, ${address}. Copy`}
    >
      <View className="mb-2 flex-row items-center justify-between">
        <Typography weight="600" className={LABEL}>
          Confirm address
        </Typography>
        <Ionicons name="copy-outline" size={14} color={palette.fg(0.3)} />
      </View>
      {[fours.slice(0, 6), fours.slice(6)].map((line, row) => (
        <View key={row} className="flex-row">
          {Array.from({ length: 6 }, (_, column) => (
            <Typography
              key={column}
              weight="600"
              className="flex-1 leading-[24px] text-foreground"
            >
              {line[column] ?? ""}
            </Typography>
          ))}
        </View>
      ))}
    </HapticPressable>
  );
}
