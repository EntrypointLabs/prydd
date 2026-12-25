import React, { type ReactNode } from "react";
import { View } from "react-native";
import { FontAwesome6, Ionicons } from "@expo/vector-icons";

import HistoryIcon from "@/components/ui/atoms/icons/history";
import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { PillButton } from "@/components/ui/kit";
import { ActionModal } from "@/components/ui/organisms/ActionModal";
import { usePalette } from "@/hooks/usePalette";
import { cn } from "@/utils/cn";
import { lockLengthLabel } from "@/utils/timeLock";

const EDGE = "border-foreground/[0.06]";

/** Asks once before a payment that is still waiting is stopped for good. */
export function CancelHeldSheet({
  visible,
  onClose,
  onCancel,
}: {
  visible: boolean;
  onClose: () => void;
  onCancel: () => void;
}) {
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      art={<StoppedSend />}
      title="Are you sure?"
      detail="Your payment will be cancelled."
    >
      <PillButton
        title="Back"
        tone="quiet"
        className="h-12 flex-1"
        onPress={onClose}
      />
      <PillButton
        title="Cancel"
        className="h-12 flex-1"
        accessibilityLabel="Cancel payment"
        onPress={() => {
          onClose();
          onCancel();
        }}
      />
    </Sheet>
  );
}

/** What the wait is, for someone meeting it for the first time. */
export function TimeLockSheet({
  visible,
  waitSeconds,
  onClose,
}: {
  visible: boolean;
  waitSeconds: number;
  onClose: () => void;
}) {
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      art={<Clock />}
      title="Time lock"
      detail={
        <>
          There is a{" "}
          <Typography
            weight="600"
            className="text-[15px] leading-[19px] text-foreground"
          >
            {lockLengthLabel(waitSeconds)}
          </Typography>{" "}
          security delay before a large payment goes out.
        </>
      }
    >
      <PillButton
        title="Got it"
        tone="quiet"
        className="h-12 flex-1"
        onPress={onClose}
      />
    </Sheet>
  );
}

function Sheet({
  visible,
  onClose,
  art,
  title,
  detail,
  children,
}: {
  visible: boolean;
  onClose: () => void;
  art: ReactNode;
  title: string;
  detail: ReactNode;
  children: ReactNode;
}) {
  const palette = usePalette();
  return (
    <ActionModal visible={visible} onClose={onClose}>
      <View className="items-center pt-1">
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {art}
        </View>
        <Typography
          weight="600"
          accessibilityRole="header"
          className="text-center text-[18px] leading-[24px] text-foreground"
        >
          {title}
        </Typography>
        <Typography
          weight="500"
          className={cn(
            "mt-1.5 text-center text-[15px] leading-[19px]",
            palette.dark ? "text-foreground/40" : "text-foreground/30"
          )}
        >
          {detail}
        </Typography>
      </View>
      <View className="mt-6 flex-row gap-3">{children}</View>
      <View className="absolute right-0 top-1">
        <HapticPressable
          onPress={onClose}
          hitSlop={14}
          accessibilityRole="button"
          accessibilityLabel="Close"
        >
          <FontAwesome6 name="xmark" size={18} solid color={palette.fg(0.3)} />
        </HapticPressable>
      </View>
    </ActionModal>
  );
}

/** A pending send at the front of a pile, crossed out. */
function StoppedSend() {
  const palette = usePalette();
  const bar = "h-[9px] rounded-full bg-foreground/[0.16]";
  return (
    <View className="mb-8 h-[80px] w-[200px]">
      <View className="absolute left-[28px] right-[28px] top-0 h-[40px] rounded-[16px] border border-foreground/[0.03] bg-card" />
      <View className="absolute left-[14px] right-[14px] top-2 h-[40px] rounded-[16px] border border-foreground/[0.045] bg-card" />
      <View className="absolute bottom-0 left-0 right-0 h-[64px] rounded-[16px] bg-card">
        <View
          className={cn(
            "h-full flex-row items-center rounded-[16px] border bg-foreground/[0.012] px-[15px]",
            EDGE
          )}
        >
          <View className="h-[14px] w-[14px] items-center justify-center rounded-[3px] bg-foreground/[0.16]">
            <FontAwesome6 name="arrow-up" size={9} solid color={palette.card} />
          </View>
          <View className="ml-2 flex-1 gap-1">
            <View className={cn(bar, "w-[32px]")} />
            <View className={cn(bar, "w-[62px]")} />
          </View>
          <Ionicons name="close-circle" size={19} color={palette.destructive} />
        </View>
      </View>
    </View>
  );
}

function Clock() {
  return (
    <View
      className={cn(
        "mb-5 mt-1 h-[105px] w-[105px] items-center justify-center rounded-full border bg-foreground/[0.012]",
        EDGE
      )}
    >
      <View
        className={cn(
          "h-[65px] w-[65px] items-center justify-center rounded-full border bg-foreground/[0.012]",
          EDGE
        )}
      >
        <HistoryIcon isActive size={33} />
      </View>
    </View>
  );
}
