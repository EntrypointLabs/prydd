DROP INDEX "transfers_signature_leg_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "transfers_account_leg_idx" ON "transfers" USING btree ("smart_account_id","signature","mint","from_address","to_address","amount_raw","leg_index");
