import { useEffect, useState } from "react";
import { Platform, ScrollView, View } from "react-native";
import { router } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import { ScreenLayout } from "@/components/ui/layout";
import { Typography } from "@/components/ui/atoms/Typography";
import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { GlassButton } from "@/components/ui/atoms/Glass";
import { KeyExplainerModal } from "@/components/ui/organisms/modals/KeyExplainerModal";
import { PhoneLinkArt } from "@/components/ui/organisms/phones/PhoneArt";
import { PhonesSection } from "@/components/ui/organisms/phones/PhonesSection";
import { usePhones, useThisPhoneKey } from "@/hooks/usePhones";
import { usePalette } from "@/hooks/usePalette";

const ADD_STEPS = [
  {
    title: "Sign in on the new phone",
    detail: "Install Prydd and use the same email",
  },
  {
    title: "Approve it here",
    detail: "This phone asks you with Face ID or a fingerprint",
  },
];

/**
 * The Device Key once it lives on more than one phone. Opened from the Device
 * Key card on Keys & Recovery; with a single phone that card has nowhere to go.
 */
export default function DeviceKeyScreen() {
  const palette = usePalette();
  const [explainerOpen, setExplainerOpen] = useState(false);
  const { data: phones } = usePhones();
  const { data: myKey } = useThisPhoneKey();

  // Removing the last other phone leaves nothing for this page to show.
  useEffect(() => {
    if (phones && phones.length < 2) router.back();
  }, [phones]);

  const other = phones?.find((p) => p.hardwarePublicKey !== myKey);

  return (
    <ScreenLayout>
      <View className="flex-1">
        <ScrollView className="flex-1" showsVerticalScrollIndicator={false}>
          <Typography
            weight="700"
            accessibilityRole="header"
            className="mt-4 text-[20px] text-foreground"
          >
            Device Key
          </Typography>
          <Typography
            weight="500"
            className="mt-2 text-[13px] leading-5 text-foreground/40"
          >
            Each of your phones holds its own copy.{"\n"}
            Either one can send money and approve changes.
          </Typography>

          <View className="mt-6">
            <PhoneLinkArt
              ready
              thisPlatform={Platform.OS === "ios" ? "ios" : "android"}
              otherPlatform={other?.platform ?? "ios"}
            />
          </View>

          <PhonesSection onInfo={() => setExplainerOpen(true)} />

          <Typography weight="600" className="mt-8 text-[15px] text-foreground">
            Add another phone
          </Typography>
          <View className="mt-1">
            {ADD_STEPS.map((step, i) => (
              <View
                key={step.title}
                className="flex-row items-center gap-4 border-b border-foreground/[0.06] py-4"
              >
                <View className="size-10 items-center justify-center rounded-full border border-foreground/10">
                  <Typography
                    weight="700"
                    className="text-[15px] text-foreground"
                  >
                    {i + 1}
                  </Typography>
                </View>
                <View className="flex-1 gap-0.5">
                  <Typography
                    weight="600"
                    className="text-[15px] text-foreground"
                  >
                    {step.title}
                  </Typography>
                  <Typography
                    weight="500"
                    className="text-[13px] leading-5 text-foreground/40"
                  >
                    {step.detail}
                  </Typography>
                </View>
              </View>
            ))}
          </View>

          <HapticPressable
            onPress={() => setExplainerOpen(true)}
            feedback="selection"
            className="mb-6 mt-2 flex-row items-center justify-between py-4"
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
        </ScrollView>

        <GlassButton
          radius={999}
          onPress={() =>
            router.canGoBack()
              ? router.back()
              : router.replace("/settings/keys-and-recovery" as never)
          }
          className="mt-2 h-14 w-14 items-center justify-center rounded-full"
          fallbackClassName="bg-card shadow-md shadow-black/10"
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <Ionicons name="chevron-back" size={22} color={palette.foreground} />
        </GlassButton>
      </View>

      <KeyExplainerModal
        visible={explainerOpen}
        onClose={() => setExplainerOpen(false)}
        subject="device"
      />
    </ScreenLayout>
  );
}
