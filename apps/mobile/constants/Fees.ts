import {
  NEW_RECIPIENT_FEE_RAW,
  SCHEDULED_FEE_BPS,
  SWAP_FEE_BPS,
} from "@prydd/smart-account";
import type { ImageSourcePropType } from "react-native";
import { PLUS_PERKS, percent } from "@/constants/Plus";

export interface FeeLine {
  label: string;
  detail: string;
  icon: ImageSourcePropType;
  /** What everyone pays. Absent when it is free. */
  standard?: string;
  /** What a Plus member pays, when it is less. */
  plus?: string;
}

const [newPeople, swap] = PLUS_PERKS;

const usdc = (raw: bigint) => `$${(Number(raw) / 1_000_000).toFixed(2)}`;

/** Everything Prydd charges for. A new fee belongs here before it ships. */
export function chargedFor(member: boolean): FeeLine[] {
  return [
    {
      label: "Swap",
      detail: "Already in the amount you see. Free into SOL or naira.",
      icon: require("@/assets/icons/swap.png"),
      standard: percent(SWAP_FEE_BPS),
      plus: swap.value,
    },
    {
      label: "Send to someone new",
      detail: `Dollar sends only, usually after your first ${member ? newPeople.value : newPeople.standard}. Other tokens wait a day.`,
      icon: require("@/assets/icons/send.png"),
      standard: usdc(NEW_RECIPIENT_FEE_RAW),
    },
    {
      label: "Scheduled transfer",
      detail: `On top of each payment, never more than $5. Someone new adds ${usdc(NEW_RECIPIENT_FEE_RAW)} once.`,
      icon: require("@/assets/icons/notification.png"),
      standard: percent(SCHEDULED_FEE_BPS),
    },
  ];
}

export const FREE: FeeLine[] = [
  {
    label: "Naira in and out",
    detail: "Our partner's cost is inside the rate you see.",
    icon: require("@/assets/icons/bank.png"),
  },
  {
    label: "Earn",
    detail: "We take nothing from what you earn.",
    icon: require("@/assets/icons/earn.png"),
  },
  {
    label: "Paying merchants",
    detail: "You pay the price shown.",
    icon: require("@/assets/icons/merchants.png"),
  },
  {
    label: "Network fees",
    detail: "We pay them once your Account is set up.",
    icon: require("@/assets/icons/sol.png"),
  },
];
