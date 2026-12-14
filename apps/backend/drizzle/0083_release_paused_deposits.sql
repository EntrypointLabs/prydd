-- PAJ refused these three deposits because its on-ramp was paused. It opened no
-- order and no bank details were shown, so no money can arrive for them.
UPDATE "fiat_orders"
SET "payload" = "payload" || jsonb_build_object(
  'status', 'failed',
  'updatedAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
)
WHERE "id" IN ('w9yrhku7e2osbpdy1zpz9ywz', 'emi6xncz5cp91rt7dq5o0n65', 'rtl1f88hytlo6zfq8y543asr')
  AND "provider_reference" IS NULL
  AND "payload"->>'status' = 'needs_attention';
