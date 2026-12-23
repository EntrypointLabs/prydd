import { useState } from "react";
import { ScrollView, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";

import { ScreenLayout } from "@/components/ui/layout/ScreenLayout";
import { Typography } from "@/components/ui/atoms/Typography";
import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { FloatingBackButton } from "@/components/ui/molecules/FloatingBackButton";
import { KeyExplainerModal } from "@/components/ui/organisms/modals/KeyExplainerModal";
import {
  orderPhones,
  useConfirmRemovePhone,
} from "@/components/ui/organisms/phones/PhonesSection";
import { usePhones, useThisPhoneKey } from "@/hooks/usePhones";
import { usePalette } from "@/hooks/usePalette";
import { phoneColor } from "@/utils/keyColors";

/** One of the phones holding the Device Key, opened from its More info. */
export default function PhoneDetailsScreen() {
  const palette = usePalette();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data: phones } = usePhones();
  const { data: myKey } = useThisPhoneKey();
  const { remove, confirmRemove } = useConfirmRemovePhone();
  const [explainerOpen, setExplainerOpen] = useState(false);

  const ordered = phones ? orderPhones(phones, myKey) : [];
  const index = ordered.findIndex((p) => p.id === id);
  const phone = ordered[index];

  const back = () =>
    router.canGoBack()
      ? router.back()
      : router.replace("/settings/keys-and-recovery" as never);

  if (!phone) {
    return <ScreenLayout>{null}</ScreenLayout>;
  }

  const mine = phone.hardwarePublicKey === myKey;
  const kind =
    phone.platform === "ios"
      ? "iPhone"
      : phone.platform === "android"
        ? "Android phone"
        : "Phone";

  const details: [string, string][] = [
    ["Type", kind],
    ["Added", addedOn(phone.addedAt)],
    ["Can", "Send money and approve changes"],
    ["Key", shortKey(phone.hardwarePublicKey)],
  ];

  return (
    <ScreenLayout>
      <View className="flex-1">
        <ScrollView
          className="flex-1"
          contentContainerClassName="pb-24"
          showsVerticalScrollIndicator={false}
        >
          <View className="mt-4 size-16 items-center justify-center rounded-[22px] bg-foreground/[0.05]">
            <Ionicons
              name={
                phone.platform === "android" ? "logo-android" : "logo-apple"
              }
              size={30}
              color={phoneColor(index)}
            />
          </View>

          <Typography
            weight="700"
            accessibilityRole="header"
            className="mt-5 text-[34px] leading-[38px] text-foreground"
          >
            {phone.name ?? kind}
          </Typography>
          <Typography
            weight="500"
            className="mt-2 text-[15px] text-foreground/50"
          >
            {mine ? "This phone" : "Your other phone"}
          </Typography>

          <View className="mt-8 rounded-3xl border border-foreground/[0.08] px-4">
            {details.map(([label, value], i) => (
              <View
                key={label}
                className={
                  i < details.length - 1
                    ? "flex-row items-center justify-between gap-4 border-b border-foreground/[0.06] py-4"
                    : "flex-row items-center justify-between gap-4 py-4"
                }
              >
                <Typography
                  weight="500"
                  className="text-[14px] text-foreground/45"
                >
                  {label}
                </Typography>
                <Typography
                  weight="600"
                  className="shrink text-right text-[14px] text-foreground"
                  numberOfLines={1}
                >
                  {value}
                </Typography>
              </View>
            ))}
          </View>

          <HapticPressable
            onPress={() => setExplainerOpen(true)}
            feedback="selection"
            className="mt-4 flex-row items-center justify-between py-4"
            accessibilityRole="button"
          >
            <Typography weight="600" className="text-[15px] text-foreground">
              What&apos;s a Device Key?
            </Typography>
            <Ionicons
              name="chevron-forward"
              size={18}
              color={palette.fg(0.35)}
            />
          </HapticPressable>

          {myKey !== undefined && !mine && (
            <HapticPressable
              onPress={() => confirmRemove(phone, back)}
              disabled={remove.isPending}
              className="py-4"
              accessibilityRole="button"
            >
              <Typography weight="600" className="text-[15px] text-destructive">
                Remove this phone
              </Typography>
            </HapticPressable>
          )}
        </ScrollView>

        <FloatingBackButton onPress={back} />
      </View>

      <KeyExplainerModal
        visible={explainerOpen}
        onClose={() => setExplainerOpen(false)}
        subject="device"
      />
    </ScreenLayout>
  );
}

function addedOn(at: string | null): string {
  if (!at) return "With your Account";
  return new Date(at).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function shortKey(key: string): string {
  return key.length > 12 ? `${key.slice(0, 6)}…${key.slice(-4)}` : key;
}
