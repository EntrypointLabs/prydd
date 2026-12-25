import React from "react";
import { Linking, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";

import { Typography } from "@/components/ui/atoms/Typography";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { Illustration } from "@/components/ui/feature/Illustration";
import { PillButton } from "@/components/ui/kit/PillButton";
import { Pop } from "@/components/ui/motion/Pop";
import { Rise } from "@/components/ui/motion/Rise";
import { useNotices } from "@/hooks/useNotices";

const ART = { security: "risk", info: "error" } as const;

/** A notice in full, opened from its banner on Home. */
export default function NoticeScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const notice = useNotices().find((item) => item.id === id);
  const leave = () =>
    router.canGoBack() ? router.back() : router.replace("/(tabs)");
  const link = notice?.link;

  return (
    <FeatureScreen
      footer={
        <View className="gap-3">
          {link ? (
            <PillButton
              title={link.label}
              onPress={() => void Linking.openURL(link.url)}
            />
          ) : null}
          <PillButton
            title="Got it"
            tone={link ? "quiet" : "solid"}
            onPress={leave}
          />
        </View>
      }
    >
      {notice ? (
        <>
          <Pop>
            <Illustration name={ART[notice.kind]} size={150} />
          </Pop>
          <Rise index={1}>
            <Typography
              accessibilityRole="header"
              weight="700"
              className="mt-6 text-[30px] leading-[35px] tracking-[-0.7px] text-ink"
            >
              {notice.title}
            </Typography>
          </Rise>
          <View className="mt-4 gap-4">
            {notice.body.map((paragraph, index) => (
              <Rise key={index} index={2 + index}>
                <Typography
                  weight="500"
                  className="text-[16px] leading-[24px] text-foreground/70"
                >
                  {paragraph}
                </Typography>
              </Rise>
            ))}
          </View>
        </>
      ) : (
        <Typography
          weight="500"
          className="mt-6 text-[16px] leading-[24px] text-foreground/70"
        >
          This notice has ended.
        </Typography>
      )}
    </FeatureScreen>
  );
}
