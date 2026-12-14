import React from "react";
import { router } from "expo-router";

import { ErrorState } from "@/components/ui/feature/ErrorState";
import {
  FeatureIntro,
  type FeatureBenefit,
} from "@/components/ui/feature/FeatureIntro";
import { when } from "@/components/ui/organisms/spending-limit/parts";
import { useToast } from "@/contexts/ToastContext";
import { useAccount } from "@/hooks/useAccount";
import { useOtherAssets, useTurnOnOtherAssets } from "@/hooks/useOtherAssets";
import { trackFlow } from "@/utils/analytics";
import { apiErrorCode, apiErrorMessage } from "@/utils/apiClient";
import {
  MISMATCH_MESSAGE,
  TransactionMismatchError,
} from "@/utils/verifyTransaction";

const BENEFITS: FeatureBenefit[] = [
  {
    icon: "wallet",
    title: "More ways to pay",
    body: "Short on Cash? Pick another asset you hold at checkout.",
  },
  {
    icon: "storefront",
    title: "The store still gets dollars",
    body: "Prydd converts only what the order needs.",
  },
  {
    icon: "time",
    title: "Ready in 24 hours",
    body: "The wait gives you time to stop it if it was not you.",
  },
];

const toSettings = () =>
  router.canGoBack() ? router.back() : router.replace("/settings" as never);

/** Where an Account made before it existed turns on paying with other assets. */
export default function OtherAssetsScreen() {
  const { showToast } = useToast();
  const { data: account } = useAccount();
  const { data: status, isLoading, refetch } = useOtherAssets();
  const turnOn = useTurnOnOtherAssets();

  if (!isLoading && (!status || status.state === "unavailable")) {
    return (
      <ErrorState
        message="Paying with other assets is not available right now. Try again in a moment."
        onRetry={() => void refetch()}
        onClose={toSettings}
      />
    );
  }

  const start = async () => {
    if (!account) return;
    const flow = trackFlow("other_assets_change", {});
    flow.started();
    flow.submitted();
    try {
      const outcome = await turnOn.mutateAsync(account);
      flow.succeeded({ step: outcome.finished ? "executed" : "staged" });
    } catch (err) {
      flow.failed(err);
      showToast(describe(err), undefined, { tone: "failed" });
    }
  };

  return (
    <FeatureIntro
      illustration="convert"
      headline="Pay with other assets"
      benefits={BENEFITS}
      waiting={
        status?.state === "pending" && status.executableAt
          ? `Ready ${when(status.executableAt)}`
          : undefined
      }
      done={status?.state === "ready" ? "On for your account" : undefined}
      cta={{
        title: "Turn on",
        onPress: () => void start(),
        loading: turnOn.isPending || isLoading || !account,
      }}
    />
  );
}

function describe(err: unknown): string {
  if (err instanceof TransactionMismatchError) return MISMATCH_MESSAGE;
  if (apiErrorCode(err) === "OTHER_ASSETS_REFUSED") {
    return apiErrorMessage(err) ?? "That change was not accepted.";
  }
  return "Could not turn this on. Check your connection and try again.";
}
