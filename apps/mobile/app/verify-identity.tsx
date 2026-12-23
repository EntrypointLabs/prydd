import React, { useEffect, useState } from "react";
import { TextInput, View } from "react-native";
import { useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { Typography } from "@/components/ui/atoms/Typography";
import HapticPressable from "@/components/ui/atoms/HapticPressable";
import { PillButton } from "@/components/ui/kit/PillButton";
import { Footnote } from "@/components/ui/kit/Footnote";
import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { Illustration } from "@/components/ui/feature/Illustration";
import { ScreenVerificationCodeInput } from "@/components/ui/organisms/ScreenVerificationCodeInput";
import { useModalFlow } from "@/contexts/ModalFlowContext";
import {
  useNamedAccount,
  useNamedAccountOpening,
  useOpenNamedAccount,
} from "@/hooks/useNamedAccount";
import { useNow } from "@/hooks/useNow";
import { usePalette } from "@/hooks/usePalette";
import { apiClient } from "@/utils/apiClient";
import { displayMoney } from "@/utils/display-money";
import {
  fiatErrorCode,
  fiatErrorMessage,
  type Verification,
} from "@/utils/fiat";
import { analytics } from "@/utils/analytics";
import { namedAccountOffered, type NamedAccount } from "@/utils/named-account";

const DISPLAY = { fontFamily: "Montserrat_900Black" } as const;
const RESEND_AFTER_MS = 60_000;
/** PAJ sends a four-digit WhatsApp code. */
const CODE_LENGTH = 4;

const DECLINED: Record<string, string> = {
  ID_NOT_VERIFIED:
    "We couldn't verify that BVN. Check the number and try again.",
  ATTEMPTS_EXCEEDED: "Too many wrong codes. Start again with your BVN.",
  ALREADY_LINKED:
    "This BVN is already linked to another Prydd account. Contact support if that's not right.",
};

const ACCOUNT_NOW: Record<NamedAccount["status"], string> = {
  opening: "Your naira account is opening now.",
  enabled: "Your naira account is ready.",
  disabled: "Your naira account is paused.",
  closed: "Your naira account was closed.",
};

type Step = "intro" | "bvn" | "code";

/**
 * Lifts the naira limit with one BVN check. The BVN goes to our partner and
 * is never stored; the partner sends a code to the phone on the BVN record.
 *
 * Opened with `for=naira-account` it is the first step of opening a naira
 * account, and passing the check opens the account without another tap.
 */
export default function VerifyIdentityScreen() {
  const router = useRouter();
  const navigation = useNavigation();
  const palette = usePalette();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{ for?: string; autoConvert?: string }>();
  const { data: naira } = useNamedAccount();
  const forAccount =
    params.for === "naira-account" && namedAccountOffered(naira);
  const { showAccountDetails } = useModalFlow();
  const openAccount = useOpenNamedAccount();
  const opening = useNamedAccountOpening();
  const status = useQuery({
    queryKey: ["fiat", "verification"],
    queryFn: () => apiClient.verification(),
  });
  const limits = useQuery({
    queryKey: ["fiat", "limits"],
    queryFn: () => apiClient.fiatLimits(),
  });
  const capBefore = nairaCap(limits.data?.unverifiedLimitMinor, "₦50,000");
  const capAfter = nairaCap(limits.data?.verifiedLimitMinor, "₦5,000,000");
  const consent = useQuery({
    queryKey: ["fiat", "verification", "consent"],
    queryFn: () => apiClient.verificationConsent(),
    staleTime: Infinity,
  });
  const [step, setStep] = useState<Step>("intro");
  const [bvn, setBvn] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [codeSentAt, setCodeSentAt] = useState(0);
  const [result, setResult] = useState<Verification | null>(null);
  const now = useNow(1000);

  const current = result ?? status.data ?? null;
  const close = () =>
    router.canGoBack() ? router.back() : router.replace("/(tabs)");

  // Mid-flow, a swipe from the edge would leave the page and lose the step;
  // the back button walks back one step instead.
  useEffect(() => {
    navigation.setOptions({ gestureEnabled: step === "intro" });
  }, [navigation, step]);

  // Reopening the page while a code is out goes straight to it, once. After
  // that the Consumer moves between steps themselves, including back to the
  // intro, which must not bounce them forward again.
  const [resumeChecked, setResumeChecked] = useState(false);
  // Decide on a fresh read: a cached status from before a code was sent
  // would use up this once-only check and strand them on the intro.
  if (!resumeChecked && status.data && !status.isFetching) {
    setResumeChecked(true);
    if (status.data.status === "code_sent" && step === "intro" && !result) {
      setStep("code");
    }
  }

  const settle = (next: Verification) => {
    analytics.track("identity_verification_completed", {
      outcome: next.declineCode
        ? `${next.status}_${next.declineCode.toLowerCase()}`
        : next.status,
    });
    setResult(next);
    void queryClient.invalidateQueries({ queryKey: ["fiat"] });
    if (forAccount && next.status === "verified") startAccount();
  };

  const startAccount = () => openAccount.mutate(params.autoConvert === "1");

  const seeAccount = () => {
    close();
    showAccountDetails();
  };

  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(
        fiatErrorMessage(err) ?? "Something went wrong. Try again in a moment."
      );
      // The code's session is gone on the partner's side; only a new BVN
      // entry can start another.
      if (fiatErrorCode(err) === "CODE_EXPIRED") {
        queryClient.setQueryData(["fiat", "verification"], {
          status: "unverified",
        });
        setStep("bvn");
      }
    } finally {
      setBusy(false);
    }
  };

  const sendBvn = () =>
    run(async () => {
      if (!consent.data) throw new Error("consent not loaded");
      analytics.track("identity_verification_started", {});
      const next = await apiClient.startVerification(bvn, consent.data.version);
      if (next.status === "code_sent") {
        setResult(null);
        setCodeSentAt(Date.now());
        // Keep the cached status in step, so reopening the page knows a code is out.
        queryClient.setQueryData(["fiat", "verification"], next);
        setStep("code");
      } else {
        settle(next);
      }
    });

  const confirm = (code: string) =>
    run(async () => settle(await apiClient.confirmVerification(code)));

  const resend = () =>
    run(async () => {
      await apiClient.resendVerificationCode();
      setCodeSentAt(Date.now());
    });

  if (current?.status === "verified" && forAccount) {
    const asked =
      opening.pending || openAccount.isPending || openAccount.isSuccess;
    const accountStatus =
      naira?.account?.status ?? (asked ? "opening" : undefined);
    const failed = opening.error !== null;
    return (
      <Result
        art="verify"
        title="You're verified"
        body={
          accountStatus
            ? ACCOUNT_NOW[accountStatus]
            : failed
              ? "Your naira account didn't open.\nTry again in a moment."
              : "You're all set to create your naira account."
        }
        action={
          accountStatus
            ? { title: "See your account", onPress: seeAccount }
            : {
                title: failed ? "Try again" : "Create account",
                onPress: () => {
                  startAccount();
                  seeAccount();
                },
              }
        }
      />
    );
  }
  if (current?.status === "verified") {
    return (
      <Result
        art="verify"
        title="You're verified"
        body="Your naira limits are raised, so you can add and send up to ₦5,000,000 a day."
        action={{ title: "Done", onPress: close }}
      />
    );
  }
  if (current?.status === "in_review") {
    return (
      <Result
        icon="hourglass-outline"
        tone="muted"
        title="We're checking your details"
        body={
          forAccount
            ? "This usually takes a few hours. Come back to Account details after that to open your account."
            : "This usually takes a few hours. Open this page again to see when it's done."
        }
        action={{ title: "Close", onPress: close }}
      />
    );
  }
  if (current?.status === "declined" && result) {
    return (
      <Result
        icon="alert-circle-outline"
        tone="muted"
        title="We couldn't verify you"
        body={
          DECLINED[current.declineCode ?? ""] ??
          "We couldn't verify that BVN. Check the number and try again."
        }
        action={{
          title: "Try again",
          onPress: () => {
            setResult(null);
            setBvn("");
            setStep("bvn");
          },
        }}
      />
    );
  }

  if (step === "intro") {
    return (
      <FeatureScreen
        footer={
          <View className="gap-3">
            {consent.data ? (
              <Typography
                weight="500"
                className="text-center text-[12px] leading-[17px] text-foreground/50"
              >
                {consent.data.text}
              </Typography>
            ) : consent.isError ? (
              <Footnote tone="error" className="text-center">
                {"Verification isn't available right now. Try again later."}
              </Footnote>
            ) : null}
            <PillButton
              title="Start verification"
              disabled={!consent.data}
              loading={consent.isLoading}
              onPress={() => setStep("bvn")}
            />
          </View>
        }
      >
        <Illustration name="verify" size={64} />
        <Typography
          accessibilityRole="header"
          weight="700"
          className="mt-5 text-[32px] leading-[38px] tracking-[-0.8px] text-ink"
        >
          {forAccount
            ? "Verify to open your account"
            : "Raise your naira limit"}
        </Typography>
        <Typography
          weight="500"
          className="mt-2 text-[14px] leading-[20px] text-foreground/55"
        >
          One BVN check, about a minute.
        </Typography>

        {forAccount ? null : (
          <View
            accessible
            accessibilityLabel={`From ${capBefore} to ${capAfter} a day`}
            className="mt-8 rounded-[20px] bg-foreground/[0.04] px-5 py-5"
          >
            <Typography weight="500" className="text-[13px] text-foreground/50">
              Add and send each day
            </Typography>
            <View className="mt-2 flex-row items-center gap-3">
              <Typography
                className="text-[20px] tabular-nums text-foreground/35"
                style={DISPLAY}
              >
                {capBefore}
              </Typography>
              <Ionicons
                name="arrow-forward"
                size={18}
                color={palette.fg(0.35)}
              />
              <Typography
                numberOfLines={1}
                adjustsFontSizeToFit
                className="shrink text-[28px] tabular-nums tracking-[-0.6px] text-ink"
                style={DISPLAY}
              >
                {capAfter}
              </Typography>
            </View>
          </View>
        )}

        <Typography
          accessibilityRole="header"
          weight="700"
          className="mt-9 text-[16px] text-ink"
        >
          How it works
        </Typography>
        <View className="mt-4 gap-5">
          <HowStep
            n={1}
            title="Enter your BVN"
            body="It goes straight to our partner, Paj. Prydd never stores it."
          />
          <HowStep
            n={2}
            title="Type the WhatsApp code"
            body="Paj sends it to the phone number on your BVN."
          />
          <HowStep
            n={3}
            title={forAccount ? "Your account opens" : "Your limit goes up"}
            body={
              forAccount
                ? "In the name on your BVN, usually straight away."
                : "Usually straight away, sometimes after a short check."
            }
          />
        </View>
      </FeatureScreen>
    );
  }

  if (step === "bvn") {
    return (
      <FeatureScreen
        avoidKeyboard
        onBack={() => {
          setError(null);
          setStep("intro");
        }}
        footer={
          <View className="gap-3">
            {error ? (
              <Footnote tone="error" className="text-center">
                {error}
              </Footnote>
            ) : null}
            <PillButton
              title="Send code"
              disabled={!/^\d{11}$/.test(bvn)}
              loading={busy}
              onPress={() => void sendBvn()}
            />
          </View>
        }
      >
        <Typography
          accessibilityRole="header"
          weight="700"
          className="mt-2 text-[28px] leading-[34px] tracking-[-0.6px] text-ink"
        >
          Enter your BVN
        </Typography>
        <Typography
          weight="500"
          className="mt-2 text-[14px] leading-[20px] text-foreground/55"
        >
          {
            "11 digits. Dial *565*0# on the phone linked to your bank if you don't know it."
          }
        </Typography>
        <TextInput
          value={bvn}
          onChangeText={(text) => {
            setError(null);
            setBvn(text.replace(/\D/g, "").slice(0, 11));
          }}
          keyboardType="number-pad"
          textContentType="oneTimeCode"
          autoComplete="off"
          autoFocus
          secureTextEntry={false}
          placeholder="00000000000"
          placeholderTextColor={palette.fg(0.15)}
          accessibilityLabel="Bank Verification Number"
          className="mt-8 h-16 rounded-[20px] bg-foreground/[0.04] px-5 text-[24px] tabular-nums tracking-[3px] text-ink"
        />
        <View className="mt-4 flex-row items-center gap-2">
          <Ionicons
            name="lock-closed-outline"
            size={14}
            color={palette.fg(0.45)}
          />
          <Typography weight="500" className="text-[12px] text-foreground/60">
            Sent securely to Paj. Prydd never stores it.
          </Typography>
        </View>
      </FeatureScreen>
    );
  }

  const wait = Math.max(0, codeSentAt + RESEND_AFTER_MS - now);
  return (
    <FeatureScreen
      avoidKeyboard
      onBack={() => {
        setError(null);
        setStep("bvn");
      }}
      footer={
        error ? (
          <Footnote tone="error" className="text-center">
            {error}
          </Footnote>
        ) : undefined
      }
    >
      <Typography
        accessibilityRole="header"
        weight="700"
        className="mt-2 text-[28px] leading-[34px] tracking-[-0.6px] text-ink"
      >
        Check WhatsApp
      </Typography>
      <Typography
        weight="500"
        className="mt-2 text-[14px] leading-[20px] text-foreground/55"
      >
        We sent a code to the phone number on your BVN. It works for 10 minutes.
      </Typography>
      <View className="mt-8">
        <ScreenVerificationCodeInput
          tone="light"
          length={CODE_LENGTH}
          onCodeComplete={(code) => void confirm(code)}
        />
      </View>
      <View className="mt-6 items-center">
        {busy ? (
          <Typography weight="500" className="text-[14px] text-foreground/60">
            Checking…
          </Typography>
        ) : wait > 0 ? (
          <Typography
            weight="500"
            className="text-[14px] tabular-nums text-foreground/60"
          >
            {`Send a new code in ${Math.ceil(wait / 1000)}s`}
          </Typography>
        ) : (
          <HapticPressable
            accessibilityRole="button"
            onPress={() => void resend()}
            className="h-11 justify-center px-4"
          >
            <Typography weight="600" className="text-[14px] text-ink">
              Send a new code
            </Typography>
          </HapticPressable>
        )}
      </View>
      <Footnote className="mt-6 text-center">
        {
          "No code? It goes to the number your bank has on your BVN. If that's an old number, update it at your bank."
        }
      </Footnote>
    </FeatureScreen>
  );
}

function HowStep({
  n,
  title,
  body,
}: {
  n: number;
  title: string;
  body: string;
}) {
  return (
    <View className="flex-row gap-3.5">
      <View className="size-8 items-center justify-center rounded-full bg-foreground/[0.06]">
        <Typography weight="700" className="text-[14px] text-ink">
          {n}
        </Typography>
      </View>
      <View className="flex-1 pt-1">
        <Typography
          weight="600"
          className="text-[15px] leading-[20px] text-ink"
        >
          {title}
        </Typography>
        <Typography
          weight="500"
          className="mt-0.5 text-[13px] leading-[18px] text-foreground/60"
        >
          {body}
        </Typography>
      </View>
    </View>
  );
}

function Result({
  icon,
  tone = "muted",
  art,
  title,
  body,
  action,
}: {
  icon?: keyof typeof Ionicons.glyphMap;
  tone?: "success" | "muted";
  art?: "verify";
  title: string;
  body: string;
  action: { title: string; onPress: () => void };
}) {
  const palette = usePalette();
  return (
    <FeatureScreen
      leave="close"
      scroll={false}
      footer={<PillButton title={action.title} onPress={action.onPress} />}
    >
      <View className="flex-1 items-center justify-center pb-16">
        {art ? (
          <Illustration name={art} size={170} />
        ) : (
          <View
            className={
              tone === "success"
                ? "size-16 items-center justify-center rounded-full bg-success/15"
                : "size-16 items-center justify-center rounded-full bg-foreground/[0.05]"
            }
          >
            <Ionicons
              name={icon ?? "information-circle-outline"}
              size={32}
              color={
                tone === "success"
                  ? palette.dark
                    ? palette.success
                    : "#16A34A"
                  : palette.ink
              }
            />
          </View>
        )}
        <Typography
          accessibilityRole="header"
          weight="700"
          className="mt-6 text-center text-[26px] leading-[32px] tracking-[-0.5px] text-ink"
        >
          {title}
        </Typography>
        <Typography
          weight="500"
          className="mt-2 max-w-[310px] text-center text-[14px] leading-[20px] text-foreground/55"
        >
          {body}
        </Typography>
      </View>
    </FeatureScreen>
  );
}

/** A cap in whole naira as people say it, or the known figure before it loads. */
function nairaCap(minor: string | undefined, fallback: string): string {
  return minor ? displayMoney("NGN", minor).replace(/\.00$/, "") : fallback;
}
