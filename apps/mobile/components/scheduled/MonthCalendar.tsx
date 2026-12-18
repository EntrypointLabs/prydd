import React, { useState } from "react";
import { View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { usePalette } from "@/hooks/usePalette";
import { cn } from "@/utils/cn";
import { monthGrid, type Repeat } from "@/utils/scheduled";

const WEEKDAYS = ["M", "T", "W", "T", "F", "S", "S"];

export interface Day {
  year: number;
  month: number;
  day: number;
}

function sameDay(a: Day, b: Day) {
  return a.year === b.year && a.month === b.month && a.day === b.day;
}

function ordinal(d: Day) {
  return d.year * 400 + d.month * 32 + d.day;
}

/** Whether a later payment of the schedule falls on this day. */
function repeatsOn(start: Day, d: Day, repeat: Repeat): boolean {
  if (repeat === "once" || ordinal(d) <= ordinal(start)) return false;
  if (repeat === "daily") return true;
  const a = new Date(start.year, start.month, start.day);
  const b = new Date(d.year, d.month, d.day);
  if (repeat === "weekly") return a.getDay() === b.getDay();
  const last = new Date(d.year, d.month + 1, 0).getDate();
  return d.day === Math.min(start.day, last);
}

/**
 * A month to pick the first payment from. Days after it that the schedule
 * will also pay on carry a dot, so the repeat can be seen before it is read.
 */
export function MonthCalendar({
  selected,
  earliest,
  latest,
  repeat,
  onSelect,
}: {
  selected: Day;
  earliest: Day;
  latest: Day;
  repeat: Repeat;
  onSelect: (day: Day) => void;
}) {
  const palette = usePalette();
  const [shown, setShown] = useState({
    year: selected.year,
    month: selected.month,
  });
  const cells = monthGrid(shown.year, shown.month);
  const title = new Date(shown.year, shown.month, 1).toLocaleDateString(
    undefined,
    { month: "long", year: "numeric" }
  );
  const step = (by: number) => {
    const next = new Date(shown.year, shown.month + by, 1);
    setShown({ year: next.getFullYear(), month: next.getMonth() });
  };
  const canBack =
    shown.year * 12 + shown.month > earliest.year * 12 + earliest.month;
  const canForward =
    shown.year * 12 + shown.month < latest.year * 12 + latest.month;

  return (
    <View className="px-1 pb-2">
      <View className="mb-3 flex-row items-center justify-between px-2">
        <Typography weight="700" className="text-[17px] text-ink">
          {title}
        </Typography>
        <View className="flex-row gap-1">
          {[
            {
              by: -1,
              icon: "chevron-back" as const,
              on: canBack,
              label: "Previous month",
            },
            {
              by: 1,
              icon: "chevron-forward" as const,
              on: canForward,
              label: "Next month",
            },
          ].map((nav) => (
            <HapticPressable
              key={nav.by}
              onPress={() => step(nav.by)}
              disabled={!nav.on}
              accessibilityRole="button"
              accessibilityLabel={nav.label}
              className={cn(
                "size-11 items-center justify-center rounded-full",
                !nav.on && "opacity-25"
              )}
            >
              <Ionicons name={nav.icon} size={18} color={palette.ink} />
            </HapticPressable>
          ))}
        </View>
      </View>

      <View className="flex-row">
        {WEEKDAYS.map((label, i) => (
          <View key={i} className="shrink-0 grow basis-0 items-center pb-1.5">
            <Typography weight="600" className="text-[12px] text-foreground/40">
              {label}
            </Typography>
          </View>
        ))}
      </View>

      {Array.from({ length: cells.length / 7 }, (_, week) => (
        <View key={week} className="flex-row">
          {cells.slice(week * 7, week * 7 + 7).map((day, i) => {
            if (day === null)
              return (
                <View
                  key={i}
                  className="h-12 shrink-0 grow basis-0 items-center"
                >
                  <View className="size-11" />
                </View>
              );
            const d = { year: shown.year, month: shown.month, day };
            const isSelected = sameDay(d, selected);
            const disabled =
              ordinal(d) < ordinal(earliest) || ordinal(d) > ordinal(latest);
            const repeats = !isSelected && repeatsOn(selected, d, repeat);
            return (
              <View
                key={i}
                className="h-12 shrink-0 grow basis-0 items-center justify-center"
              >
                <HapticPressable
                  onPress={() => onSelect(d)}
                  disabled={disabled}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isSelected, disabled }}
                  accessibilityLabel={new Date(
                    d.year,
                    d.month,
                    d.day
                  ).toDateString()}
                  className={cn(
                    "size-11 items-center justify-center rounded-full",
                    isSelected && "bg-ink"
                  )}
                >
                  <Typography
                    weight={isSelected ? "700" : "500"}
                    className={cn(
                      "text-[15px] tabular-nums",
                      isSelected
                        ? "text-background"
                        : disabled
                          ? "text-foreground/20"
                          : "text-ink"
                    )}
                  >
                    {day}
                  </Typography>
                  <View
                    className={cn(
                      "mt-0.5 size-1 rounded-full",
                      repeats && !disabled ? "bg-ink/40" : "bg-transparent"
                    )}
                  />
                </HapticPressable>
              </View>
            );
          })}
        </View>
      ))}
    </View>
  );
}
