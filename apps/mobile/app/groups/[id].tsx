import React, { useCallback, useRef, useState } from "react";
import { ActivityIndicator, Alert, View } from "react-native";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import type { BottomSheetModal } from "@gorhom/bottom-sheet";
import { LayoutAnimationConfig } from "react-native-reanimated";

import BalanceView from "@/components/BalanceView";
import { Typography } from "@/components/ui/atoms/Typography";
import { ErrorState } from "@/components/ui/feature/ErrorState";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { PillButton } from "@/components/ui/kit";
import {
  PersonMark,
  SectionTitle,
  money,
  shortDate,
} from "@/components/groups/GroupParts";
import {
  GroupMoreSheet,
  LeaveGroupSheet,
  LeavingCard,
  MoreButton,
} from "@/components/groups/GroupLeave";
import { JarArt } from "@/components/jars/JarArt";
import { useGroup, useGroupSigner } from "@/hooks/useGroups";
import { apiErrorCode } from "@/utils/apiClient";
import { formatMoney } from "@/utils/balances";
import { usePalette } from "@/hooks/usePalette";
import { cn } from "@/utils/cn";
import {
  leaveKind,
  personLabel,
  rawToDollars,
  type GroupActivity,
  type GroupDetail,
  type GroupPaymentWaiting,
} from "@/utils/groups";
import { showToast } from "@/utils/toast";

export default function GroupScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { data: group, isPending, isError, error, refetch } = useGroup(id);
  if (isPending)
    return (
      <FeatureScreen>
        <ActivityIndicator className="mt-24" />
      </FeatureScreen>
    );
  // Gone, most often because this member's own leave just took effect.
  if (isError && apiErrorCode(error) === "GROUP_NOT_FOUND")
    return <BackToGroups />;
  if (isError)
    return (
      <ErrorState
        onRetry={() => void refetch()}
        onClose={() => router.back()}
      />
    );
  return <GroupView group={group} />;
}

function BackToGroups() {
  const router = useRouter();
  useFocusEffect(
    useCallback(() => {
      router.dismissTo("/groups");
    }, [router])
  );
  return null;
}

function GroupView({ group }: { group: GroupDetail }) {
  const router = useRouter();
  const signer = useGroupSigner();
  const [deciding, setDeciding] = useState<string | null>(null);
  const moreSheet = useRef<BottomSheetModal>(null);
  const leaveSheet = useRef<BottomSheetModal>(null);
  const balance = rawToDollars(group.balanceRaw);
  const left = money(group.myRemainingTodayRaw);
  const usedUp = group.myRemainingTodayRaw === "0";
  const active = group.status === "active";
  const creator = group.members.find((m) => m.isCreator);
  const theirs = group.waiting.filter((p) => !p.proposedBy.isMe && !p.myVote);
  const pending = group.waiting.filter((p) => p.proposedBy.isMe || p.myVote);
  const names = group.members.map(personLabel).join(", ");
  const kind = leaveKind(group);

  const decide = async (
    payment: GroupPaymentWaiting,
    decision: "approve" | "decline"
  ) => {
    setDeciding(payment.id);
    let outcome;
    try {
      outcome = await signer.decide(group, payment.id, decision);
    } finally {
      setDeciding(null);
    }
    if (outcome.status === "sent")
      showToast(
        decision === "approve" ? "Approved and sent" : "Declined",
        <Ionicons
          name={decision === "approve" ? "checkmark-circle" : "close-circle"}
          size={16}
          className={
            decision === "approve" ? "text-success" : "text-foreground"
          }
        />,
        { tone: decision === "approve" ? "success" : undefined }
      );
    else if (outcome.status === "failed")
      Alert.alert("That did not go through", outcome.message);
  };

  const confirmDecline = (payment: GroupPaymentWaiting) =>
    Alert.alert(
      `Decline ${money(payment.amountRaw)} to ${payment.recipientLabel}?`,
      group.memberCount === 2
        ? "Nothing is sent, and the request closes."
        : "Nothing is sent unless someone else in the group approves it.",
      [
        { text: "Keep it", style: "cancel" },
        {
          text: "Decline",
          style: "destructive",
          onPress: () => void decide(payment, "decline"),
        },
      ]
    );

  const finish = async () => {
    const outcome = await signer.finishSetup(group);
    if (outcome.status === "failed")
      Alert.alert("Setup did not finish", outcome.message);
  };

  const leave = async () => {
    const outcome = await signer.leave(group);
    if (outcome.status === "cancelled") return;
    if (outcome.status === "failed")
      return Alert.alert("That did not go through", outcome.message);
    leaveSheet.current?.dismiss();
    if (outcome.status === "closed") {
      showToast(
        "Group closed",
        <Ionicons name="checkmark-circle" size={16} className="text-success" />,
        { tone: "success" }
      );
      router.dismissTo("/groups");
      return;
    }
    showToast(
      "Asked to leave",
      <Ionicons name="time" size={16} className="text-foreground" />
    );
  };

  const confirmLeave = async () => {
    const outcome = await signer.confirmLeave(group);
    if (outcome.status === "sent")
      showToast(
        "Confirmed",
        <Ionicons name="checkmark-circle" size={16} className="text-success" />,
        { tone: "success" }
      );
    else if (outcome.status === "failed")
      Alert.alert("That did not go through", outcome.message);
  };

  return (
    <FeatureScreen
      action={
        active && !group.leaving ? (
          <MoreButton onPress={() => moreSheet.current?.present()} />
        ) : undefined
      }
      footer={
        active ? (
          <View className="flex-row gap-2.5">
            <PillButton
              className="flex-1"
              tone="quiet"
              title="Add money"
              onPress={() =>
                router.push({
                  pathname: "/groups/add",
                  params: { id: group.id },
                })
              }
            />
            <PillButton
              className="flex-1"
              title="Pay"
              disabled={group.balanceRaw === "0"}
              onPress={() =>
                router.push({
                  pathname: "/groups/pay",
                  params: { id: group.id },
                })
              }
            />
          </View>
        ) : undefined
      }
    >
      <View className="flex-row items-center gap-3">
        <JarArt art={group.art} size={56} />
        <View className="flex-1">
          <Typography
            accessibilityRole="header"
            weight="700"
            numberOfLines={2}
            className="text-[22px] leading-[27px] text-ink"
          >
            {group.name}
          </Typography>
          <Typography
            weight="500"
            numberOfLines={1}
            className="mt-0.5 text-[13px] text-foreground/50"
          >
            {names}
          </Typography>
        </View>
      </View>

      <View className="mt-7">
        {balance === null ? (
          <Typography variant="h3" weight="700">
            —
          </Typography>
        ) : (
          <BalanceView
            variant="h3"
            weight="700"
            amount={formatMoney(balance)}
          />
        )}
        {active && (
          <Typography
            weight="500"
            className="mt-1 text-[14px] text-foreground/55"
          >
            {usedUp
              ? "You have used today's limit. Bigger payments need one more OK."
              : `You can pay ${left} more alone today`}
          </Typography>
        )}
      </View>

      {!active && (
        <View className="mt-6 gap-3 rounded-[18px] bg-foreground/[0.04] p-4">
          <Typography
            weight="500"
            className="text-[13px] leading-[18px] text-foreground/70"
          >
            {creator?.isMe
              ? "Almost there. Finish setting up so everyone can add money and pay."
              : `Waiting for ${personLabel(creator ?? group.members[0])} to finish setting up.`}
          </Typography>
          {creator?.isMe && (
            <PillButton
              title="Finish setting up"
              loading={signer.busy}
              onPress={() => void finish()}
            />
          )}
        </View>
      )}

      {/* Fades in when a leave starts while the page is open, not on arrival. */}
      <LayoutAnimationConfig skipEntering>
        {group.leaving && (
          <LeavingCard
            leaving={group.leaving}
            now={new Date()}
            confirming={signer.busy}
            onConfirm={() => void confirmLeave()}
          />
        )}
      </LayoutAnimationConfig>

      {theirs.length > 0 && (
        <>
          <SectionTitle>Needs your OK</SectionTitle>
          <View className="gap-2.5">
            {theirs.map((payment) => (
              <WaitingCard key={payment.id} payment={payment}>
                <View className="mt-4 flex-row gap-2">
                  <PillButton
                    className="flex-1"
                    size="sm"
                    tone="quiet"
                    title="Decline"
                    disabled={!!deciding}
                    onPress={() => confirmDecline(payment)}
                  />
                  <PillButton
                    className="flex-1"
                    size="sm"
                    title="Approve"
                    loading={deciding === payment.id}
                    disabled={!!deciding}
                    onPress={() => void decide(payment, "approve")}
                  />
                </View>
              </WaitingCard>
            ))}
          </View>
        </>
      )}

      {pending.length > 0 && (
        <>
          <SectionTitle>Waiting for one more OK</SectionTitle>
          <View className="gap-2.5">
            {pending.map((payment) => (
              <WaitingCard key={payment.id} payment={payment}>
                {payment.myVote === "declined" && (
                  <Typography
                    weight="500"
                    className="mt-3 text-[13px] leading-[18px] text-foreground/60"
                  >
                    You declined. It still goes if someone else approves.
                  </Typography>
                )}
              </WaitingCard>
            ))}
          </View>
        </>
      )}

      {group.activity.length > 0 && (
        <>
          <SectionTitle>Activity</SectionTitle>
          {group.activity.map((row) => (
            <ActivityRow key={row.id} row={row} />
          ))}
        </>
      )}

      <GroupMoreSheet
        ref={moreSheet}
        closes={kind !== "leave"}
        onLeave={() => leaveSheet.current?.present()}
      />
      <LeaveGroupSheet
        ref={leaveSheet}
        kind={kind}
        balanceRaw={group.balanceRaw}
        waiting={group.waiting.length > 0}
        busy={signer.busy}
        onConfirm={() => void leave()}
        onClose={() => leaveSheet.current?.dismiss()}
      />
    </FeatureScreen>
  );
}

function WaitingCard({
  payment,
  children,
}: {
  payment: GroupPaymentWaiting;
  children?: React.ReactNode;
}) {
  const from = payment.proposedBy.isMe
    ? "You asked"
    : `${personLabel(payment.proposedBy)} asks`;
  return (
    <View className="rounded-[20px] bg-foreground/[0.04] p-4">
      <View className="flex-row items-start gap-3">
        <PersonMark person={payment.proposedBy} />
        <View className="flex-1">
          <Typography weight="600" className="text-[15px] text-ink">
            {`${from} to pay ${payment.recipientLabel}`}
          </Typography>
          <Typography
            weight="500"
            numberOfLines={2}
            className="mt-0.5 text-[13px] text-foreground/50"
          >
            {payment.note
              ? `${payment.note} · ${shortDate(payment.createdAt)}`
              : shortDate(payment.createdAt)}
          </Typography>
        </View>
        <Typography weight="700" className="text-[17px] text-ink">
          {money(payment.amountRaw)}
        </Typography>
      </View>
      {children}
    </View>
  );
}

function ActivityRow({ row }: { row: GroupActivity }) {
  const palette = usePalette();
  const unpaid = row.status === "declined" || row.status === "cancelled";
  const who = row.by.isMe ? "You" : personLabel(row.by);
  const detail =
    row.status === "waiting"
      ? "Waiting"
      : row.status === "cancelled"
        ? "Cancelled"
        : unpaid
          ? "Declined"
          : row.route === "shared"
            ? "Approved by two"
            : "Paid alone";
  return (
    <View className="flex-row items-center gap-3 py-3">
      <PersonMark person={row.by} />
      <View className="flex-1">
        <Typography
          weight="600"
          numberOfLines={1}
          className="text-[15px] text-ink"
        >
          {unpaid
            ? `${who} asked to pay ${row.recipientLabel}`
            : `${who} paid ${row.recipientLabel}`}
        </Typography>
        <View className="flex-row items-center gap-1">
          {unpaid && (
            <Ionicons name="close" size={12} color={palette.fg(0.45)} />
          )}
          <Typography weight="500" className="text-[12px] text-foreground/45">
            {`${shortDate(row.createdAt)} · ${detail}`}
          </Typography>
        </View>
      </View>
      <Typography
        weight="600"
        className={cn(
          "text-[15px]",
          unpaid ? "text-foreground/35 line-through" : "text-ink"
        )}
      >
        {`−${money(row.amountRaw)}`}
      </Typography>
    </View>
  );
}
