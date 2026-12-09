import React, { useCallback, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, View } from "react-native";
import { useQuery } from "@tanstack/react-query";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { IconSymbol } from "@/components/ui/atoms/IconSymbol";
import { Typography } from "@/components/ui/atoms/Typography";
import { useContacts } from "@/hooks/useContacts";
import { usePalette } from "@/hooks/usePalette";
import type { ActivityEntry } from "@/utils/activity";
import { apiClient } from "@/utils/apiClient";
import { MY_NAME_KEY } from "@/utils/names";
import { receiptContent } from "@/utils/receipt";
import { PaperReceipt } from "./PaperReceipt";

/**
 * The share action at the foot of an Activity detail sheet. It keeps the
 * receipt mounted off screen so it is already drawn when the Consumer taps,
 * then hands a picture of it to the system share sheet.
 */
export function ShareReceiptButton({ item }: { item: ActivityEntry }) {
  const { contacts } = useContacts();
  const palette = usePalette();
  const receipt = useRef<View>(null);
  const [sharing, setSharing] = useState(false);
  const mine = useQuery({
    queryKey: MY_NAME_KEY,
    queryFn: () => apiClient.getMyName(),
  });
  const me = mine.data?.name?.name ?? null;

  const content = useMemo(
    () =>
      receiptContent(item, {
        nameOf: (address) =>
          contacts.find((c) => c.address === address)?.name ?? null,
        me,
      }),
    [item, contacts, me]
  );

  const share = useCallback(async () => {
    setSharing(true);
    try {
      // Loaded on tap: a binary built before these native modules existed
      // must still open the sheet and fail here instead of at import.
      /* eslint-disable @typescript-eslint/no-require-imports */
      const { captureRef } =
        require("react-native-view-shot") as typeof import("react-native-view-shot");
      const Sharing = require("expo-sharing") as typeof import("expo-sharing");
      /* eslint-enable @typescript-eslint/no-require-imports */
      const uri = await captureRef(receipt, {
        format: "png",
        quality: 1,
        fileName: "prydd-receipt",
      });
      await Sharing.shareAsync(uri, {
        mimeType: "image/png",
        UTI: "public.png",
      });
    } catch {
      Alert.alert("Could not share this receipt", "Please try again.");
    } finally {
      setSharing(false);
    }
  }, []);

  if (!content) return null;

  return (
    <>
      <HapticPressable
        onPress={share}
        disabled={sharing}
        accessibilityRole="button"
        accessibilityLabel="Share receipt"
        accessibilityState={{ busy: sharing }}
        className="h-14 w-full flex-row items-center justify-center gap-2 rounded-full bg-foreground/5"
      >
        {sharing ? (
          <ActivityIndicator size="small" color={palette.foreground} />
        ) : (
          <IconSymbol
            name="square.and.arrow.up"
            size={18}
            weight="semibold"
            color={palette.foreground}
          />
        )}
        <Typography weight="600" className="text-[15px] text-foreground">
          Share receipt
        </Typography>
      </HapticPressable>

      <View pointerEvents="none" className="absolute left-[-10000px] top-0">
        <View ref={receipt} collapsable={false}>
          <PaperReceipt content={content} />
        </View>
      </View>
    </>
  );
}
