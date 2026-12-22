import React, { useState } from "react";
import { ActivityIndicator, Share, View } from "react-native";
import { useRouter } from "expo-router";
import * as Haptics from "expo-haptics";

import { GlowTile } from "@/components/ui/atoms/GlowTile";
import { RingedMark } from "@/components/ui/atoms/RingedMark";
import { Toggle } from "@/components/ui/atoms/Toggle";
import { Typography } from "@/components/ui/atoms/Typography";
import { Footnote, PillButton } from "@/components/ui/kit";
import { Reveal } from "@/components/ui/motion/Reveal";
import { Rise } from "@/components/ui/motion/Rise";
import { RollingText } from "@/components/ui/motion/RollingText";
import {
  Card,
  CardRule,
  CardTitle,
  CopyRow,
  SheetPanel,
  useNarrowSheet,
} from "@/components/ui/organisms/naira/parts";
import { useDisplayRates } from "@/hooks/useDisplayRates";
import {
  useConvertNamedAccount,
  useNamedAccount,
  useNamedAccountOpening,
  useOpenNamedAccount,
  useSetAutoConvert,
} from "@/hooks/useNamedAccount";
import { usePalette } from "@/hooks/usePalette";
import { analytics } from "@/utils/analytics";
import { currencyFlagUrl } from "@/utils/currencies";
import { displayMoney } from "@/utils/display-money";
import { fiatErrorMessage } from "@/utils/fiat";
import {
  heldNaira,
  nairaAsDollars,
  namedAccountOffered,
  type NamedAccount,
} from "@/utils/named-account";
import { userMessage } from "@/utils/userError";

const TITLE = "Naira bank account";
const SUBTITLE = "Accept transfers from any Nigerian bank";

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
  if (!namedAccountOffered(view)) {
    return (
      <Notice
        title="Naira accounts are not open yet"
        body="You will be able to receive naira here soon."
      />
    );
  }
  return <CreateAccount verified={view.verified} onLeave={onLeave} />;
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
              className="mt-[20px] h-[36px] bg-[#F6F6F6] dark:bg-muted"
              textClassName="text-[14px] tracking-[-0.4px]"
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
  verified,
  onLeave,
}: {
  verified: boolean;
  onLeave: () => void;
}) {
  const router = useRouter();
  const open = useOpenNamedAccount();
  const { error } = useNamedAccountOpening();
  const [autoConvert, setAutoConvert] = useState(true);
  const narrow = useNarrowSheet();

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
          <PillButton
            title="Create account"
            className="h-[48px]"
            textClassName="text-[16px] tracking-[-0.4px]"
            onPress={create}
          />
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
          <CardRule className={narrow ? "my-[20px]" : "my-[24px]"} />
          <View className="gap-[24px]">
            <Benefit
              tone="green"
              symbol="rectangle.2.swap"
              symbolSize={13.5}
              text={
                autoConvert
                  ? "Get paid in naira and automatically receive dollars"
                  : "Get paid in naira and move it to dollars when you want"
              }
            />
            <Benefit
              tone="purple"
              symbol="arrow.down.circle.dotted"
              symbolSize={15}
              text="Receive payments from anyone with a bank account"
            />
            <Benefit
              tone="orange"
              symbol="timelapse"
              symbolSize={16.5}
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
              className="flex-1 text-[14px] leading-[17px] tracking-[-0.4px] text-foreground/60"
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
  const setAutoConvert = useSetAutoConvert();
  const { accountNumber, accountName, bankName } = account;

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
          className="h-[48px] bg-[#F6F6F6] dark:bg-muted"
          textClassName="text-[16px] tracking-[-0.4px]"
          onPress={share}
        />
      }
    >
      <Rise>
        <Card
          strip={
            <AutoConvertRow
              value={account.autoConvert}
              onChange={(next) => setAutoConvert.mutate(next)}
            />
          }
        >
          <CardTitle title={TITLE} subtitle={SUBTITLE} />
          <HeldBalance held={heldNaira(account)} />
          <CardRule />
          <View className="gap-[14px]">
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
        {setAutoConvert.isError ? (
          <Footnote tone="error" className="mt-3 text-center">
            {errorMessage(setAutoConvert.error)}
          </Footnote>
        ) : null}
      </Rise>
    </SheetPanel>
  );
}

/** Naira waiting in the account, with the one tap that turns all of it into dollars. */
function HeldBalance({ held }: { held: string | null }) {
  const rates = useDisplayRates();
  const convert = useConvertNamedAccount();
  const [shown, setShown] = useState(held);
  if (held !== null && held !== shown) setShown(held);

  const [whole, cents = "00"] = displayMoney("NGN", shown ?? "0").split(".");
  const nairaPerUsd = rates.data?.perUsd.NGN;

  return (
    <Reveal open={held !== null}>
      <View
        accessible
        accessibilityLabel={displayMoney("NGN", shown ?? "0")}
        className="flex-row items-baseline pt-[20px]"
      >
        <RollingText
          weight="700"
          className="text-[28px] tabular-nums leading-[34px] tracking-[-0.8px] text-foreground"
          text={`${whole}.`}
        />
        <RollingText
          weight="700"
          className="text-[28px] tabular-nums leading-[34px] tracking-[-0.8px] text-foreground/30"
          startAt={whole.length + 1}
          text={cents}
        />
      </View>
      {shown && nairaPerUsd ? (
        <Typography
          weight="500"
          className="mt-[2px] text-[14px] tabular-nums leading-[17px] tracking-[-0.4px] text-foreground/30"
        >
          {`≈ ${nairaAsDollars(shown, nairaPerUsd)}`}
        </Typography>
      ) : null}
      <PillButton
        title="Move to dollars"
        size="sm"
        className="mt-[16px] h-[36px]"
        textClassName="text-[14px] tracking-[-0.4px]"
        loading={convert.isPending}
        onPress={() =>
          convert.mutate(undefined, {
            onSuccess: () =>
              void Haptics.notificationAsync(
                Haptics.NotificationFeedbackType.Success
              ),
          })
        }
      />
      {convert.isError ? (
        <Footnote tone="error" className="mt-3">
          {errorMessage(convert.error)}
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
  return (
    <>
      <Typography
        weight="600"
        className="flex-1 text-[14px] leading-[17px] tracking-[-0.4px] text-foreground"
      >
        Auto-convert to dollars
      </Typography>
      <Toggle
        value={value}
        onValueChange={onChange}
        accessibilityLabel="Auto-convert to dollars"
      />
    </>
  );
}

function Benefit({
  text,
  ...tile
}: { text: string } & React.ComponentProps<typeof GlowTile>) {
  return (
    <View
      accessible
      accessibilityLabel={text}
      className="flex-row items-center gap-[14px]"
    >
      <GlowTile {...tile} />
      <Typography
        weight="500"
        className="flex-1 text-[14px] leading-[17px] tracking-[-0.4px] text-foreground/30"
      >
        {text}
      </Typography>
    </View>
  );
}

function NairaFlag() {
  return (
    <View className="mb-[17px]">
      <RingedMark
        source={{ uri: currencyFlagUrl("NGN") ?? undefined }}
        size={40}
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
