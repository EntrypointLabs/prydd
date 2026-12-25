import React, { forwardRef, useCallback, useRef, type ReactNode } from "react";
import { View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import {
  BottomSheetFlatList,
  BottomSheetModal,
  BottomSheetView,
  type BottomSheetBackdropProps,
  type BottomSheetFlatListMethods,
} from "@gorhom/bottom-sheet";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { BlurBackdrop } from "@/components/ui/molecules/BlurBackdrop";
import { usePalette } from "@/hooks/usePalette";

/** h-16 at this app's 14px rem; the time list scrolls by it. */
const OPTION_HEIGHT = 56;

/** One line of the schedule form: what it is, what it is set to. */
export function WhenRow({
  label,
  value,
  onPress,
}: {
  label: string;
  value: string;
  onPress?: () => void;
}) {
  const palette = usePalette();
  return (
    <HapticPressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${value}`}
      className="h-16 flex-row items-center rounded-2xl bg-muted px-4"
    >
      <Typography weight="500" className="text-[15px] text-foreground/60">
        {label}
      </Typography>
      <Typography
        weight="600"
        numberOfLines={1}
        className="ml-3 flex-1 text-right text-[16px] tabular-nums text-ink"
      >
        {value}
      </Typography>
      {onPress ? (
        <View className="ml-1.5">
          <Ionicons name="chevron-forward" size={18} color={palette.fg(0.35)} />
        </View>
      ) : null}
    </HapticPressable>
  );
}

/** A small sheet with a title, sized to what it holds. */
export const PickerSheet = forwardRef<
  BottomSheetModal,
  { title: string; children: ReactNode }
>(({ title, children }, ref) => {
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
      backdropComponent={renderBackdrop}
      backgroundStyle={{ backgroundColor: palette.card }}
      handleIndicatorStyle={
        palette.dark ? { backgroundColor: palette.fg(0.75) } : undefined
      }
    >
      <BottomSheetView
        style={{ paddingBottom: Math.max(insets.bottom, 16) }}
        className="px-5"
      >
        <Typography
          variant="title1"
          weight="600"
          className="mb-3 pt-1 text-center"
        >
          {title}
        </Typography>
        {children}
      </BottomSheetView>
    </BottomSheetModal>
  );
});
PickerSheet.displayName = "PickerSheet";

export function OptionRow({
  label,
  detail,
  selected,
  onPress,
}: {
  label: string;
  detail?: string;
  selected: boolean;
  onPress: () => void;
}) {
  const palette = usePalette();
  return (
    <HapticPressable
      onPress={onPress}
      feedback="selection"
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      className="h-16 flex-row items-center"
    >
      <View className="flex-1">
        <Typography
          weight={selected ? "600" : "500"}
          className="text-[17px] tabular-nums text-ink"
        >
          {label}
        </Typography>
        {detail ? (
          <Typography
            weight="500"
            className="mt-0.5 text-[13px] text-foreground/60"
          >
            {detail}
          </Typography>
        ) : null}
      </View>
      {selected ? (
        <Ionicons name="checkmark-circle" size={22} color={palette.ink} />
      ) : null}
    </HapticPressable>
  );
}

/**
 * Half-hour times in a sheet tall enough for about six, opened on the one
 * already chosen so it never has to be hunted for.
 */
export const TimeSheet = forwardRef<
  BottomSheetModal,
  {
    slots: number[];
    selected: number;
    label: (minutes: number) => string;
    onSelect: (minutes: number) => void;
  }
>(({ slots, selected, label, onSelect }, ref) => {
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const renderBackdrop = useCallback(
    (props: BottomSheetBackdropProps) => <BlurBackdrop {...props} />,
    []
  );
  const index = Math.max(0, slots.indexOf(selected));
  const list = useRef<BottomSheetFlatListMethods>(null);
  // The list mounts as the sheet opens, which drops initialScrollIndex.
  const showSelected = (sheetIndex: number) => {
    if (sheetIndex < 0) return;
    list.current?.scrollToIndex({
      index: Math.max(0, index - 2),
      animated: false,
    });
  };
  return (
    <BottomSheetModal
      ref={ref}
      snapPoints={["55%"]}
      enableDynamicSizing={false}
      enablePanDownToClose
      onChange={showSelected}
      backdropComponent={renderBackdrop}
      backgroundStyle={{ backgroundColor: palette.card }}
      handleIndicatorStyle={
        palette.dark ? { backgroundColor: palette.fg(0.75) } : undefined
      }
    >
      <Typography
        variant="title1"
        weight="600"
        className="mb-2 pt-1 text-center"
      >
        Time
      </Typography>
      <BottomSheetFlatList
        ref={list}
        data={slots}
        keyExtractor={(slot: number) => String(slot)}
        initialScrollIndex={Math.max(0, index - 2)}
        getItemLayout={(_: unknown, i: number) => ({
          length: OPTION_HEIGHT,
          offset: OPTION_HEIGHT * i,
          index: i,
        })}
        contentContainerStyle={{
          paddingHorizontal: 20,
          paddingBottom: Math.max(insets.bottom, 16),
        }}
        renderItem={({ item }: { item: number }) => (
          <OptionRow
            label={label(item)}
            selected={item === selected}
            onPress={() => onSelect(item)}
          />
        )}
      />
    </BottomSheetModal>
  );
});
TimeSheet.displayName = "TimeSheet";
