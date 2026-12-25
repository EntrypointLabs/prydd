import { GlassButton } from "@/components/ui/atoms/Glass";
import React, { useRef, useState } from "react";
import { Image, Platform, ScrollView, View } from "react-native";
import { router } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";

import { ScreenLayout } from "@/components/ui/layout/ScreenLayout";
import { Typography } from "@/components/ui/atoms/Typography";
import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { ActionModal } from "@/components/ui/organisms/ActionModal";
import {
  MODE_LABELS,
  // THEME_LABELS,
  useAppearance,
  type AppMode,
} from "@/contexts/AppearanceContext";
import {
  appIconLabel,
  iconsOnOffer,
  type AppIconOption,
} from "@/constants/AppIcons";
import { usePlus } from "@/hooks/usePlus";
import { useIconSeason } from "@/hooks/useIconSeason";
import { runningSeasonIcon } from "@/utils/iconSeason";
import { useToast } from "@/contexts/ToastContext";
import { usePalette } from "@/hooks/usePalette";
import { cn } from "@/utils/cn";
import { analytics } from "@/utils/analytics";

const MODES: { value: AppMode; glyph: keyof typeof Ionicons.glyphMap }[] = [
  { value: "system", glyph: "phone-portrait-outline" },
  { value: "light", glyph: "sunny-outline" },
  { value: "dark", glyph: "moon-outline" },
];

export default function AppearanceScreen() {
  const { icon, mode, setIcon, setMode } = useAppearance();
  const { showToast } = useToast();
  const palette = usePalette();
  const [iconPickerOpen, setIconPickerOpen] = useState(false);
  const [modePickerOpen, setModePickerOpen] = useState(false);
  const member = usePlus().data?.member === true;
  const openPlusOnDismiss = useRef(false);

  const season = useIconSeason();
  const now = new Date();
  const icons = iconsOnOffer(
    now,
    icon,
    runningSeasonIcon(season, now.getTime())
  );

  const openPlus = () =>
    router.push("/plus?from=/(tabs)/settings/appearance&enter=rise" as never);

  const chooseIcon = async (choice: AppIconOption) => {
    setIconPickerOpen(false);
    if (choice.plus && !member) {
      // A route pushed while the native sheet is still up is dropped on iOS.
      if (Platform.OS === "ios") openPlusOnDismiss.current = true;
      else openPlus();
      return;
    }
    if (choice.value === icon) return;
    try {
      await setIcon(choice.value);
      analytics.track("appearance_changed", {
        setting: "icon",
        value: choice.value,
      });
    } catch {
      showToast("Couldn't change the app icon. Try again.");
    }
  };

  return (
    <ScreenLayout>
      <GlassButton
        radius={999}
        accessibilityRole="button"
        accessibilityLabel="Back"
        onPress={() => router.back()}
        className="mt-2 size-11 items-center justify-center rounded-full"
        fallbackClassName="border border-foreground/[0.08] bg-card"
      >
        <Ionicons name="arrow-back" size={20} color={palette.foreground} />
      </GlassButton>

      <Typography weight="700" className="mt-5 text-3xl text-foreground">
        Appearance
      </Typography>

      <View className="mt-5 rounded-3xl bg-foreground/[0.04] px-4 py-2">
        <Row
          icon={
            <Image
              source={require("@/assets/images/logo/prydd-mark-black-2048.png")}
              className="size-5"
              resizeMode="contain"
              tintColor={palette.foreground}
            />
          }
          label="App icon"
          value={appIconLabel(icon)}
          onPress={() => setIconPickerOpen(true)}
        />
        <Row
          icon={
            <Ionicons
              name="contrast-outline"
              size={22}
              color={palette.foreground}
            />
          }
          label="Mode"
          value={MODE_LABELS[mode]}
          onPress={() => setModePickerOpen(true)}
        />
        {/* Theme selection is switched off for now.
        <Row
          icon={
            <Ionicons
              name="bulb-outline"
              size={22}
              color={palette.foreground}
            />
          }
          label="Theme"
          value={THEME_LABELS[theme]}
          onPress={() => router.push("/settings/theme-preview" as never)}
        />
        */}
      </View>

      <ActionModal
        visible={iconPickerOpen}
        onClose={() => setIconPickerOpen(false)}
        onDismissed={() => {
          if (!openPlusOnDismiss.current) return;
          openPlusOnDismiss.current = false;
          openPlus();
        }}
      >
        <Typography weight="700" className="mb-4 mt-1 text-xl text-foreground">
          Change your icon
        </Typography>
        <ScrollView
          className="-mx-3 max-h-[70vh]"
          contentContainerClassName="gap-1"
          showsVerticalScrollIndicator={false}
          bounces={false}
        >
          {icons.map((choice) => {
            const on = choice.value === icon;
            const locked = choice.plus && !member && !on;
            return (
              <HapticPressable
                key={choice.value}
                accessibilityRole="radio"
                accessibilityState={{ selected: on }}
                accessibilityLabel={
                  locked ? `${choice.label}, needs Prydd Plus` : choice.label
                }
                accessibilityHint={locked ? "Opens Prydd Plus" : undefined}
                onPress={() => chooseIcon(choice)}
                className={cn(
                  "flex-row items-center gap-4 rounded-2xl px-3 py-3",
                  on && "bg-foreground/[0.05]"
                )}
              >
                <View>
                  <Image
                    source={choice.preview}
                    className="size-12 rounded-full border border-foreground/10"
                    resizeMode="cover"
                  />
                  {on && (
                    <View className="absolute -bottom-0.5 -right-0.5 size-5 items-center justify-center rounded-full border-2 border-card bg-primary">
                      <Ionicons
                        name="checkmark"
                        size={11}
                        color={palette.primaryForeground}
                      />
                    </View>
                  )}
                  {locked && (
                    <View className="absolute -bottom-0.5 -right-0.5 size-5 items-center justify-center rounded-full border-2 border-card bg-foreground">
                      <Ionicons
                        name="lock-closed"
                        size={9}
                        color={palette.background}
                      />
                    </View>
                  )}
                </View>
                <Typography weight="500" className="text-base text-foreground">
                  {choice.label}
                </Typography>
              </HapticPressable>
            );
          })}
        </ScrollView>
      </ActionModal>

      <ActionModal
        visible={modePickerOpen}
        onClose={() => setModePickerOpen(false)}
      >
        <Typography weight="700" className="mb-4 mt-1 text-xl text-foreground">
          Choose a mode
        </Typography>
        <View className="-mx-3 gap-1">
          {MODES.map((choice) => {
            const on = choice.value === mode;
            return (
              <HapticPressable
                key={choice.value}
                accessibilityRole="radio"
                accessibilityState={{ selected: on }}
                accessibilityLabel={MODE_LABELS[choice.value]}
                onPress={() => {
                  setModePickerOpen(false);
                  if (choice.value !== mode) {
                    analytics.track("appearance_changed", {
                      setting: "mode",
                      value: choice.value,
                    });
                  }
                  setMode(choice.value);
                }}
                className={cn(
                  "flex-row items-center gap-4 rounded-2xl px-3 py-3",
                  on && "bg-foreground/[0.05]"
                )}
              >
                <View className="size-12 items-center justify-center rounded-full bg-foreground/5">
                  <Ionicons
                    name={choice.glyph}
                    size={22}
                    color={palette.foreground}
                  />
                </View>
                <Typography
                  weight="500"
                  className="flex-1 text-base text-foreground"
                >
                  {MODE_LABELS[choice.value]}
                </Typography>
                {on && (
                  <Ionicons
                    name="checkmark"
                    size={20}
                    color={palette.foreground}
                  />
                )}
              </HapticPressable>
            );
          })}
        </View>
      </ActionModal>
    </ScreenLayout>
  );
}

function Row({
  icon,
  label,
  value,
  onPress,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  onPress: () => void;
}) {
  return (
    <HapticPressable
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${value}`}
      onPress={onPress}
      className="flex-row items-center gap-4 py-3"
    >
      <View className="size-6 items-center justify-center">{icon}</View>
      <View className="flex-1">
        <Typography weight="500" className="text-base text-foreground">
          {label}
        </Typography>
        <Typography weight="500" className="text-[13px] text-foreground/40">
          {value}
        </Typography>
      </View>
    </HapticPressable>
  );
}
