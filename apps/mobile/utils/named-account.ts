import { z } from "zod";

import { displayMoney, usdcAsDollars } from "@/utils/display-money";
import { formatMoney } from "@/utils/money";

const minor = z.string().regex(/^\d+$/);

const NamedAccountEntrySchema = z.object({
  id: z.string(),
  direction: z.enum(["credit", "debit"]),
  status: z.enum(["pending", "successful", "failed", "reversed"]),
  amountMinor: minor,
  feeMinor: minor,
  counterpartyName: z.string().nullable(),
  counterpartyBank: z.string().nullable(),
  logoKey: z.string().nullable(),
  /** The USDC this payment became, in micro-dollars, once it has. */
  usdcMinor: minor.nullable(),
  occurredAt: z.string(),
});

/** A Consumer's own naira account, in their verified name, and its latest payments. */
export const NamedAccountViewSchema = z.object({
  available: z.boolean(),
  /** Older servers have no convert and send neither of these. */
  convertAvailable: z.boolean().default(false),
  entries: z.array(NamedAccountEntrySchema).default([]),
  verified: z.boolean(),
  account: z
    .object({
      status: z.enum(["opening", "enabled", "disabled", "closed"]),
      accountNumber: z.string().nullable(),
      accountName: z.string().nullable(),
      bankName: z.string().nullable(),
      availableMinor: minor.nullable(),
      autoConvert: z.boolean().default(false),
    })
    .nullable(),
});

export type NamedAccountView = z.infer<typeof NamedAccountViewSchema>;
export type NamedAccount = NonNullable<NamedAccountView["account"]>;
export type NamedAccountEntry = NamedAccountView["entries"][number];

/**
 * Whether to offer the account at all. Without a way to turn its naira into
 * dollars, money paid in would sit where Prydd cannot spend it.
 */
export function namedAccountOffered(
  view: NamedAccountView | undefined
): boolean {
  return view?.available === true && view.convertAvailable;
}

/** Naira still in the account, or null when there is none to show. */
export function heldNaira(account: NamedAccount): string | null {
  return account.availableMinor && BigInt(account.availableMinor) > 0n
    ? account.availableMinor
    : null;
}

/** Kobo as dollars at a reference rate, rounded down: "$33.20". */
export function nairaAsDollars(
  amountMinor: string,
  nairaPerUsd: number
): string {
  return formatMoney(
    "USD",
    Math.floor(Number(amountMinor) / nairaPerUsd).toString()
  );
}

/** Naira the Consumer turned into dollars themselves, rather than a payment. */
export function isConversion(entry: NamedAccountEntry): boolean {
  return entry.direction === "debit" && entry.usdcMinor !== null;
}

export function paymentNaira(entry: NamedAccountEntry): string {
  return displayMoney("NGN", entry.amountMinor);
}

/** What the bank took for the payment, or null when it was free. */
export function paymentFee(entry: NamedAccountEntry): string | null {
  return BigInt(entry.feeMinor) > 0n
    ? displayMoney("NGN", entry.feeMinor)
    : null;
}

/** What was left of an incoming payment once the bank took its fee. */
export function paymentNet(entry: NamedAccountEntry): string {
  const net = BigInt(entry.amountMinor) - BigInt(entry.feeMinor);
  return displayMoney("NGN", (net > 0n ? net : 0n).toString());
}

/** The dollars it became, or null while it is still naira. */
export function paymentDollars(entry: NamedAccountEntry): string | null {
  return entry.usdcMinor ? usdcAsDollars(entry.usdcMinor, "down") : null;
}
