import React from "react";
import { View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";

import { FeatureScreen } from "@/components/ui/feature/FeatureScreen";
import { PillButton } from "@/components/ui/kit";
import { useToast } from "@/contexts/ToastContext";
import { useDisplayRates } from "@/hooks/useDisplayRates";
import { useExecuteSwap } from "@/hooks/useExecuteSwap";
import { useSwapQuote } from "@/hooks/useSwapQuote";
import { getUsdcMint } from "@/utils/cluster";
import { displayMoney } from "@/utils/display-money";
import { NAIRA_TOKEN, usdcForNaira } from "@/utils/nairaSwap";
import { formatRawAmountShort, type SwapToken } from "@/utils/swap";
import { useSwapPair } from "@/utils/swapPair";
import { SWAP_FEE_LABEL } from "@/utils/swapTerms";
import { Typography } from "@/components/ui/atoms/Typography";

import { ReviewRows, type ReviewRow } from "@/components/swap/ReviewRows";
import { SwapReviewHeader } from "@/components/swap/SwapReviewHeader";

/**
 * Buying with naira's worth of the Account's own USDC: an ordinary swap,
 * priced in naira so it reads as the amount that was typed.
 */
export default function ReviewUsdcPurchase() {
  const router = useRouter();
  const { showToast } = useToast();
  const { naira: nairaParam } = useLocalSearchParams<{ naira: string }>();
  const naira = Number(nairaParam) || 0;
  const { receive } = useSwapPair();
  const { data: rates } = useDisplayRates();
  const usdc: SwapToken = {
    mint: getUsdcMint(),
    symbol: "USDC",
    name: "USD Coin",
    decimals: 6,
    iconUrl: null,
  };
  const usdcRaw = usdcForNaira(naira, rates?.perUsd.NGN ?? 0);

  const { quote, isLoading, error } = useSwapQuote({
    inputMint: usdc.mint,
    outputMint: receive.mint,
    amountRaw: usdcRaw,
    enabled: usdcRaw !== "0",
    fee: true,
  });
  const { execute, isExecuting } = useExecuteSwap();

  const confirm = async () => {
    if (!quote) return;
    const outcome = await execute(quote, { pay: usdc, receive });
    if (outcome.status === "canceled") return;
    if (outcome.status === "failed") {
      showToast(outcome.message);
      return;
    }
    router.dismissAll();
    router.replace("/(tabs)");
  };

  const rows: ReviewRow[] = [
    {
      label: "You pay",
      value: `${formatRawAmountShort(usdcRaw, 6)} USDC`,
      note: displayMoney("NGN", String(naira * 100)),
    },
    {
      label: "At least",
      value: quote
        ? `${formatRawAmountShort(quote.minReceiveAmountRaw, receive.decimals)} ${receive.symbol}`
        : "…",
    },
    { label: "Arrives", value: "In a few seconds" },
  ];

  return (
    <FeatureScreen
      leave="back"
      footer={
        <PillButton
          title={isExecuting ? "Confirming…" : `Buy ${receive.symbol}`}
          disabled={!quote}
          loading={isExecuting}
          onPress={() => void confirm()}
        />
      }
    >
      <SwapReviewHeader
        from={NAIRA_TOKEN}
        fromPaidIn={usdc}
        to={receive}
        amount={
          quote
            ? `${formatRawAmountShort(quote.receiveAmountRaw, receive.decimals)} ${receive.symbol}`
            : `… ${receive.symbol}`
        }
        pending={!quote}
        error={!!error}
        note={
          error ??
          (isLoading && !quote
            ? "Finding the best price…"
            : `For ${displayMoney("NGN", String(naira * 100))} of your USDC`)
        }
      />

      <View className="mt-8">
        <ReviewRows rows={rows} />
        {quote && quote.feeRaw !== "0" ? (
          <Typography
            weight="500"
            className="mt-4 px-2 text-center text-[13px] text-foreground/45"
          >
            Includes our {SWAP_FEE_LABEL} fee
          </Typography>
        ) : null}
      </View>
    </FeatureScreen>
  );
}
