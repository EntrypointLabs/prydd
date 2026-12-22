import { looksLikeAddress } from "@prydd/smart-account";

/** A send worth this much is reviewed whoever it goes to. */
export const REVIEW_FROM_USD = 100;
/** From here a first send to an address needs its amount typed again. */
export const RETYPE_NEW_FROM_USD = 100;
/** From here every send does. */
export const RETYPE_FROM_USD = 1_000;

/** What is known about an address before anything is sent to it. */
export interface RecipientHistory {
  /** Null when it could not be looked up, which is treated as "no". */
  paidBefore: boolean | null;
  /** An address the Consumer uses that this one could be mistaken for. */
  resembles: string | null;
}

/**
 * How a send is confirmed, lightest first: straight to the biometric, a look
 * at where it is going, or that and typing the amount again.
 */
export type SendCheck = "none" | "review" | "retype";

/**
 * How much care a send deserves. Sends cannot be undone, so the steps are
 * spent where mistakes happen: an address never paid, one that only looks
 * familiar, and amounts that would hurt. Paying someone again stays one tap.
 *
 * `usd` is null when the token has no price. An amount nobody can put a value
 * on is treated as a large one.
 */
export function sendCheck(
  { paidBefore, resembles }: RecipientHistory,
  usd: number | null
): SendCheck {
  const worth = usd ?? Infinity;
  if (resembles) return "retype";
  if (worth >= RETYPE_FROM_USD) return "retype";
  if (!paidBefore) return worth >= RETYPE_NEW_FROM_USD ? "retype" : "review";
  return worth >= REVIEW_FROM_USD ? "review" : "none";
}

/**
 * What the last check on an address found. When it failed, an answer kept
 * from before it cannot wave a send through, but a warning still stands.
 */
export function checkedHistory({
  data,
  isError,
}: {
  data?: RecipientHistory;
  isError: boolean;
}): RecipientHistory {
  return {
    paidBefore: isError ? null : (data?.paidBefore ?? null),
    resembles: data?.resembles ?? null,
  };
}

/**
 * Adds what only this phone knows: the address book. A saved address counts
 * as one the Consumer uses, so a near copy of it is caught before the first
 * send to either.
 */
export function withContacts(
  recipient: string,
  history: RecipientHistory,
  saved: readonly string[]
): RecipientHistory {
  if (history.resembles || history.paidBefore || saved.includes(recipient))
    return history;
  return {
    ...history,
    resembles:
      saved.find((address) => looksLikeAddress(recipient, address)) ?? null,
  };
}

/**
 * An address in three parts, split where two addresses stop agreeing, so the
 * part that gives a copy away can stand out. Without another to compare, the
 * ends are the four characters people check.
 */
export function addressParts(
  address: string,
  other?: string
): [string, string, string] {
  let head = 4;
  let tail = 4;
  if (other) {
    head = 0;
    while (head < address.length && address[head] === other[head]) head++;
    tail = 0;
    while (
      tail < address.length - head &&
      address.at(-1 - tail) === other.at(-1 - tail)
    )
      tail++;
  }
  const end = address.length - tail;
  return [address.slice(0, head), address.slice(head, end), address.slice(end)];
}

/** An amount after a keypad key, or the same amount when the key does not fit. */
export function pressAmountKey(
  amount: string,
  key: string,
  maxDecimals: number
): string {
  if (key === "backspace") return amount.slice(0, -1);
  if (key === ".") {
    if (!amount) return "0.";
    return amount.includes(".") ? amount : `${amount}.`;
  }
  if (amount === "0") return key;
  const fraction = amount.split(".")[1];
  if (fraction !== undefined && fraction.length >= maxDecimals) return amount;
  return amount + key;
}
