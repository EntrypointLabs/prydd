import React, { forwardRef, useCallback, type ReactNode } from "react";
import { View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import {
  BottomSheetModal,
  BottomSheetView,
  type BottomSheetBackdropProps,
  type BottomSheetModalProps,
} from "@gorhom/bottom-sheet";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GlassButton } from "@/components/ui/atoms/Glass";
import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { BlurBackdrop } from "@/components/ui/molecules/BlurBackdrop";
import { EASE_IN, EASE_OUT } from "@/components/ui/motion/tokens";
import { PillButton } from "@/components/ui/kit";
import { PersonMark, money } from "@/components/groups/GroupParts";
import { usePalette } from "@/hooks/usePalette";
import { leavingCard, type GroupLeaving, type LeaveKind } from "@/utils/groups";

type Glyph = keyof typeof Ionicons.glyphMap;

export function MoreButton({ onPress }: { onPress: () => void }) {
  const palette = usePalette();
  return (
    <GlassButton
      radius={999}
      accessibilityRole="button"
      accessibilityLabel="More"
      onPress={onPress}
      className="size-11 items-center justify-center rounded-full"
      fallbackClassName="border border-foreground/[0.08] bg-card"
    >
      <Ionicons
        name="ellipsis-horizontal"
        size={22}
        color={palette.dark ? palette.foreground : "#0A0A0A"}
      />
    </GlassButton>
  );
}

const Sheet = forwardRef<
  BottomSheetModal,
  {
    title: string;
    stackBehavior?: BottomSheetModalProps["stackBehavior"];
    children: ReactNode;
  }
>(({ title, stackBehavior, children }, ref) => {
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const renderBackdrop = useCallback(
    (props: BottomSheetBackdropProps) => <BlurBackdrop {...props} />,
    []
  );
  return (
    <BottomSheetModal
      ref={ref}
      enablePanDownToClose
      // The library makes the whole sheet one element by default, which
      // hides its title, rows and buttons from VoiceOver.
      accessible={false}
      stackBehavior={stackBehavior}
      backdropComponent={renderBackdrop}
      backgroundStyle={{ backgroundColor: palette.card }}
      handleIndicatorStyle={
        palette.dark ? { backgroundColor: palette.fg(0.75) } : undefined
      }
    >
      <BottomSheetView
        style={{ paddingBottom: Math.max(insets.bottom, 16) }}
        className="px-6 pt-2"
      >
        <Typography
          accessibilityRole="header"
          weight="700"
          className="text-[24px] leading-[30px] text-ink"
        >
          {title}
        </Typography>
        {children}
      </BottomSheetView>
    </BottomSheetModal>
  );
});
Sheet.displayName = "Sheet";

/** The group page's menu. Leaving is the one thing in it for now. */
export const GroupMoreSheet = forwardRef<
  BottomSheetModal,
  { closes: boolean; onLeave: () => void }
>(({ closes, onLeave }, ref) => {
  const palette = usePalette();
  const label = closes ? "Close group" : "Leave group";
  return (
    <Sheet ref={ref} title="More">
      <HapticPressable
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={onLeave}
        className="mb-1 mt-3 h-14 flex-row items-center gap-4"
      >
        <Ionicons
          name={closes ? "trash" : "exit"}
          size={22}
          color={palette.ink}
        />
        <Typography weight="600" className="flex-1 text-[16px] text-ink">
          {label}
        </Typography>
        <Ionicons name="chevron-forward" size={18} color={palette.fg(0.35)} />
      </HapticPressable>
    </Sheet>
  );
});
GroupMoreSheet.displayName = "GroupMoreSheet";

const LEAVE_ROWS: { icon: Glyph; text: string }[] = [
  {
    icon: "card",
    text: "You'll stop being able to pay from it, alone or as an approver.",
  },
  {
    icon: "cash",
    text: "The money stays in the group. If some of it is yours, ask for it before you go.",
  },
  {
    icon: "time",
    text: "Someone in the group confirms, then you're out 24 hours later.",
  },
  {
    icon: "close-circle",
    text: "Payments still waiting for approval are cancelled when you leave.",
  },
];

const TWO_OF_YOU = {
  icon: "people" as const,
  text: "There are two of you, so leaving closes the group for both.",
};

const STILL_WAITING = {
  icon: "time" as const,
  text: "Requests still waiting aren't cancelled. If money comes in later, the group opens again and they can be approved.",
};

function leaveCopy(kind: LeaveKind, balanceRaw: string, waiting: boolean) {
  switch (kind) {
    case "leave":
      return {
        title: "Leave this group",
        rows: LEAVE_ROWS,
        action: "Leave group",
      };
    case "close":
      return {
        title: "Close this group",
        rows: [
          TWO_OF_YOU,
          { icon: "cash" as const, text: "It's empty, so no money moves." },
          ...(waiting ? [STILL_WAITING] : []),
        ],
        action: "Close group",
      };
    case "empty-first":
      return {
        title: "Move the money out first",
        rows: [
          TWO_OF_YOU,
          {
            icon: "cash" as const,
            text: `It still holds ${money(balanceRaw)}. Pay it out, then you can close it.`,
          },
        ],
        action: null,
      };
  }
}

/** What leaving does, said before anyone commits to it. */
export const LeaveGroupSheet = forwardRef<
  BottomSheetModal,
  {
    kind: LeaveKind;
    balanceRaw: string;
    /** Someone's request still needs an OK. */
    waiting: boolean;
    busy: boolean;
    onConfirm: () => void;
    onClose: () => void;
  }
>(({ kind, balanceRaw, waiting, busy, onConfirm, onClose }, ref) => {
  const palette = usePalette();
  const copy = leaveCopy(kind, balanceRaw, waiting);
  return (
    <Sheet ref={ref} title={copy.title} stackBehavior="replace">
      <View className="mt-5 gap-5">
        {copy.rows.map((row) => (
          <View key={row.text} className="flex-row items-start gap-4">
            <View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              className="h-[21px] justify-center"
            >
              <Ionicons name={row.icon} size={20} color={palette.ink} />
            </View>
            <Typography
              weight="500"
              className="flex-1 text-[15px] leading-[21px] text-foreground/80"
            >
              {row.text}
            </Typography>
          </View>
        ))}
      </View>
      <View className="mt-8 gap-2.5">
        {copy.action ? (
          <>
            <PillButton
              title={copy.action}
              loading={busy}
              onPress={onConfirm}
            />
            <PillButton
              tone="quiet"
              title="Go back"
              disabled={busy}
              onPress={onClose}
            />
          </>
        ) : (
          <PillButton title="Got it" onPress={onClose} />
        )}
      </View>
    </Sheet>
  );
});
LeaveGroupSheet.displayName = "LeaveGroupSheet";

/** Who is leaving and where it stands, above the payments waiting. */
export function LeavingCard({
  leaving,
  now,
  confirming,
  onConfirm,
}: {
  leaving: GroupLeaving;
  now: Date;
  confirming: boolean;
  onConfirm: () => void;
}) {
  const card = leavingCard(leaving, now);
  return (
    <Animated.View
      entering={FadeIn.duration(260).easing(EASE_OUT)}
      exiting={FadeOut.duration(200).easing(EASE_IN)}
      className="mt-6 rounded-[20px] bg-foreground/[0.04] p-4"
    >
      <View className="flex-row items-start gap-3">
        <PersonMark person={leaving.member} />
        <View className="flex-1">
          <Typography weight="600" className="text-[15px] text-ink">
            {card.title}
          </Typography>
          <Typography
            weight="500"
            className="mt-0.5 text-[13px] leading-[18px] text-foreground/55"
          >
            {card.line}
          </Typography>
        </View>
      </View>
      {card.canConfirm && (
        <PillButton
          className="mt-4 self-stretch"
          size="sm"
          title="Confirm"
          loading={confirming}
          onPress={onConfirm}
        />
      )}
    </Animated.View>
  );
}
