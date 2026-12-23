import React from "react";
import { ActivityIndicator, View } from "react-native";
import { useRouter } from "expo-router";
import { StatusBar } from "expo-status-bar";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { WrappedStory } from "@/components/wrapped/WrappedStory";
import { useFeature } from "@/hooks/useFeature";
import { useWrapped } from "@/hooks/useWrapped";
import { hasWrapped, wrappedYearOnOffer } from "@/utils/wrapped";

/** The year-end story, full screen and black or white by design in either theme. */
export default function WrappedScreen() {
  const router = useRouter();
  // A link straight to this page must not outlive the switch that hides it.
  const enabled = useFeature("wrapped");
  const year = enabled ? wrappedYearOnOffer(new Date()) : null;
  const wrapped = useWrapped(year);

  const close = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace("/(tabs)" as never);
  };

  if (wrapped.data && hasWrapped(wrapped.data)) {
    return <WrappedStory stats={wrapped.data} onClose={close} />;
  }

  const waiting = year !== null && wrapped.isPending;
  return (
    <View className="flex-1 items-center justify-center bg-[#0A0A0A] px-8">
      <StatusBar style="light" />
      {waiting ? (
        <ActivityIndicator color="#FFFFFF" />
      ) : (
        <>
          <Typography
            weight="600"
            className="text-center text-[22px] leading-[28px] tracking-[-0.4px] text-white"
          >
            {wrapped.isError
              ? "Your Wrapped could not load"
              : "Your Wrapped is not ready yet"}
          </Typography>
          <Typography
            weight="500"
            className="mt-2 text-center text-[15px] leading-[21px] text-white/55"
          >
            {wrapped.isError
              ? "Check your connection and try again."
              : "Move money a few more times and your year will have a story."}
          </Typography>
          <View className="mt-8 flex-row gap-3">
            {wrapped.isError && (
              <HapticPressable
                accessibilityRole="button"
                onPress={() => void wrapped.refetch()}
                className="h-12 items-center justify-center rounded-full bg-white px-6"
              >
                <Typography weight="600" className="text-[15px] text-[#0A0A0A]">
                  Try again
                </Typography>
              </HapticPressable>
            )}
            <HapticPressable
              accessibilityRole="button"
              onPress={close}
              className="h-12 items-center justify-center rounded-full bg-white/[0.12] px-6"
            >
              <Typography weight="600" className="text-[15px] text-white">
                Close
              </Typography>
            </HapticPressable>
          </View>
        </>
      )}
    </View>
  );
}
