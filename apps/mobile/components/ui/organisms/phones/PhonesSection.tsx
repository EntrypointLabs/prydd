import { useRef, useState } from "react";
import { ActivityIndicator, Alert, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import type { PopoverAnchor } from "@/components/ui/molecules/ContactActionsPopover";
import { KeyActionsPopover } from "@/components/ui/molecules/KeyActionsPopover";
import { usePalette } from "@/hooks/usePalette";
import { usePhones, useRemovePhone, useThisPhoneKey } from "@/hooks/usePhones";
import { useToast } from "@/contexts/ToastContext";
import type { DeviceView } from "@/utils/apiClient";
import { phoneColor } from "@/utils/keyColors";

/** The phones that approve for the Account, once there is more than one. */
export function PhonesSection({
  onInfo,
}: {
  onInfo: (phone: DeviceView) => void;
}) {
  const { data: phones } = usePhones();
  const { data: myKey } = useThisPhoneKey();
  const { remove, confirmRemove } = useConfirmRemovePhone();
  const [menu, setMenu] = useState<{
    anchor: PopoverAnchor;
    phone: DeviceView;
  } | null>(null);

  if (!phones || phones.length < 2) return null;

  const ordered = orderPhones(phones, myKey);

  return (
    <View className="mt-8">
      <View className="flex-row items-center gap-2">
        <Typography weight="600" className="text-[15px] text-foreground">
          Your phones
        </Typography>
        <View className="rounded-full bg-foreground/5 px-2 py-0.5">
          <Typography weight="500" className="text-sm text-foreground/50">
            {phones.length}
          </Typography>
        </View>
      </View>

      <View className="mt-2">
        {ordered.map((phone, index) => (
          <PhoneRow
            key={phone.id}
            phone={phone}
            color={phoneColor(index)}
            mine={phone.hardwarePublicKey === myKey}
            removing={remove.isPending && remove.variables?.id === phone.id}
            onMenu={(anchor) => setMenu({ anchor, phone })}
          />
        ))}
      </View>

      <KeyActionsPopover
        visible={menu !== null}
        anchor={menu?.anchor ?? null}
        onClose={() => setMenu(null)}
        onInfo={() => menu && onInfo(menu.phone)}
        onDelete={
          menu &&
          myKey !== undefined &&
          menu.phone.hardwarePublicKey !== myKey &&
          !remove.isPending
            ? () => confirmRemove(menu.phone)
            : undefined
        }
        deleteLabel="Remove phone"
      />
    </View>
  );
}

/** This phone first, so it always takes the first colour. */
export function orderPhones(
  phones: DeviceView[],
  myKey: string | null | undefined
): DeviceView[] {
  return [...phones].sort(
    (a, b) =>
      Number(b.hardwarePublicKey === myKey) -
      Number(a.hardwarePublicKey === myKey)
  );
}

export function useConfirmRemovePhone() {
  const { showToast } = useToast();
  const remove = useRemovePhone();

  const confirmRemove = (phone: DeviceView, onRemoved?: () => void) => {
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
              onSuccess: () => {
                showToast(`${name} was removed`, undefined, {
                  tone: "success",
                });
                onRemoved?.();
              },
              onError: () =>
                showToast("Couldn't remove it. Try again.", undefined, {
                  tone: "failed",
                }),
            }),
        },
      ]
    );
  };

  return { remove, confirmRemove };
}

function PhoneRow({
  phone,
  color,
  mine,
  removing,
  onMenu,
}: {
  phone: DeviceView;
  color: string;
  mine: boolean;
  removing: boolean;
  onMenu: (anchor: PopoverAnchor) => void;
}) {
  const palette = usePalette();
  const trigger = useRef<View>(null);

  const open = () => {
    trigger.current?.measureInWindow((x, y, width, height) =>
      onMenu({ x, y, width, height })
    );
  };

  return (
    <View className="flex-row items-center gap-3 py-4">
      <Ionicons
        name={
          phone.platform === "ios"
            ? "logo-apple"
            : phone.platform === "android"
              ? "logo-android"
              : "phone-portrait"
        }
        size={17}
        color={color}
      />
      <Typography
        weight="600"
        className="shrink text-[15px] text-foreground"
        numberOfLines={1}
      >
        {phone.name ?? "Phone"}
      </Typography>
      {mine && (
        <View className="rounded-full bg-foreground/5 px-2 py-0.5">
          <Typography weight="500" className="text-xs text-foreground/50">
            This phone
          </Typography>
        </View>
      )}

      <Typography
        weight="600"
        className="flex-1 text-right text-[13px] text-foreground/40"
        numberOfLines={1}
      >
        {added(phone.addedAt)}
      </Typography>

      {removing ? (
        <ActivityIndicator size="small" color={palette.fg(0.4)} />
      ) : (
        <View ref={trigger} collapsable={false}>
          <HapticPressable
            onPress={open}
            className="px-1"
            accessibilityLabel={`${phone.name ?? "Phone"} options`}
          >
            <Ionicons
              name="ellipsis-horizontal"
              size={17}
              color={palette.fg(0.25)}
            />
          </HapticPressable>
        </View>
      )}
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
