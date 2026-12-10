import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import { GlassButton } from "@/components/ui/atoms/Glass";
import { ScreenLayout } from "@/components/ui/layout";
import { Typography } from "@/components/ui/atoms/Typography";
import { Wash } from "@/components/ui/organisms/home/StatusCard";
import HapticPressable from "@/components/ui/atoms/HapticPressable";
import {
  useApproveLink,
  useDeclineLink,
  useLinkRequests,
} from "@/hooks/usePhones";
import { usePalette } from "@/hooks/usePalette";
import { useToast } from "@/contexts/ToastContext";
import { trackFlow } from "@/utils/analytics";
import { apiErrorCode } from "@/utils/apiClient";

/**
 * A phone that already approves lets a new one in. The Face ID or fingerprint
 * prompt is the stamp on Turnkey: this phone adds the new key itself.
 */
export default function ApprovePhoneScreen() {
  const palette = usePalette();
  const { showToast } = useToast();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data: requests, isFetching, isFetchedAfterMount } = useLinkRequests();
  const approve = useApproveLink();
  const decline = useDeclineLink();
  const flow = useRef(trackFlow("phone_link_approve"));

  const request = requests?.find((r) => r.id === id);
  const busy = approve.isPending || decline.isPending;

  // Its own request, or one already decided or run out: nothing to do here.
  // Judged on a fresh read, since a list cached before the push arrived
  // would not have this request yet.
  useEffect(() => {
    const fresh = isFetchedAfterMount && !isFetching;
    if (fresh && requests && !request && !busy && !approve.isSuccess) {
      router.replace("/(tabs)");
    }
  }, [
    isFetchedAfterMount,
    isFetching,
    requests,
    request,
    busy,
    approve.isSuccess,
  ]);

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
        showToast(
          apiErrorCode(err) === "REQUEST_CLOSED"
            ? "This request has closed. Ask again from the new phone."
            : "Couldn't approve it. Try again.",
          undefined,
          { tone: "failed" }
        );
      },
    });
  };

  const onDecline = () => {
    decline.mutate(request, {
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
          accessibilityRole="header"
          className="mt-8 text-[40px] leading-[42px] text-foreground"
        >
          {`Let ${request.deviceName} use your Account?`}
        </Typography>

        <RequestCard
          name={request.deviceName}
          platform={request.platform}
          createdAt={request.createdAt}
          expiresAt={request.expiresAt}
        />

        <Typography
          weight="500"
          className="mt-6 text-[15px] leading-6 text-foreground/50"
        >
          {`${request.deviceName} will be able to send money and approve changes, just like this phone. Prydd never asks for this on a call or in a message.`}
        </Typography>
      </View>

      <View className="gap-2 px-3 pb-2">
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
          className="h-12 items-center justify-center"
        >
          {decline.isPending ? (
            <ActivityIndicator color={palette.foreground} />
          ) : (
            <Typography
              weight="600"
              className="text-[15px] text-foreground underline"
            >
              This isn&apos;t my phone
            </Typography>
          )}
        </HapticPressable>
      </View>
    </ScreenLayout>
  );
}

/**
 * Who is asking and how long the ask stays open, the way a bank shows a login
 * to confirm. The clock is there so a request nobody expected is easy to let
 * run out.
 */
function RequestCard({
  name,
  platform,
  createdAt,
  expiresAt,
}: {
  name: string;
  platform: "ios" | "android";
  createdAt: string;
  expiresAt: string;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  const left = Math.max(0, Date.parse(expiresAt) - now);
  const minutes = Math.floor(left / 60_000);
  const seconds = Math.floor((left % 60_000) / 1_000);

  return (
    <View className="mt-6 flex-row items-center gap-3 overflow-hidden rounded-3xl p-4">
      <Wash scene="phone" />
      <View className="size-11 items-center justify-center rounded-2xl bg-white/60">
        <Ionicons
          name={platform === "ios" ? "logo-apple" : "logo-android"}
          size={22}
          color="#0E0F0C"
        />
      </View>
      <View className="flex-1">
        <Typography
          weight="600"
          className="text-base text-[#0E0F0C]"
          numberOfLines={1}
        >
          {name}
        </Typography>
        <Typography weight="500" className="text-[13px] text-[#0E0F0C]/60">
          {askedAgo(createdAt, now)}
        </Typography>
      </View>
      <View className="items-end">
        <Typography
          weight="700"
          className="text-base tabular-nums text-[#0E0F0C]"
        >
          {`${minutes}:${String(seconds).padStart(2, "0")}`}
        </Typography>
        <Typography weight="500" className="text-[13px] text-[#0E0F0C]/60">
          left to answer
        </Typography>
      </View>
    </View>
  );
}

function askedAgo(createdAt: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(createdAt)) / 60_000);
  if (minutes < 1) return "Asked just now";
  return minutes === 1 ? "Asked a minute ago" : `Asked ${minutes} minutes ago`;
}
