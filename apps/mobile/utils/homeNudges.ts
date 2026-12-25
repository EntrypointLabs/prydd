import type { OtherAssetsStatus } from "@/utils/apiClient";
import { formatRateLabel } from "@/utils/displayRates";
import type { HomeNotice } from "@/utils/notices";
import { formatUsd, plusRemainingUsd, type PlusStatus } from "@/utils/plus";

export type NudgeKey =
  | "notice"
  | "wrapped"
  | "tour"
  | "plus"
  | "prydd-name"
  | "invite-friends"
  | "pay-with-any-token"
  | "earn"
  | "bank-payout";

export interface Nudge {
  key: NudgeKey;
  title: string;
  subtitle: string;
  /** Set on a notice: the server's words, which a tap opens in full. */
  notice?: HomeNotice;
}

export interface NudgeInputs {
  /** What the server is running, most pressing first. */
  notices?: HomeNotice[];
  /** The year whose Wrapped is ready for this Consumer, when one is. */
  wrappedYear?: number | null;
  /** They have opened it, so the banner offers a second watch. */
  wrappedSeen?: boolean;
  /** The Home tour is on offer and has not been taken on this install. */
  tourPending: boolean;
  /** Plus standing, once known. Members are not offered it. */
  plus: PlusStatus | null;
  canCreatePryddName: boolean;
  canInviteFriends: boolean;
  otherAssetsState: OtherAssetsStatus["state"] | undefined;
  /** Spendable dollars. Null until the balance has loaded. */
  cashUsd: number | null;
  earnUsd: number | null;
  earnDepositsEnabled: boolean;
  /** The best Earn rate on offer, as a percentage such as 4.37. */
  earnApy: number;
  /** The country card's currency and symbol, and its dollar rate if known. */
  currency: string | null;
  symbol: string | null;
  perUsd: number | undefined;
}

/** Account-wide nudges also apply before the Consumer adds cash. */
export function homeNudges(input: NudgeInputs): Nudge[] {
  const { cashUsd } = input;
  // The server's notices lead: they are how a warning reaches a phone
  // without a new build, so nothing the app offers goes ahead of them.
  const nudges: Nudge[] = (input.notices ?? []).map((notice) => ({
    key: "notice",
    title: notice.title,
    subtitle: notice.subtitle,
    notice,
  }));
  const wrapped: Nudge | null = input.wrappedYear
    ? {
        key: "wrapped",
        title: `Your ${input.wrappedYear} Wrapped`,
        subtitle: input.wrappedSeen
          ? "Watch your year again"
          : "Your year with Prydd is ready",
      }
    : null;
  if (wrapped) nudges.push(wrapped);
  if (input.tourPending) {
    nudges.push({
      key: "tour",
      title: "New here? Take the tour",
      subtitle: "Four quick stops around Home",
    });
  }
  if (input.plus && !input.plus.member) {
    nudges.push({
      key: "plus",
      title: "Get Prydd Plus",
      subtitle:
        input.plus.spentUsd > 0
          ? `${formatUsd(plusRemainingUsd(input.plus))} to go for free transfers`
          : `Spend ${formatUsd(input.plus.thresholdUsd)}, get free transfers`,
    });
  }
  if (input.canCreatePryddName) {
    nudges.push({
      key: "prydd-name",
      title: "Create your Prydd name",
      subtitle: "Get paid by name",
    });
  }
  if (input.otherAssetsState === "off") {
    nudges.push({
      key: "pay-with-any-token",
      title: "Pay with any token",
      subtitle: "Turn it on for checkout",
    });
  }
  if (input.canInviteFriends) {
    nudges.push({
      key: "invite-friends",
      title: "Invite friends",
      subtitle: "Share your invite link",
    });
  }

  const earn: Nudge | null = input.earnDepositsEnabled
    ? {
        key: "earn",
        title:
          input.earnApy > 0
            ? `Earn up to ${input.earnApy}% per year`
            : "Earn on your dollars",
        subtitle: "Put your dollars into Earn",
      }
    : null;
  const triedEarn = input.earnUsd !== null && input.earnUsd > 0;
  if (earn && !triedEarn) nudges.push(earn);

  // Bank payouts go to Nigerian accounts only.
  if (
    cashUsd !== null &&
    cashUsd > 0 &&
    input.currency === "NGN" &&
    input.symbol &&
    input.perUsd
  ) {
    nudges.push({
      key: "bank-payout",
      title: "Send to any bank",
      subtitle: `${formatRateLabel(input.symbol, input.perUsd, input.currency)} today`,
    });
  }

  if (earn && triedEarn) nudges.push(earn);
  return nudges;
}
