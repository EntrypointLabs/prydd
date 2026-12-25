import React, { useState } from "react";
import { ActivityIndicator, Alert, Share, View } from "react-native";
import { Image } from "expo-image";
import { useRouter } from "expo-router";
import * as Haptics from "expo-haptics";

import { RingedMark } from "@/components/ui/atoms/RingedMark";
import { Toggle } from "@/components/ui/atoms/Toggle";
import { Typography } from "@/components/ui/atoms/Typography";
import { ComingSoonButton } from "@/components/ui/feature/FeatureIntro";
import { Footnote } from "@/components/ui/kit/Footnote";
import { PillButton } from "@/components/ui/kit/PillButton";
import { Reveal } from "@/components/ui/motion/Reveal";
import { Rise } from "@/components/ui/motion/Rise";
import { RollingText } from "@/components/ui/motion/RollingText";
import {
  Card,
  CardRule,
  CardTitle,
  CopyRow,
  SheetPanel,
} from "@/components/ui/organisms/naira/parts";
import { useDisplayRates } from "@/hooks/useDisplayRates";
import {
  useAutoConvert,
  useConvertNamedAccount,
  useNamedAccount,
  useNamedAccountOpening,
  useOpenNamedAccount,
} from "@/hooks/useNamedAccount";
import { usePalette } from "@/hooks/usePalette";
import { useSheetScale } from "@/hooks/useSheetScale";
import { analytics } from "@/utils/analytics";
import { currencyFlagUrl } from "@/utils/currencies";
import { displayMoney } from "@/utils/display-money";
import { fiatErrorMessage } from "@/utils/fiat";
import {
  heldNaira,
  nairaAsDollars,
  namedAccountOffered,
  type HeldNaira,
  type NamedAccount,
} from "@/utils/named-account";
import { userMessage } from "@/utils/userError";

const TITLE = "Naira bank account";
const SUBTITLE = "Accept transfers from any Nigerian bank";

const CONVERTS = require("@/assets/icons/naira-to-dollars.png");
const ANY_BANK = require("@/assets/icons/any-bank.png");
const OWN_NAME = require("@/assets/icons/own-name.png");

function errorMessage(error: unknown): string {
  return fiatErrorMessage(error) ?? userMessage(error);
}

/**
 * The Consumer's own naira account, in whichever state it is: not offered,
 * ready to create, opening, or open with its details and balance.
 * `onLeave` closes the sheet it sits in before going to another screen.
 */
export function NamedAccountPanel({ onLeave }: { onLeave: () => void }) {
  const router = useRouter();
  const palette = usePalette();
  const query = useNamedAccount({ watching: true });
  const opening = useNamedAccountOpening();
  const view = query.data;
  const account = view?.account ?? null;

  if (query.isPending) {
    return (
      <SheetPanel>
        <View className="mt-16 items-center">
          <ActivityIndicator size="small" color={palette.foreground} />
        </View>
      </SheetPanel>
    );
  }
  if (!view) {
    return (
      <Notice
        title="We couldn't load your account"
        body="Check your connection and try again."
        action={{
          title: "Try again",
          onPress: () => void query.refetch(),
          loading: query.isFetching,
        }}
      />
    );
  }
  if (account?.status === "enabled") {
    return <AccountDetails account={account} />;
  }
  if (account?.status === "opening" || opening.pending) return <Opening />;
  if (account?.status === "disabled") {
    return (
      <Notice
        title="Your naira account is paused"
        body="Payments to it may be sent back. Our support team can tell you why."
        action={{
          title: "Contact support",
          onPress: () => {
            onLeave();
            router.push("/settings/support");
          },
        }}
      />
    );
  }
  if (account?.status === "closed") {
    return (
      <Notice
        title="Your naira account was closed"
        body="It can't be reopened, but you can still add naira by bank transfer."
        action={{
          title: "Add naira",
          onPress: () => {
            onLeave();
            router.push("/add-naira");
          },
        }}
      />
    );
  }
  return (
    <CreateAccount
      offered={namedAccountOffered(view)}
      verified={view.verified}
      onLeave={onLeave}
    />
  );
}

function Notice({
  title,
  body,
  action,
}: {
  title: string;
  body: string;
  action?: { title: string; onPress: () => void; loading?: boolean };
}) {
  const { pt, text } = useSheetScale();
  return (
    <SheetPanel>
      <Rise>
        <Card>
          <CardTitle title={title} subtitle={body} />
          {action ? (
            <PillButton
              title={action.title}
              tone="quiet"
              size="sm"
              className="bg-[#F6F6F6] dark:bg-muted"
              style={{ marginTop: pt(20), height: pt(36) }}
              textStyle={text("body")}
              loading={action.loading}
              onPress={action.onPress}
            />
          ) : null}
        </Card>
      </Rise>
    </SheetPanel>
  );
}

function CreateAccount({
  offered,
  verified,
  onLeave,
}: {
  offered: boolean;
  verified: boolean;
  onLeave: () => void;
}) {
  const router = useRouter();
  const open = useOpenNamedAccount();
  const { error } = useNamedAccountOpening();
  const [autoConvert, setAutoConvert] = useState(true);
  const { pt, text } = useSheetScale();

  const create = () => {
    if (verified) {
      open.mutate(autoConvert);
      return;
    }
    onLeave();
    router.push({
      pathname: "/verify-identity",
      params: { for: "naira-account", autoConvert: autoConvert ? "1" : "0" },
    });
  };

  return (
    <SheetPanel
      footer={
        <View className="gap-3">
          {error ? (
            <Footnote tone="error" className="text-center">
              {errorMessage(error)}
            </Footnote>
          ) : null}
          {offered ? (
            <PillButton
              title="Create account"
              style={{ height: pt(48) }}
              textStyle={text("action")}
              onPress={create}
            />
          ) : (
            <ComingSoonButton
              feature="naira_account"
              style={{ height: pt(48) }}
              textStyle={text("action")}
            />
          )}
        </View>
      }
    >
      <Rise>
        <Card
          strip={
            <AutoConvertRow value={autoConvert} onChange={setAutoConvert} />
          }
        >
          <NairaFlag />
          <CardTitle title={TITLE} subtitle={SUBTITLE} />
          <CardRule gap={24} />
          <View style={{ gap: pt(24) }}>
            <Benefit
              icon={CONVERTS}
              text={
                autoConvert
                  ? "Get paid in naira and automatically receive dollars"
                  : "Get paid in naira and move it to dollars when you want"
              }
            />
            <Benefit
              icon={ANY_BANK}
              text="Receive payments from anyone with a bank account"
            />
            <Benefit
              icon={OWN_NAME}
              text={
                verified
                  ? "Opens in your own name, for you to keep"
                  : "Quick setup in your own name with one BVN check"
              }
            />
          </View>
        </Card>
      </Rise>
    </SheetPanel>
  );
}

function Opening() {
  const palette = usePalette();
  const { text } = useSheetScale();
  return (
    <SheetPanel>
      <Rise>
        <Card>
          <NairaFlag />
          <CardTitle title={TITLE} subtitle={SUBTITLE} />
          <CardRule />
          <View
            accessible
            accessibilityLiveRegion="polite"
            className="flex-row items-center gap-3"
          >
            <ActivityIndicator size="small" color={palette.foreground} />
            <Typography
              weight="500"
              className="flex-1 text-foreground/60"
              style={text("body")}
            >
              Opening your account. You can close this, we&apos;ll keep going.
            </Typography>
          </View>
        </Card>
      </Rise>
    </SheetPanel>
  );
}

function AccountDetails({ account }: { account: NamedAccount }) {
  const autoConvert = useAutoConvert(account.autoConvert);
  const convert = useConvertNamedAccount();
  const { pt, text } = useSheetScale();
  const { accountNumber, accountName, bankName } = account;

  const moveToDollars = () =>
    convert.mutate(undefined, {
      onSuccess: () =>
        void Haptics.notificationAsync(
          Haptics.NotificationFeedbackType.Success
        ),
    });

  const chooseAutoConvert = (on: boolean) =>
    autoConvert.choose(on, {
      onSuccess: (view) => {
        const waiting = view.account?.convertibleMinor;
        if (on && waiting) askToConvertHeld(waiting, moveToDollars);
      },
    });

  const share = () => {
    analytics.track("receive_details_shared", { kind: "account_number" });
    void Share.share({
      message: [
        bankName ? `Bank: ${bankName}` : null,
        `Account number: ${accountNumber}`,
        `Account name: ${accountName}`,
      ]
        .filter(Boolean)
        .join("\n"),
    });
  };

  return (
    <SheetPanel
      footer={
        <PillButton
          title="Share account details"
          tone="quiet"
          className="bg-[#F6F6F6] dark:bg-muted"
          style={{ height: pt(48) }}
          textStyle={text("action")}
          onPress={share}
        />
      }
    >
      <Rise>
        <Card
          strip={
            <AutoConvertRow
              value={autoConvert.on}
              onChange={chooseAutoConvert}
            />
          }
        >
          <CardTitle title={TITLE} subtitle={SUBTITLE} />
          <HeldBalance
            held={heldNaira(account)}
            asking={convert.isPending}
            error={convert.error}
            onMove={moveToDollars}
          />
          <CardRule />
          <View style={{ gap: pt(14) }}>
            {accountNumber ? (
              <CopyRow
                label="Account number"
                value={groupDigits(accountNumber)}
                copyValue={accountNumber}
                copyLabel="account number"
                receiveKind="account_number"
              />
            ) : null}
            {bankName ? (
              <CopyRow
                label="Bank name"
                value={bankName}
                copyLabel="bank name"
              />
            ) : null}
            {accountName ? (
              <CopyRow
                label="Account name"
                value={accountName}
                copyLabel="account name"
              />
            ) : null}
          </View>
        </Card>
        {autoConvert.error ? (
          <Footnote tone="error" className="mt-3 text-center">
            {errorMessage(autoConvert.error)}
          </Footnote>
        ) : null}
      </Rise>
    </SheetPanel>
  );
}

/** Auto-convert covers new payments only, so naira already here is asked about. */
function askToConvertHeld(amountMinor: string, onMove: () => void) {
  Alert.alert(
    `Move ${displayMoney("NGN", amountMinor)} to dollars too?`,
    "Auto-convert only covers new payments. This naira is already in your account.",
    [
      { text: "Keep in naira", style: "cancel" },
      { text: "Move to dollars", onPress: onMove },
    ]
  );
}

/** Naira waiting in the account, with the one tap that turns all of it into dollars. */
function HeldBalance({
  held,
  asking,
  error,
  onMove,
}: {
  held: HeldNaira | null;
  asking: boolean;
  error: Error | null;
  onMove: () => void;
}) {
  const rates = useDisplayRates();
  const { pt, text } = useSheetScale();
  const [last, setLast] = useState(held);
  if (
    held !== null &&
    (held.amountMinor !== last?.amountMinor || held.state !== last.state)
  )
    setLast(held);

  const shown = last?.amountMinor;
  const moving = asking || last?.state === "moving";
  const [whole, cents = "00"] = displayMoney("NGN", shown ?? "0").split(".");
  const nairaPerUsd = rates.data?.perUsd.NGN;

  return (
    <Reveal open={held !== null}>
      <View
        accessible
        accessibilityLabel={displayMoney("NGN", shown ?? "0")}
        className="flex-row items-baseline"
        style={{ paddingTop: pt(20) }}
      >
        <RollingText
          weight="700"
          className="tabular-nums"
          style={text("figure")}
          text={`${whole}.`}
        />
        <RollingText
          weight="700"
          className="tabular-nums text-foreground/30"
          style={text("figure")}
          startAt={whole.length + 1}
          text={cents}
        />
      </View>
      {shown && nairaPerUsd ? (
        <Typography
          weight="500"
          className="tabular-nums text-foreground/30"
          style={[text("body"), { marginTop: pt(2) }]}
        >
          {`≈ ${nairaAsDollars(shown, nairaPerUsd)}`}
        </Typography>
      ) : null}
      <Reveal open={last?.state !== "too_little"}>
        <PillButton
          title={moving ? "Moving to dollars" : "Move to dollars"}
          size="sm"
          style={{ marginTop: pt(16), height: pt(36) }}
          textStyle={text("body")}
          loading={moving}
          onPress={onMove}
        />
      </Reveal>
      {error && !moving ? (
        <Footnote tone="error" className="mt-3">
          {errorMessage(error)}
        </Footnote>
      ) : null}
    </Reveal>
  );
}

function AutoConvertRow({
  value,
  onChange,
}: {
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  const { scale, text } = useSheetScale();
  return (
    <>
      <Typography weight="600" className="flex-1" style={text("body")}>
        Auto-convert to dollars
      </Typography>
      <Toggle
        scale={scale}
        value={value}
        onValueChange={onChange}
        accessibilityLabel="Auto-convert to dollars"
      />
    </>
  );
}

function Benefit({ icon, text }: { icon: number; text: string }) {
  const sheet = useSheetScale();
  return (
    <View
      accessible
      accessibilityLabel={text}
      className="flex-row items-center"
      style={{ gap: sheet.pt(14) }}
    >
      <Image
        source={icon}
        style={{ width: sheet.pt(24), height: sheet.pt(24) }}
      />
      <Typography
        weight="500"
        className="shrink text-foreground/30"
        style={[sheet.text("body"), { maxWidth: sheet.pt(218) }]}
      >
        {text}
      </Typography>
    </View>
  );
}

function NairaFlag() {
  const { pt } = useSheetScale();
  return (
    <View style={{ marginBottom: pt(17) }}>
      <RingedMark
        source={{ uri: currencyFlagUrl("NGN") ?? undefined }}
        size={pt(40)}
      />
    </View>
  );
}

/** Ten digits as people read them out: "987 654 3210". */
function groupDigits(digits: string): string {
  return digits.length === 10
    ? `${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}`
    : digits;
}
