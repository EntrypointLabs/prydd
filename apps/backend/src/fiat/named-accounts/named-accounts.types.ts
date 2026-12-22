import { z } from 'zod';
import type {
  NAMED_ACCOUNT_ENTRY_STATUSES,
  NAMED_ACCOUNT_STATUSES,
} from '../../db/schema';

export const NamedAccountChoice = z
  .object({ autoConvert: z.boolean() })
  .strict();
export type NamedAccountChoiceBody = z.infer<typeof NamedAccountChoice>;

/** Amounts are naira in kobo, as integer strings. */
export interface NamedAccountView {
  /** False until named accounts are switched on for everyone. */
  available: boolean;
  /**
   * Whether naira in the account can become USDC. The app offers the account
   * only when this is true.
   */
  convertAvailable: boolean;
  /** Only a verified Consumer can open one. */
  verified: boolean;
  account: {
    status: (typeof NAMED_ACCOUNT_STATUSES)[number];
    accountNumber: string | null;
    accountName: string | null;
    bankName: string | null;
    balanceMinor: string | null;
    availableMinor: string | null;
    withdrawalFeeMinor: string | null;
    observedAt: string | null;
    autoConvert: boolean;
  } | null;
  /** The latest payments in and out, newest first. */
  entries: NamedAccountEntryView[];
}

export interface NamedAccountEntryView {
  id: string;
  direction: 'credit' | 'debit';
  status: (typeof NAMED_ACCOUNT_ENTRY_STATUSES)[number];
  amountMinor: string;
  feeMinor: string;
  counterpartyName: string | null;
  counterpartyBank: string | null;
  logoKey: string | null;
  /** The USDC this payment became, in micro-dollars, once it has. */
  usdcMinor: string | null;
  occurredAt: string;
}
