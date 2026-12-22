import type { NAMED_ACCOUNT_STATUSES } from '../../db/schema';

/** Amounts are naira in kobo, as integer strings. */
export interface NamedAccountView {
  /** False until named accounts are switched on for everyone. */
  available: boolean;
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
  } | null;
}
