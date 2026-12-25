import React, { useState } from "react";
import { ActivityIndicator, TextInput, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { Typography } from "@/components/ui/atoms/Typography";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { PillButton } from "@/components/ui/kit";
import { Keypad } from "@/components/ui/molecules";
import { money } from "@/components/groups/GroupParts";
import { JarArt } from "@/components/jars/JarArt";
import { useGroup, useGroupSigner } from "@/hooks/useGroups";
import { usePalette } from "@/hooks/usePalette";
import { apiClient, apiErrorStatus } from "@/utils/apiClient";
import { SEED_DEMO } from "@/utils/devSeed";
import {
  dollarsToRaw,
  looksLikeAddress,
  normaliseName,
  personLabel,
  type GroupDetail,
} from "@/utils/groups";
import { showToast } from "@/utils/toast";

type Recipient = {
  label: string;
  name?: string;
  address?: string;
  expectedAddress?: string;
};

/** Pays out of a group: alone within the daily limit, or asks the others. */
export default function GroupPayScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data: group } = useGroup(id);
  const [to, setTo] = useState<Recipient | null>(null);
  if (!group)
    return (
      <FeatureScreen>
        <ActivityIndicator className="mt-24" />
      </FeatureScreen>
    );
  return to ? (
    <Amount group={group} to={to} onChangeTo={() => setTo(null)} />
  ) : (
    <ChooseRecipient group={group} onChosen={setTo} />
  );
}

function ChooseRecipient({
  group,
  onChosen,
}: {
  group: GroupDetail;
  onChosen: (to: Recipient) => void;
}) {
  const palette = usePalette();
  const [typed, setTyped] = useState("");
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const next = async () => {
    const value = typed.trim();
    if (!value) return;
    setError(null);
    if (looksLikeAddress(value)) {
      onChosen({
        label: `${value.slice(0, 4)}…${value.slice(-4)}`,
        address: value,
      });
      return;
    }
    const handle = normaliseName(value);
    setChecking(true);
    try {
      const found = SEED_DEMO
        ? { address: `Demo${handle}` }
        : await apiClient.lookupPryddName(handle);
      onChosen({
        label: `@${handle}`,
        name: handle,
        expectedAddress: found.address,
      });
    } catch (e) {
      setError(
        apiErrorStatus(e) === 404
          ? `No one has the name @${handle}`
          : `Could not check @${handle}. Try again.`
      );
    } finally {
      setChecking(false);
    }
  };

  return (
    <FeatureScreen
      avoidKeyboard
      footer={
        <PillButton
          title="Continue"
          loading={checking}
          disabled={!typed.trim()}
          onPress={() => void next()}
        />
      }
    >
      <From group={group} />
      <Typography
        accessibilityRole="header"
        weight="700"
        className="mt-6 text-[28px] leading-[34px] tracking-[-0.4px] text-ink"
      >
        Who are you paying?
      </Typography>
      <View className="mt-5 h-14 flex-row items-center rounded-[18px] bg-foreground/[0.04] px-4">
        <TextInput
          value={typed}
          onChangeText={(t) => {
            setTyped(t);
            setError(null);
          }}
          onSubmitEditing={() => void next()}
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="@name or wallet address"
          placeholderTextColor={palette.fg(0.35)}
          accessibilityLabel="Prydd name or wallet address"
          returnKeyType="next"
          className="flex-1 font-inter-semibold text-[17px] text-ink"
        />
      </View>
      {error && (
        <Typography
          weight="500"
          className="mt-1.5 text-[12px] text-destructive"
        >
          {error}
        </Typography>
      )}
    </FeatureScreen>
  );
}

function Amount({
  group,
  to,
  onChangeTo,
}: {
  group: GroupDetail;
  to: Recipient;
  onChangeTo: () => void;
}) {
  const router = useRouter();
  const palette = usePalette();
  const signer = useGroupSigner();
  const [input, setInput] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const amount = Number(input || "0");
  const raw = BigInt(dollarsToRaw(amount));
  const balance = BigInt(group.balanceRaw);
  const remaining = BigInt(group.myRemainingTodayRaw);
  const over = raw > balance;
  const alone = raw <= remaining;
  const others = group.members.filter((m) => !m.isMe);
  const approver =
    others.length === 1 ? personLabel(others[0]) : "one of the others";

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
    setMessage(null);
    const outcome = await signer.pay(group, {
      recipientName: to.name,
      recipientAddress: to.address,
      expectedAddress: to.expectedAddress,
      amountRaw: String(raw),
    });
    if (outcome.status === "failed") return setMessage(outcome.message);
    if (outcome.status === "cancelled") return;
    const asked = outcome.route === "shared";
    showToast(
      asked ? "Sent for approval" : "Sent",
      <Ionicons
        name={asked ? "time" : "checkmark-circle"}
        size={16}
        className={asked ? "text-foreground" : "text-success"}
      />,
      { tone: asked ? undefined : "success" }
    );
    router.back();
  };

  const line = over
    ? `The group has ${money(group.balanceRaw)}`
    : raw === 0n
      ? `You can pay ${money(group.myRemainingTodayRaw)} alone today`
      : alone
        ? `Goes now. ${money(String(remaining - raw))} of your limit left today.`
        : `Over your daily limit, so ${approver} approves before it goes.`;

  return (
    <FeatureScreen
      scroll={false}
      footer={
        <PillButton
          title={
            raw === 0n || alone
              ? `Pay ${money(String(raw))}`
              : `Ask to pay ${money(String(raw))}`
          }
          loading={signer.busy}
          disabled={raw === 0n || over}
          onPress={() => void submit()}
        />
      }
    >
      <From group={group} />
      <HapticPressable
        accessibilityRole="button"
        accessibilityLabel={`Paying ${to.label}. Change`}
        onPress={onChangeTo}
        className="mt-4 h-11 flex-row items-center gap-2 self-start rounded-full bg-foreground/[0.05] px-4"
      >
        <Typography weight="600" className="text-[14px] text-ink">
          {`To ${to.label}`}
        </Typography>
        <Ionicons name="chevron-down" size={14} color={palette.fg(0.5)} />
      </HapticPressable>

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
          className={
            over
              ? "mt-3 px-6 text-center text-[14px] text-destructive"
              : "mt-3 px-6 text-center text-[14px] text-foreground/55"
          }
        >
          {line}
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

function From({ group }: { group: GroupDetail }) {
  return (
    <View className="flex-row items-center gap-2.5">
      <JarArt art={group.art} size={36} />
      <Typography
        weight="600"
        numberOfLines={1}
        className="flex-1 text-[16px] text-ink"
      >
        {`From ${group.name}`}
      </Typography>
    </View>
  );
}
