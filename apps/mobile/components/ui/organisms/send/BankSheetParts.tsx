import React from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Ionicons from "@expo/vector-icons/Ionicons";
import { GlassButton } from "@/components/ui/atoms/Glass";
import { usePalette } from "@/hooks/usePalette";

/**
 * The bank-send steps live in the send sheet but speak the same visual
 * language as the full-screen naira pages (Add naira, Verify identity): plain
 * canvas, round glass back button, large left-set headings, pinned footer.
 */
export const DISPLAY = { fontFamily: "Montserrat_900Black" } as const;

export function BankSheetTop({
  leave,
  onPress,
  disabled = false,
}: {
  leave: "back" | "close";
  onPress: () => void;
  disabled?: boolean;
}) {
  const palette = usePalette();
  return (
    <View className="px-5 pb-4 pt-1">
      <GlassButton
        radius={999}
        accessibilityRole="button"
        accessibilityLabel={leave === "close" ? "Close" : "Back"}
        onPress={onPress}
        disabled={disabled}
        className="size-11 items-center justify-center rounded-full"
        fallbackClassName="border border-foreground/[0.08] bg-card"
      >
        <Ionicons
          name={leave === "close" ? "close" : "arrow-back"}
          size={22}
          color={palette.dark ? palette.foreground : "#0A0A0A"}
        />
      </GlassButton>
    </View>
  );
}

/** Pinned above the home indicator, the same height as FeatureScreen's. */
export function BankSheetFooter({ children }: { children: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <View
      className="px-5 pt-4"
      // MEASURED-LAYOUT (safe-area inset)
      style={{ paddingBottom: insets.bottom + 12 }}
    >
      {children}
    </View>
  );
}
