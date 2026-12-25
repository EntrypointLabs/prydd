import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, View } from "react-native";
import { router } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { ScreenLayout } from "@/components/ui/layout/ScreenLayout";
import { Typography } from "@/components/ui/atoms/Typography";
import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { PhoneLinkArt } from "@/components/ui/organisms/phones/PhoneArt";
import { DEVICE_RESTORE_KEY } from "@/hooks/useDeviceNeedsRestore";
import {
  PHONES_KEY,
  usePhones,
  useRequestLink,
  useThisPhoneKey,
} from "@/hooks/usePhones";
import { usePalette } from "@/hooks/usePalette";
import { usePasskey } from "@/hooks/usePasskey";
import { apiClient, apiErrorCode } from "@/utils/apiClient";
import { trackFlow } from "@/utils/analytics";

/**
 * The new phone asks a phone that already approves to let it in (ADR 0045).
 * Nothing is added until that phone says yes, so leaving here is safe: the
 * request runs out on its own.
 */
export default function LinkPhoneScreen() {
  const palette = usePalette();
  const queryClient = useQueryClient();
  const request = useRequestLink();
  const { data: phones } = usePhones();
  const { data: myKey } = useThisPhoneKey();
  const [error, setError] = useState<string | null>(null);
  const passkey = usePasskey();
  const flow = useRef(trackFlow("phone_link"));
  const started = useRef(false);

  const ask = () => {
    setError(null);
    flow.current.started();
    request.mutate(undefined, {
      onError: (err) => {
        if (apiErrorCode(err) === "ALREADY_LINKED") return;
        flow.current.failed(err, { step: "request" });
        setError(
          "Couldn't send the request. Check your connection and try again."
        );
      },
    });
  };

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    ask();
    // Asked once, on arrival. A retry is the Consumer's tap.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const requestId = request.data?.id;
  const { data: status } = useQuery({
    queryKey: ["devices", "link-request", requestId],
    queryFn: () => apiClient.getLinkRequestStatus(requestId!),
    enabled: !!requestId,
    refetchInterval: (query) =>
      query.state.data === undefined || query.state.data === "pending"
        ? 3_000
        : false,
  });

  const ready =
    status === "approved" || apiErrorCode(request.error) === "ALREADY_LINKED";

  useEffect(() => {
    if (!ready) return;
    flow.current.succeeded();
    void queryClient.invalidateQueries({ queryKey: DEVICE_RESTORE_KEY });
    void queryClient.invalidateQueries({ queryKey: PHONES_KEY });
  }, [ready, queryClient]);

  const other = phones?.find((p) => p.hardwarePublicKey !== myKey);
  const otherName =
    other?.name ??
    (other?.platform === "ios"
      ? "iPhone"
      : other?.platform === "android"
        ? "Android phone"
        : "other phone");

  // Signing in here with the other phone's passkey (the QR code) leaves none on
  // this phone, so without its own it would need the other phone to sign in
  // again or to pay on a store's website.
  const addPasskey = async () => {
    const added = await passkey.registerPasskey();
    if (added) router.replace("/(tabs)");
  };

  const closed = !ready && (status === "declined" || status === "expired");
  const statusLine = error
    ? error
    : status === "declined"
      ? `Your ${otherName} said no. Ask again if that was a mistake.`
      : status === "expired"
        ? "The request ran out. Ask again when you have both phones."
        : `Waiting for your ${otherName}`;

  return (
    <ScreenLayout>
      <View className="flex-1 items-center justify-center px-3">
        <PhoneLinkArt
          ready={ready}
          thisPlatform={Platform.OS === "ios" ? "ios" : "android"}
          otherPlatform={other?.platform ?? "ios"}
        />
        <Typography
          weight="700"
          accessibilityRole="header"
          className="mt-8 text-center text-[34px] leading-[38px] text-foreground"
        >
          {ready ? "This phone\nis ready" : `Approve on\nyour ${otherName}`}
        </Typography>
        <Typography
          weight="500"
          className="mt-3 px-4 text-center text-[15px] leading-[22px] text-foreground/50"
        >
          {ready
            ? `Add a passkey so this phone can sign in and pay on its own, without your ${otherName}.`
            : `Open Prydd on your ${otherName} and tap Approve to let this phone send.`}
        </Typography>
        {/* Kept in the layout once ready so the art does not jump. */}
        {ready ? (
          <View className="mt-6 h-10 items-center justify-center px-4">
            {passkey.error ? (
              <Typography
                weight="600"
                className="text-center text-[13px] text-foreground/60"
              >
                {"Couldn't add the passkey. Try again."}
              </Typography>
            ) : null}
          </View>
        ) : (
          <View className="mt-6 h-10 flex-row items-center gap-2 rounded-full bg-foreground/[0.05] px-4">
            {!closed && !error ? (
              <ActivityIndicator size="small" color={palette.fg(0.5)} />
            ) : (
              <Ionicons name="alert-circle" size={16} color={palette.fg(0.5)} />
            )}
            <Typography
              weight="600"
              className="shrink text-[13px] text-foreground/60"
            >
              {statusLine}
            </Typography>
          </View>
        )}
      </View>
      <View className="px-3 pb-2">
        {ready ? (
          <HapticPressable
            onPress={addPasskey}
            disabled={passkey.isRegistering}
            className="h-14 w-full items-center justify-center rounded-full bg-primary"
          >
            {passkey.isRegistering ? (
              <ActivityIndicator color={palette.primaryForeground} />
            ) : (
              <Typography
                weight="700"
                className="text-[15px] text-primary-foreground"
              >
                Add a passkey
              </Typography>
            )}
          </HapticPressable>
        ) : closed || error ? (
          <HapticPressable
            onPress={ask}
            disabled={request.isPending}
            className="h-14 w-full items-center justify-center rounded-full bg-primary"
          >
            <Typography
              weight="700"
              className="text-[15px] text-primary-foreground"
            >
              Ask again
            </Typography>
          </HapticPressable>
        ) : (
          <HapticPressable
            onPress={() => router.replace("/(tabs)")}
            className="h-14 w-full items-center justify-center rounded-full bg-foreground/[0.06]"
          >
            <Typography weight="700" className="text-[15px] text-foreground">
              Later
            </Typography>
          </HapticPressable>
        )}
        {ready ? (
          <HapticPressable
            onPress={() => router.replace("/(tabs)")}
            disabled={passkey.isRegistering}
            className="mt-2 h-12 items-center justify-center"
          >
            <Typography weight="600" className="text-sm text-foreground/60">
              Later
            </Typography>
          </HapticPressable>
        ) : (
          <HapticPressable
            onPress={() => router.push("/settings/restore-device")}
            className="mt-2 h-12 items-center justify-center"
          >
            <Typography weight="600" className="text-sm text-foreground/60">
              {`Don't have your ${otherName}?`}
            </Typography>
          </HapticPressable>
        )}
      </View>
    </ScreenLayout>
  );
}
