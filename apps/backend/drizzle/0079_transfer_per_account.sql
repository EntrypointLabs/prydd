DROP INDEX "transfers_signature_leg_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "transfers_account_leg_idx" ON "transfers" USING btree ("smart_account_id","signature","mint","from_address","to_address","amount_raw","leg_index");--> statement-breakpoint
-- Sends between two Consumers were only ever recorded for the sender. Give each
-- recipient the row they are missing, dated when the money moved. A recipient
-- who is both a wallet and a vault address resolves to one Account, and a move
-- within one Account stays a single row.
INSERT INTO "transfers" (
  "id", "smart_account_id", "signature", "leg_index", "direction", "mint",
  "amount_raw", "from_address", "to_address", "status", "slot", "created_at",
  "confirmed_at", "decimals", "usd_value", "usd_priced_at", "kind"
)
SELECT
  gen_random_uuid()::text, owner."smart_account_id", t."signature",
  t."leg_index", 'RECEIVE', t."mint", t."amount_raw", t."from_address",
  t."to_address", 'CONFIRMED', t."slot", t."created_at", t."confirmed_at",
  t."decimals", t."usd_value", t."usd_priced_at", 'transfer'
FROM "transfers" t
JOIN (
  SELECT "wallet_address" AS "address", "id" AS "smart_account_id"
  FROM "smart_accounts"
  UNION
  SELECT sq."vault_address", sa."id"
  FROM "squads_accounts" sq
  JOIN "smart_accounts" sa ON sa."user_id" = sq."user_id"
) owner ON owner."address" = t."to_address"
WHERE t."direction" = 'SEND'
  AND t."status" = 'CONFIRMED'
  AND t."signature" IS NOT NULL
  AND owner."smart_account_id" <> t."smart_account_id"
ON CONFLICT DO NOTHING;
