import { useEffect, useRef } from "react";
import { ActivityIndicator, Platform, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import { GlassButton } from "@/components/ui/atoms/Glass";
import { ScreenLayout } from "@/components/ui/layout";
import { Typography } from "@/components/ui/atoms/Typography";
import HapticPressable from "@/components/ui/atoms/HapticPressable";
import {
  useApproveLink,
  useDeclineLink,
  useLinkRequests,
} from "@/hooks/usePhones";
import { usePalette } from "@/hooks/usePalette";
import { useToast } from "@/contexts/ToastContext";
import { trackFlow } from "@/utils/analytics";

const POINTS = [
  "It can send money and approve changes, just like this phone.",
  "This phone keeps working.",
  "You can remove it any time in Settings.",
];

/**
 * A phone that already approves lets a new one in. The Face ID or fingerprint
 * prompt is the stamp on Turnkey: this phone adds the new key itself.
 */
export default function ApprovePhoneScreen() {
  const palette = usePalette();
  const { showToast } = useToast();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data: requests, isLoading } = useLinkRequests();
  const approve = useApproveLink();
  const decline = useDeclineLink();
  const flow = useRef(trackFlow("phone_link_approve"));

  const request = requests?.find((r) => r.id === id);
  const busy = approve.isPending || decline.isPending;

  // Its own request, or one already decided or run out: nothing to do here.
  useEffect(() => {
    if (!isLoading && requests && !request && !busy && !approve.isSuccess) {
      router.replace("/(tabs)");
    }
  }, [isLoading, requests, request, busy, approve.isSuccess]);

  if (!request) {
    return (
      <ScreenLayout>
        <View className="flex-1 items-center justify-center">
          <ActivityIndicator color={palette.fg(0.4)} />
        </View>
      </ScreenLayout>
    );
  }

  const onApprove = () => {
    flow.current.started();
    approve.mutate(request, {
      onSuccess: () => {
        flow.current.succeeded();
        showToast(`${request.deviceName} can now use your Account`, undefined, {
          tone: "success",
        });
        router.replace("/(tabs)");
      },
      onError: (err) => {
        flow.current.failed(err);
        showToast("Couldn't approve it. Nothing was added.", undefined, {
          tone: "failed",
        });
      },
    });
  };

  const onDecline = () => {
    decline.mutate(request.id, {
      onSettled: () => router.replace("/(tabs)"),
    });
  };

  return (
    <ScreenLayout>
      <View className="flex-1 px-3">
        <GlassButton
          radius={999}
          onPress={() => router.back()}
          disabled={busy}
          className="size-10 items-center justify-center rounded-full"
          fallbackClassName="border border-foreground/[0.08] bg-card"
          accessibilityLabel="Go back"
        >
          <Ionicons name="chevron-back" size={20} color={palette.foreground} />
        </GlassButton>

        <Typography
          weight="700"
          className="mt-10 text-4xl leading-[40px] text-foreground"
        >
          {`Let ${request.deviceName} use your Account?`}
        </Typography>

        <View className="mt-8 flex-row items-center gap-3 rounded-3xl bg-foreground/[0.04] p-4">
          <View className="size-10 items-center justify-center rounded-2xl bg-primary">
            <Ionicons
              name="phone-portrait"
              size={20}
              color={palette.primaryForeground}
            />
          </View>
          <View>
            <Typography weight="600" className="text-base text-foreground">
              {request.deviceName}
            </Typography>
            <Typography weight="500" className="text-sm text-foreground/40">
              {askedAgo(request.createdAt)}
            </Typography>
          </View>
        </View>

        <View className="mt-6 gap-4">
          {POINTS.map((point) => (
            <View key={point} className="flex-row items-start gap-3">
              <Ionicons
                name="checkmark-circle"
                size={22}
                color={palette.foreground}
              />
              <Typography
                weight="500"
                className="flex-1 text-base leading-6 text-foreground/70"
              >
                {point}
              </Typography>
            </View>
          ))}
        </View>

        <View className="mt-8 flex-row items-start gap-3 rounded-3xl bg-warning/10 p-4">
          <Ionicons name="warning" size={20} color={palette.warning} />
          <Typography
            weight="500"
            className="flex-1 text-sm leading-5 text-foreground/70"
          >
            Only approve a phone you&apos;re holding. Prydd will never ask you
            to do this over a call or a message.
          </Typography>
        </View>
      </View>

      <View className="px-3 pb-2">
        <HapticPressable
          onPress={onApprove}
          disabled={busy}
          className="h-14 w-full flex-row items-center justify-center gap-2 rounded-full bg-primary"
        >
          {approve.isPending ? (
            <ActivityIndicator color={palette.primaryForeground} />
          ) : (
            <>
              <Ionicons
                name={Platform.OS === "ios" ? "scan" : "finger-print"}
                size={18}
                color={palette.primaryForeground}
              />
              <Typography
                weight="700"
                className="text-[15px] text-primary-foreground"
              >
                Approve
              </Typography>
            </>
          )}
        </HapticPressable>
        <HapticPressable
          onPress={onDecline}
          disabled={busy}
          className="mt-2 h-12 items-center justify-center"
        >
          <Typography weight="600" className="text-sm text-foreground/60">
            This isn&apos;t my phone
          </Typography>
        </HapticPressable>
      </View>
    </ScreenLayout>
  );
}

function askedAgo(createdAt: string): string {
  const minutes = Math.floor((Date.now() - Date.parse(createdAt)) / 60_000);
  if (minutes < 1) return "Asked just now";
  return minutes === 1 ? "Asked a minute ago" : `Asked ${minutes} minutes ago`;
}
