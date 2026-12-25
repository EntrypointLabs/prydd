import React, { useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { Typography } from "@/components/ui/atoms/Typography";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { PillButton } from "@/components/ui/kit";
import { Keypad } from "@/components/ui/molecules";
import { JarArt } from "@/components/jars/JarArt";
import { useBalances } from "@/hooks/useBalances";
import { useGroup } from "@/hooks/useGroups";
import { useSendExecutor } from "@/hooks/useSendExecutor";
import { apiClient } from "@/utils/apiClient";
import { formatMoney } from "@/utils/balances";
import { getUsdcMint } from "@/utils/cluster";
import { addMoneyFeeNote, dollarsToRaw } from "@/utils/groups";
import { SEED_DEMO } from "@/utils/devSeed";

/** Moves money from Cash into a group, as an ordinary send to its account. */
export default function GroupAddScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const queries = useQueryClient();
  const { data: group, refetch: refetchGroup } = useGroup(id);
  const { usdc } = useBalances();
  const { sendCrypto } = useSendExecutor();
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const mint = getUsdcMint();
  const fee = useQuery({
    queryKey: ["transfer-fee", group?.vaultAddress, mint],
    queryFn: () => apiClient.transferFee(group!.vaultAddress, mint),
    enabled: group?.status === "active",
    staleTime: 0,
  });
  const feeRaw = fee.data ?? 0n;

  if (!group)
    return (
      <FeatureScreen>
        <ActivityIndicator className="mt-24" />
      </FeatureScreen>
    );

  if (group.status !== "active")
    return (
      <Redirect href={{ pathname: "/groups/[id]", params: { id: group.id } }} />
    );

  const amount = Number(input || "0");
  const typedRaw = BigInt(dollarsToRaw(amount));
  const over = amount > usdc;

  const press = (key: string) => {
    setMessage(null);
    setInput((current) => {
      if (key === "backspace") return current.slice(0, -1);
      if (key === ".")
        return current.includes(".") ? current : `${current || "0"}.`;
      const next = current === "0" ? key : current + key;
      const [, cents] = next.split(".");
      return cents && cents.length > 2 ? current : next;
    });
  };

  const submit = async () => {
    if (SEED_DEMO) return router.back();
    setSending(true);
    const latest = await refetchGroup();
    if (latest.isError || latest.data?.status !== "active") {
      setSending(false);
      return setMessage("We could not check this group. Try again.");
    }
    const result = await sendCrypto(group.vaultAddress, input, {
      mint,
      decimals: 6,
      feeRaw,
    });
    setSending(false);
    if (result.status === "failed") {
      void fee.refetch();
      return setMessage(result.reason);
    }
    if (result.status === "cancelled") return;
    setTimeout(
      () => void queries.invalidateQueries({ queryKey: ["groups"] }),
      8_000
    );
    router.back();
  };

  return (
    <FeatureScreen
      scroll={false}
      footer={
        <PillButton
          title={`Add to ${group.name}`}
          onPress={() => void submit()}
          loading={sending}
          disabled={over || fee.isLoading || typedRaw <= feeRaw}
        />
      }
    >
      <View className="flex-row items-center gap-2.5">
        <JarArt art={group.art} size={36} />
        <Typography
          weight="600"
          numberOfLines={1}
          className="flex-1 text-[16px] text-ink"
        >
          {`To ${group.name}`}
        </Typography>
      </View>

      <View className="flex-1 items-center justify-center">
        <Typography
          accessibilityLiveRegion="polite"
          weight="700"
          numberOfLines={1}
          adjustsFontSizeToFit
          className={
            over ? "text-[56px] text-destructive" : "text-[56px] text-ink"
          }
        >
          ${input || "0"}
        </Typography>
        <Typography
          weight="500"
          className="mt-1 px-6 text-center text-[14px] text-foreground/55"
        >
          {over
            ? `You have $${formatMoney(usdc)} in Cash`
            : (addMoneyFeeNote(typedRaw, feeRaw) ??
              "From Cash. Everyone in the group can see it.")}
        </Typography>
        {message && (
          <Typography
            weight="500"
            className="mt-4 text-center text-[13px] text-destructive"
          >
            {message}
          </Typography>
        )}
      </View>

      <Keypad onKeyPress={press} />
    </FeatureScreen>
  );
}
