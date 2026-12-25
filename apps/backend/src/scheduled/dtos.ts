import { z } from 'zod';

import { HOLD_SECONDS } from '../transfer/time-lock';

const repeat = z.enum(['once', 'daily', 'weekly', 'monthly']);
const integer = z.string().regex(/^\d+$/);

export const FeeQuerySchema = z.object({
  mint: z.string(),
  amountRaw: integer,
  toAddress: z.string().min(32).max(44).optional(),
});
export type FeeQuery = z.infer<typeof FeeQuerySchema>;

export const CreateWalletScheduleSchema = z.object({
  toAddress: z.string().min(32).max(44),
  recipientLabel: z.string().min(1).max(80),
  /** As the Send flow names it, so SOL is its wrapped mint. */
  mint: z.string().min(32).max(44),
  amountRaw: integer,
  repeat,
  /** The first run, ISO-8601. Later runs keep its wall-clock time in `timeZone`. */
  startsAt: z.string().datetime({ offset: true }),
  timeZone: z.string().min(1).max(64),
  openingFeeRaw: integer.optional(),
});
export type CreateWalletScheduleRequest = z.infer<
  typeof CreateWalletScheduleSchema
>;

export const HoldSchema = CreateWalletScheduleSchema.pick({
  toAddress: true,
  recipientLabel: true,
  mint: true,
  amountRaw: true,
  openingFeeRaw: true,
}).extend({
  delaySeconds: z
    .number()
    .refine((value) => (HOLD_SECONDS as readonly number[]).includes(value)),
});
export type HoldRequest = z.infer<typeof HoldSchema>;

export const CreateBankScheduleSchema = z.object({
  /** Chosen by the phone, so a retry whose reply was lost finds the first. */
  id: z.string().uuid().optional(),
  recipientLabel: z.string().min(1).max(80),
  routeId: z.string().min(1),
  bankCode: z.string().min(1).max(16),
  accountNumber: z.string().regex(/^\d{10}$/),
  accountName: z.string().min(1).max(120),
  bankName: z.string().min(1).max(120).optional(),
  logoKey: z.string().min(1).max(60).nullish(),
  amountMinor: integer,
  currency: z.string().length(3),
  repeat,
  startsAt: z.string().datetime({ offset: true }),
  timeZone: z.string().min(1).max(64),
});
export type CreateBankScheduleRequest = z.infer<
  typeof CreateBankScheduleSchema
>;

const signedRuns = z
  .array(z.object({ runId: z.string(), signedTxBase64: z.string().max(4096) }))
  .min(1)
  .max(31);

export const ApproveRunsSchema = z.object({ runs: signedRuns });
export type ApproveRunsRequest = z.infer<typeof ApproveRunsSchema>;

export const ConfirmCancelSchema = z.object({ closes: signedRuns });
export type ConfirmCancelRequest = z.infer<typeof ConfirmCancelSchema>;

export const BankSentSchema = z.object({ fiatOrderId: z.string().min(1) });
export type BankSentRequest = z.infer<typeof BankSentSchema>;
