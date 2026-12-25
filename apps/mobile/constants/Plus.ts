import { PLUS_SWAP_FEE_BPS, SWAP_FEE_BPS } from "@prydd/smart-account";

export interface PlusPerk {
  label: string;
  /** What a member gets. */
  value: string;
  /** What everyone else gets, shown struck through beside the value. */
  standard?: string;
}

export const percent = (bps: bigint) => `${Number(bps) / 100}%`;

/** The line every Plus surface leads with. */
export const PLUS_PITCH = "Send more, pay less";

/**
 * Everything a member gets, and every line a promise the server keeps: the
 * free new recipients in send-limits, the swap rate in the swap quote, and the
 * support queue in the support mail subject. Change one and the other has to
 * change with it.
 */
export const PLUS_PERKS: PlusPerk[] = [
  {
    label: "Free transfers to new people",
    value: "10 a day",
    standard: "3 a day",
  },
  {
    label: "Swap fee",
    value: percent(PLUS_SWAP_FEE_BPS),
    standard: percent(SWAP_FEE_BPS),
  },
  { label: "Support", value: "Priority" },
];
