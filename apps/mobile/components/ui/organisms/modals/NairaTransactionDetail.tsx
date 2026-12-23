import React from "react";
import { View } from "react-native";
import FontAwesome6 from "@expo/vector-icons/FontAwesome6";
import Ionicons from "@expo/vector-icons/Ionicons";
import { formatDayTime } from "@/utils/dateFormat";

import { ShareReceiptButton } from "@/components/ui/organisms/receipt/ShareReceiptButton";
import { NairaMark } from "@/components/ui/organisms/ActivityItem";
import { usePalette } from "@/hooks/usePalette";
import type { ActivityEntry } from "@/utils/activity";
import { cn } from "@/utils/cn";
import {
  isConversion,
  paymentDollars,
  paymentFee,
  paymentNaira,
  paymentNet,
  type NamedAccountEntry,
} from "@/utils/named-account";
import HapticPressable from "../../atoms/HapticPressable";
import { Typography } from "../../atoms/Typography";
import { ActionModal } from "../ActionModal";
import {
  Group,
  Row,
  statusColor,
  Value,
  type StatusMeta,
} from "./RampTransactionDetail";

const RETURNED: StatusMeta = {
  label: "Returned",
  tone: "neutral",
  icon: "arrow-undo-circle",
  textClass: "text-foreground/50",
};

/** The receipt for naira that moved through the Consumer's own bank account. */
export function NairaTransactionDetail({
  visible,
  onClose,
  item,
  naira,
  status: entryStatus,
}: {
  visible: boolean;
  onClose: () => void;
  item: ActivityEntry;
  naira: NamedAccountEntry;
  status: StatusMeta;
}) {
  const palette = usePalette();
  const status = naira.status === "reversed" ? RETURNED : entryStatus;
  const credit = naira.direction === "credit";
  const dollars = paymentDollars(naira);
  const fee = paymentFee(naira);
  const date = formatDayTime(new Date(naira.occurredAt));

  return (
    <ActionModal visible={visible} onClose={onClose}>
      <View className="items-center">
        <HapticPressable
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close"
          className="absolute -right-4 -top-4 p-4"
        >
          <FontAwesome6 name="xmark" size={20} color={palette.fg(0.3)} />
        </HapticPressable>

        <View className="mt-8 w-full flex-row items-center gap-4">
          <NairaMark naira={naira} size={56} />
          <View className="flex-1 items-end">
            <Typography weight="700" className="text-3xl text-foreground">
              {paymentNaira(naira)}
            </Typography>
            <Typography
              weight="500"
              className="mt-0.5 text-sm text-foreground/40"
            >
              {dollars ? `${dollars} · ${date}` : date}
            </Typography>
          </View>
        </View>

        <Group>
          <Row label="Status">
            <Typography className={cn("mr-1", status.textClass)}>
              {status.label}
            </Typography>
            <Ionicons
              name={status.icon}
              size={14}
              color={statusColor(status.tone, palette)}
            />
          </Row>
        </Group>

        {isConversion(naira) ? null : (
          <Group title={credit ? "From" : "Sent to"}>
            <Row label="Name">
              <Value>{naira.counterpartyName ?? "Bank account"}</Value>
            </Row>
            {naira.counterpartyBank ? (
              <Row label="Bank">
                <Value>{naira.counterpartyBank}</Value>
              </Row>
            ) : null}
          </Group>
        )}

        {dollars || fee ? (
          <Group title={dollars ? "Conversion" : undefined}>
            {fee ? (
              <Row label="Bank fee">
                <Value>{fee}</Value>
              </Row>
            ) : null}
            {dollars ? (
              <>
                <Row label="You converted">
                  <Value>{paymentNet(naira)}</Value>
                </Row>
                <Row label="Into your Account">
                  <Value>{dollars}</Value>
                </Row>
              </>
            ) : credit ? (
              <Row label="You received">
                <Value>{paymentNet(naira)}</Value>
              </Row>
            ) : null}
          </Group>
        ) : null}

        <View className="mt-6 w-full">
          <ShareReceiptButton item={item} />
        </View>
      </View>
    </ActionModal>
  );
}
