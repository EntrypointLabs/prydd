import { format } from "date-fns";

import {
  activityDetailTimestamp,
  earnAmountLabel,
  earnUsdLabel,
  feeAmountLabel,
  EARN_PROVIDER_NAMES,
  rampSoldSide,
  rampTokenAmountLabel,
  swapAmountLabel,
  swapSideSymbol,
  type ActivityEntry,
} from "@/utils/activity";
import { formatUsdFromString } from "@/utils/balances";
import {
  formatDollarsMinor,
  formatNaira,
  formatRate,
  rampOutcome,
  type RampOutcome,
} from "@/utils/ramp";
import {
  isConversion,
  paymentDollars,
  paymentFee,
  paymentNaira,
} from "@/utils/named-account";
import { formatRawAmount } from "@/utils/swap";
import { describeToken } from "@/utils/tokens";

export type ReceiptTone = "done" | "waiting" | "failed";

export interface ReceiptRow {
  label: string;
  value: string;
}

/**
 * Everything a shared receipt image says, as plain strings.
 *
 * The image leaves the app and can end up anywhere, so it names the other
 * party by what the Consumer calls them or by a shortened address, never a
 * full address or a full bank account number.
 */
export interface ReceiptContent {
  /** What happened, in a few words: "Sent to Tunde". */
  headline: string;
  amount: string;
  /** The kind of transaction, as a bank would label it: "Bank transfer". */
  type: string;
  /** Who, what and how much, in the order a bank receipt lists them. */
  details: ReceiptRow[];
  status: { label: string; tone: ReceiptTone };
  /** What to quote when asking about this transaction. */
  reference: string | null;
  year: string;
}

export interface ReceiptPeople {
  /** What the Consumer has saved an address as, if anything. */
  nameOf: (address: string) => string | null;
  /** The Consumer's own Prydd name, when they have claimed one. */
  me: string | null;
}

const OUTCOME_STATUS: Record<RampOutcome, ReceiptContent["status"]> = {
  completed: { label: "Completed", tone: "done" },
  processing: { label: "Processing", tone: "waiting" },
  refunding: { label: "Refunding", tone: "waiting" },
  refunded: { label: "Refunded", tone: "done" },
  failed: { label: "Failed", tone: "failed" },
};

const TRANSFER_STATUS: Record<
  ActivityEntry["status"],
  ReceiptContent["status"]
> = {
  confirmed: { label: "Completed", tone: "done" },
  pending: { label: "Pending", tone: "waiting" },
  failed: { label: "Failed", tone: "failed" },
};

function shorten(value: string): string {
  return value.length <= 10 ? value : `${value.slice(0, 4)}…${value.slice(-4)}`;
}

function row(label: string, value: string | null | undefined): ReceiptRow[] {
  return value ? [{ label, value }] : [];
}

/**
 * The receipt for an Activity entry, or null when there is nothing to share:
 * account events and Payments still awaiting approval moved no money.
 */
export function receiptContent(
  entry: ActivityEntry,
  { nameOf, me }: ReceiptPeople
): ReceiptContent | null {
  if (
    entry.kind === "security" ||
    entry.kind === "awaiting" ||
    entry.kind === "held"
  )
    return null;

  const settled = entry.status === "confirmed";
  const date = row(
    "Date",
    format(
      new Date(activityDetailTimestamp(entry)),
      "EEE, MMM d, yyyy 'at' h:mm a"
    )
  );
  const mine = me ?? "Prydd Account";
  const base = {
    year: format(new Date(activityDetailTimestamp(entry)), "yyyy"),
    status: TRANSFER_STATUS[entry.status],
    reference: entry.signature ? shorten(entry.signature) : null,
  };

  if (entry.naira) {
    const { naira } = entry;
    const party = naira.counterpartyName ?? "a bank account";
    const dollars = paymentDollars(naira);
    const shared = {
      ...base,
      status:
        naira.status === "reversed"
          ? ({ label: "Returned", tone: "done" } as const)
          : base.status,
    };
    const fee = row("Bank fee", paymentFee(naira));
    if (isConversion(naira)) {
      return {
        ...shared,
        headline: settled ? "Moved to dollars" : "Naira to dollars",
        amount: dollars ?? paymentNaira(naira),
        type: "Conversion",
        details: [
          ...date,
          ...row("Account", mine),
          ...row("You converted", paymentNaira(naira)),
          ...fee,
        ],
      };
    }
    const credit = naira.direction === "credit";
    return {
      ...shared,
      headline: settled
        ? `${credit ? "Received from" : "Sent to"} ${party}`
        : `Bank transfer ${credit ? "from" : "to"} ${party}`,
      amount: paymentNaira(naira),
      type: "Bank transfer",
      details: [
        ...date,
        ...row("From", credit ? naira.counterpartyName : mine),
        ...row("To", credit ? mine : naira.counterpartyName),
        ...row("Bank", naira.counterpartyBank),
        ...row("Converted to", dollars),
        ...fee,
      ],
    };
  }

  if (entry.ramp) {
    const ramp = entry.ramp;
    const naira = formatNaira(ramp.fiatAmountMinor, ramp.fiatDecimals);
    const dollars = rampTokenAmountLabel(entry);
    const outcome = ramp.refund ? "refunded" : rampOutcome(ramp, entry.status);
    const status = outcome ? OUTCOME_STATUS[outcome] : base.status;
    const rate = row("Rate", ramp.rate && `${formatRate(ramp.rate)} = $1`);
    const fee = row(
      "Fee",
      ramp.feeMinor && formatDollarsMinor(ramp.feeMinor, 6)
    );

    if (ramp.refund) {
      return {
        ...base,
        status,
        headline: "Bank transfer refunded",
        amount: `+${dollars}`,
        type: "Refund",
        details: [...date, ...row("To", mine), ...row("Was to be sent", naira)],
      };
    }

    if (ramp.direction === "send") {
      const sold = rampSoldSide(entry);
      const paid = (sold && swapAmountLabel(sold)) ?? dollars;
      const name = ramp.counterpartyName ?? "a bank account";
      return {
        ...base,
        status,
        headline:
          outcome === "completed"
            ? `Sent to ${name}`
            : `Bank transfer to ${name}`,
        amount: naira,
        type: "Bank transfer",
        details: [
          ...date,
          ...row("From", mine),
          ...row("To", ramp.counterpartyName),
          ...row("Bank", ramp.bankName),
          ...row("Account", ramp.accountLast4 && `•••• ${ramp.accountLast4}`),
          ...row("You paid", paid),
          ...rate,
          ...fee,
        ],
      };
    }

    return {
      ...base,
      status,
      headline: settled ? "Added from bank" : "Bank deposit",
      amount: dollars,
      type: "Bank deposit",
      details: [
        ...date,
        ...row("To", mine),
        ...row("You paid", naira),
        ...rate,
        ...fee,
      ],
    };
  }

  if (entry.earn) {
    const deposit = entry.earn.action === "deposit";
    const provider = EARN_PROVIDER_NAMES[entry.earn.provider];
    return {
      ...base,
      headline: deposit ? `Moved into Earn` : `Moved out of Earn`,
      amount: earnAmountLabel(entry),
      type: deposit ? "Earn deposit" : "Earn withdrawal",
      details: [
        ...date,
        ...row("Account", mine),
        ...row("Earning with", provider),
        ...row("Value", earnUsdLabel(entry)),
      ],
    };
  }

  if (entry.swap) {
    const received = swapAmountLabel(entry.swap.receive);
    const paid = swapAmountLabel(entry.swap.pay);
    const amount = received ?? paid;
    if (!amount) return null;
    const pair = `${swapSideSymbol(entry.swap.pay)} to ${swapSideSymbol(entry.swap.receive)}`;
    return {
      ...base,
      headline: `${settled ? "Swapped" : "Swap"} ${pair}`,
      amount: received ? `+${received}` : amount,
      type: "Swap",
      details: [
        ...date,
        ...row("Account", mine),
        ...row("You paid", paid),
        ...row("You received", received),
      ],
    };
  }

  const { symbol } = describeToken(
    entry.mint,
    entry.tokenSymbol,
    entry.tokenName
  );
  const isDollars = symbol === "USDC";
  const amount = isDollars
    ? formatDollarsMinor(entry.amountRaw, entry.decimals)
    : [formatRawAmount(entry.amountRaw, entry.decimals), symbol]
        .filter(Boolean)
        .join(" ");
  const value = row(
    "Value",
    !isDollars && entry.usdValue ? formatUsdFromString(entry.usdValue) : null
  );
  // Free unless a new-recipient fee travelled with the send.
  const fee = row(
    "Fee",
    entry.feeRaw ? feeAmountLabel(entry.feeRaw, entry) : "Free"
  );

  if (entry.fee) {
    return {
      ...base,
      headline: "New recipient fee",
      amount,
      type: "Fee",
      details: [...date, ...row("From", mine), ...row("To", "Prydd")],
    };
  }

  if (entry.kind === "payment") {
    const merchant = entry.merchantName ?? shorten(entry.counterparty);
    return {
      ...base,
      headline: settled ? `Paid ${merchant}` : `Payment to ${merchant}`,
      amount,
      type: "Payment",
      details: [
        ...date,
        ...row("From", mine),
        ...row("To", merchant),
        ...value,
        ...fee,
      ],
    };
  }

  const known = nameOf(entry.counterparty);
  const wallet = shorten(entry.counterparty);
  const party = known ?? wallet;
  const sending = entry.direction === "send";
  // A saved name says who, but not which wallet: the short address goes with
  // it so the receipt can still be matched to the transfer.
  const them = [
    ...row(sending ? "To" : "From", known),
    ...row(known ? "Wallet" : sending ? "To" : "From", wallet),
  ];
  const us = row(sending ? "From" : "To", mine);
  return {
    ...base,
    headline: sending
      ? settled
        ? `Sent to ${party}`
        : `Transfer to ${party}`
      : settled
        ? `Received from ${party}`
        : `Transfer from ${party}`,
    amount,
    type: "Transfer",
    details: [
      ...date,
      ...(sending ? [...us, ...them] : [...them, ...us]),
      ...value,
      ...fee,
    ],
  };
}
