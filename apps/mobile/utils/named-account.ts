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
  /** Naira the Consumer turned into dollars themselves, rather than a payment. */
  conversion: z.boolean().default(false),
  /** The USDC this payment became, in micro-dollars, once it has. */
  usdcMinor: minor.nullable(),
  /** The transfer that brought those dollars. */
  signature: z.string().nullable().default(null),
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
      /** What a convert would move now, or null when there is too little. */
      convertibleMinor: minor.nullable().default(null),
      /** Naira already on its way to dollars. */
      movingMinor: minor.nullable().default(null),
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

export interface HeldNaira {
  amountMinor: string;
  state: "ready" | "moving" | "too_little";
}

const ONE_NAIRA = 100n;

/**
 * The naira to show in the account and whether it can be moved to dollars, or
 * null when there is none. Naira that can be moved is shown ahead of any
 * already moving, so a new payment converting never hides it. Kobo left behind
 * by a convert is not worth showing.
 */
export function heldNaira(account: NamedAccount): HeldNaira | null {
  const { availableMinor, convertibleMinor, movingMinor } = account;
  if (availableMinor && convertibleMinor)
    return { amountMinor: availableMinor, state: "ready" };
  if (movingMinor) return { amountMinor: movingMinor, state: "moving" };
  if (!availableMinor || BigInt(availableMinor) < ONE_NAIRA) return null;
  return { amountMinor: availableMinor, state: "too_little" };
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

export function paymentNaira(entry: NamedAccountEntry): string {
  return displayMoney("NGN", entry.amountMinor);
}

/** What the bank took for the payment, or null when it was free. */
export function paymentFee(entry: NamedAccountEntry): string | null {
  return BigInt(entry.feeMinor) > 0n
    ? displayMoney("NGN", entry.feeMinor)
    : null;
}

/** What the bank passed on: its fee comes out of money in, and on top of money out. */
export function paymentNet(entry: NamedAccountEntry): string {
  if (entry.direction === "debit") return paymentNaira(entry);
  const net = BigInt(entry.amountMinor) - BigInt(entry.feeMinor);
  return displayMoney("NGN", (net > 0n ? net : 0n).toString());
}

/** The dollars it became, or null while it is still naira. */
export function paymentDollars(entry: NamedAccountEntry): string | null {
  return entry.usdcMinor ? usdcAsDollars(entry.usdcMinor, "down") : null;
}
