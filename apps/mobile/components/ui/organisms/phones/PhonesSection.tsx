import { ActivityIndicator, Alert, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { usePalette } from "@/hooks/usePalette";
import { usePhones, useRemovePhone, useThisPhoneKey } from "@/hooks/usePhones";
import { useToast } from "@/contexts/ToastContext";
import type { DeviceView } from "@/utils/apiClient";

/** The phones that approve for the Account, once there is more than one. */
export function PhonesSection() {
  const palette = usePalette();
  const { showToast } = useToast();
  const { data: phones } = usePhones();
  const { data: myKey } = useThisPhoneKey();
  const remove = useRemovePhone();

  if (!phones || phones.length < 2) return null;

  const confirmRemove = (phone: DeviceView) => {
    const name = phone.name ?? "this phone";
    Alert.alert(
      `Remove ${name}?`,
      "It will no longer be able to send or approve for your Account.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Remove",
          style: "destructive",
          onPress: () =>
            remove.mutate(phone, {
              onSuccess: () =>
                showToast(`${name} was removed`, undefined, {
                  tone: "success",
                }),
              onError: () =>
                showToast("Couldn't remove it. Try again.", undefined, {
                  tone: "failed",
                }),
            }),
        },
      ]
    );
  };

  return (
    <View className="mt-8">
      <Typography weight="600" className="text-[15px] text-foreground">
        Your phones
      </Typography>
      <View className="mt-2">
        {phones.map((phone) => {
          const mine = phone.hardwarePublicKey === myKey;
          const removing =
            remove.isPending && remove.variables?.id === phone.id;
          return (
            <View key={phone.id} className="flex-row items-center gap-3 py-4">
              <Ionicons
                name="phone-portrait"
                size={17}
                color={palette.foreground}
              />
              <View className="flex-1">
                <Typography
                  weight="600"
                  className="text-[15px] text-foreground"
                >
                  {phone.name ?? "Phone"}
                </Typography>
                <Typography
                  weight="500"
                  className="text-[13px] text-foreground/40"
                >
                  {mine ? "This phone" : added(phone.addedAt)}
                </Typography>
              </View>
              {mine ? null : removing ? (
                <ActivityIndicator size="small" color={palette.fg(0.4)} />
              ) : (
                <HapticPressable
                  onPress={() => confirmRemove(phone)}
                  disabled={remove.isPending}
                  className="px-1 py-2"
                  accessibilityLabel={`Remove ${phone.name ?? "phone"}`}
                >
                  <Typography
                    weight="600"
                    className="text-[13px] text-destructive"
                  >
                    Remove
                  </Typography>
                </HapticPressable>
              )}
            </View>
          );
        })}
      </View>
    </View>
  );
}

function added(at: string | null): string {
  if (!at) return "";
  const days = Math.floor((Date.now() - Date.parse(at)) / 86_400_000);
  if (days < 1) return "Added today";
  if (days === 1) return "Added yesterday";
  return `Added ${new Date(at).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
  })}`;
}
