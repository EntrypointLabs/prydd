// SEAM owned by the backend (merchant API + webhooks). The outbound
// signing scheme is FROZEN in ADR 0017 (Stripe-style t/v1); the backend's
// webhook-signer.ts is the byte-level oracle. This file is the ONLY
// place that encodes it:
//   - single header `Prydd-Signature: t=<unix seconds>,v1=<hex>[,v1=<hex>]`
//     (multiple v1 entries appear during dual-secret rotation)
//   - signed content = `${timestamp}.${rawBody}` (NO event id signed)
//   - digests are hex
//   - the HMAC-SHA256 key is the FULL secret string INCLUDING the
//     whsec_ prefix, as raw UTF-8 (no prefix strip, no base64 decode)
//   - the 300s replay tolerance is evaluated against the t= value
//     parsed from the header
//   - `Prydd-Event-Id` is an UNSIGNED convenience header; merchants dedup
//     on the event id inside the SIGNED body, never on the header
// Verified against ADR 0017 and the backend's webhook-signer.ts; any
// future change lands here and nowhere else.
export const WEBHOOK = {
  signatureHeader: "prydd-signature",
  eventIdHeader: "prydd-event-id",
  secretPrefix: "whsec_",
  toleranceSeconds: 300,
  signedContent: (timestamp: string, body: string) => `${timestamp}.${body}`,
} as const;
