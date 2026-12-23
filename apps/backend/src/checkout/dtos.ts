import { z } from 'zod';

/**
 * POST /checkout/authorize body. camelCase per the vocabulary of
 * apps/checkout/src/lib/api.ts. `reference` is the intent handle;
 * `providerToken` is the provider-neutral credential name (never a
 * provider-branded field).
 */
export const AuthorizeBodySchema = z.object({
  reference: z.string().min(1),
  providerToken: z.string().min(1).optional(),
  /** The mint to pay from, picked off a needs_choice list. */
  payWith: z
    .string()
    .regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/)
    .optional(),
  /** The amount of `payWith` the shopper was shown, in base units. */
  payWithMaxRaw: z
    .string()
    .regex(/^[1-9]\d{0,19}$/)
    .optional(),
});
export type AuthorizeBody = z.infer<typeof AuthorizeBodySchema>;

/**
 * The public-safe intent summary for the checkout popup. EXACTLY these fields.
 * merchantDisplayName comes from the merchant record (never per-intent params);
 * merchantOrigin is the popup's postMessage targetOrigin from
 * merchants.allowed_origins; sessionRecognized is a non-destructive cookie
 * check. cancelUrl is the optional signed redirect-mode cancel target (a
 * Consumer can cancel BEFORE any authorize call, so it rides on the summary).
 * The approved USDC pilot exposes the exact debit so the Consumer can consent
 * to the amount that leaves their Account before signing.
 */
export const IntentSummarySchema = z.object({
  reference: z.string(),
  status: z.string(),
  merchantDisplayName: z.string(),
  /**
   * What the Merchant priced in and the figure to show, in that currency's
   * minor unit. This price is shown alongside the separately pinned USDC debit.
   */
  displayCurrency: z.string(),
  displayAmountMinor: z.string(),
  usdcSettlementRaw: z.string().regex(/^\d+$/),
  merchantOrigin: z.string().nullable(),
  sessionRecognized: z.boolean(),
  expiresAt: z.string(),
  livemode: z.boolean(),
  cancelUrl: z.string().optional(),
  /**
   * Checkout handed this Payment to the Consumer's phone. Lets a reloaded
   * checkout go straight back to waiting rather than asking to pay again.
   */
  awaitingApproval: z.boolean().optional(),
});
export type IntentSummary = z.infer<typeof IntentSummarySchema>;

/**
 * POST /checkout/settle body: the Spend the Consumer signed at the popup.
 *
 * Access control is the pinned message rather than a credential. The bytes have
 * to equal what authorize built and recorded, and they have to carry the
 * Consumer's own signature or the Account will not part with the money, so
 * neither the reference nor a stolen cookie is enough on its own. Deliberately
 * not gated on the Session cookie: a first Payment does not need one today, and
 * requiring it here would break Checkout inside the in-app browsers that drop
 * cookies, which is a large share of the launch market.
 */
export const SettleBodySchema = z.object({
  reference: z.string().min(1),
  signedTxBase64: z.string().min(1),
});
export type SettleBody = z.infer<typeof SettleBodySchema>;

/**
 * The authorize response.
 *
 * 'needs_signature' carries the Spend for the Consumer to sign at the popup and
 * hand back to /checkout/settle. The passkey ceremony proves who they are; the
 * Account's own signer is what moves the money, and those are two different
 * things. The terminal outcomes are unchanged; 'authorized' is an internal
 * attempt state and never appears on this wire.
 *
 * sessionToken appears only for a request that carried its Session on the
 * X-Prydd-Checkout-Session header, which is how a framed surface persists a
 * rotation it cannot read off a cookie. A cookie-borne request never sees it.
 */
export const PayOptionSchema = z.object({
  mint: z.string(),
  label: z.string(),
  iconUrl: z.string().nullable(),
  verdict: z.enum([
    'payable',
    'not_enough',
    'thin_market',
    'unsafe',
    'unpriced',
  ]),
  reason: z.string().nullable(),
  amountDisplay: z.string().nullable(),
  amountRaw: z.string().nullable(),
  holdingDisplay: z.string().nullable(),
});

export const AuthorizeResponseSchema = z.union([
  z.object({
    status: z.literal('needs_signature'),
    unsignedTxBase64: z.string(),
    /** Which of the Consumer's keys the popup must sign with. */
    signerAddress: z.string(),
    executionCluster: z.enum(['devnet', 'testnet', 'mainnet-beta']),
    sessionToken: z.string().optional(),
    /** Present while paying from held tokens is switched on. */
    route: z.enum(['spending-limit', 'checkout-swap']).optional(),
    /** The Consumer holds other assets but has not turned on paying with them. */
    otherAssetsOff: z.literal(true).optional(),
    payWith: z
      .object({
        mint: z.string(),
        label: z.string(),
        amountRaw: z.string(),
        decimals: z.number(),
      })
      .optional(),
  }),
  /**
   * More than one asset can pay. The follow-up authorize names one in
   * `payWith`, carrying this Session the way a recognised Session is carried.
   */
  z.object({
    status: z.literal('needs_choice'),
    sessionToken: z.string(),
    options: z.array(PayOptionSchema),
  }),
  z.object({
    status: z.enum(['succeeded', 'failed']),
    redirectUrl: z.string().optional(),
    cancelUrl: z.string().optional(),
    sessionToken: z.string().optional(),
  }),
]);
export type AuthorizeResponse = z.infer<typeof AuthorizeResponseSchema>;

/** The terminal half of {@link AuthorizeResponseSchema}, which settle returns. */
export type NeedsSignatureResponse = Extract<
  AuthorizeResponse,
  { status: 'needs_signature' }
>;

export type SettleResponse = Extract<
  AuthorizeResponse,
  { status: 'succeeded' | 'failed' }
>;
