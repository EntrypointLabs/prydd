import { looksLikeAddress } from "@prydd/smart-account";

/** What is known about an address before anything is sent to it. */
export interface RecipientHistory {
  /** Null when the backend does not say. */
  paidBefore: boolean | null;
  /** An address the Consumer uses that this one could be mistaken for. */
  resembles: string | null;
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
 * part that gives a copy away can stand out.
 */
export function addressParts(
  address: string,
  other: string
): [string, string, string] {
  let head = 0;
  while (head < address.length && address[head] === other[head]) head++;
  let tail = 0;
  while (
    tail < address.length - head &&
    address.at(-1 - tail) === other.at(-1 - tail)
  )
    tail++;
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
