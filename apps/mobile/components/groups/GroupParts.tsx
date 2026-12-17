import React from "react";
import { View } from "react-native";

import { Typography } from "@/components/ui/atoms/Typography";
import { Illustration } from "@/components/ui/feature/Illustration";
import { cn } from "@/utils/cn";
import { initialOf } from "@/utils/groups";

const DISPLAY = { fontFamily: "Montserrat_900Black" } as const;

export function GroupHero({ title, line }: { title: string; line: string }) {
  return (
    <View className="overflow-hidden rounded-[28px] bg-muted px-6 pb-5 pt-7">
      <Typography
        accessibilityRole="header"
        numberOfLines={2}
        className="max-w-[200px] text-[34px] uppercase leading-[34px] tracking-[-1px] text-ink"
        style={DISPLAY}
      >
        {title}
      </Typography>
      <Typography
        weight="500"
        className="mt-2 max-w-[190px] text-[14px] leading-[20px] text-foreground/60"
      >
        {line}
      </Typography>
      <View className="absolute -bottom-3 -right-3">
        <Illustration name="group" size={140} />
      </View>
      <View className="h-10" />
    </View>
  );
}

type Person = { userId: string; name: string | null; isMe: boolean };

/** A person's mark: their first letter, solid for the Consumer. */
export function PersonMark({
  person,
  size = 40,
}: {
  person: Person;
  size?: 28 | 32 | 40;
}) {
  return (
    <View
      className={cn(
        "items-center justify-center rounded-full",
        size === 28 ? "size-7" : size === 32 ? "size-8" : "size-10",
        person.isMe ? "bg-ink" : "bg-muted"
      )}
    >
      <Typography
        weight="700"
        className={cn(
          size === 40 ? "text-[15px]" : "text-[12px]",
          person.isMe ? "text-background" : "text-ink"
        )}
      >
        {initialOf(person)}
      </Typography>
    </View>
  );
}

export function SectionTitle({ children }: { children: string }) {
  return (
    <Typography weight="600" className="mb-1 mt-8 text-[15px] text-ink">
      {children}
    </Typography>
  );
}

export function money(raw: string | null | undefined): string {
  if (raw == null) return "—";
  const dollars = Number(BigInt(raw)) / 1e6;
  return `$${dollars.toLocaleString("en-US", {
    minimumFractionDigits: dollars % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

export function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", {
    day: "numeric",
    month: "short",
  });
}
