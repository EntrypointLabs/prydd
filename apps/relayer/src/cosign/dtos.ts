import { z } from "zod";

/**
 * Frozen /internal/cosign request contract, owned by the relayer. The trusted
 * caller supplies expectedSettlementAccount per request (the settlement
 * account the transfer must pay) and may also supply expectedMessageBase64
 * (the pinned compiled message), which the relayer honors when present.
 */
export const CosignRequestSchema = z.object({
  intentId: z.string().min(1),
  consumerId: z.string().min(1),
  merchantId: z.string().min(1),
  transactionBase64: z.string().min(1),
  expectedSettlementAccount: z.string().min(32),
  expectedMessageBase64: z.string().optional(),
});

export type CosignRequest = z.infer<typeof CosignRequestSchema>;

export interface CosignResponse {
  signature: string;
  status: "BROADCAST";
  correlationId: string;
}
