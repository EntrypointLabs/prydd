CREATE TABLE "fiat_named_account_conversions" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"status" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"order_id" text,
	"bank_code" text,
	"withdrawal_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fiat_named_account_conversions_status_check" CHECK ("fiat_named_account_conversions"."status" IN ('opening', 'paying', 'paid', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "fiat_named_account_entries" ADD COLUMN "auto_convert_status" text;--> statement-breakpoint
ALTER TABLE "fiat_named_account_entries" ADD COLUMN "auto_convert_reason" text;--> statement-breakpoint
ALTER TABLE "fiat_named_account_entries" ADD COLUMN "onramp_order_id" text;--> statement-breakpoint
ALTER TABLE "fiat_named_account_entries" ADD COLUMN "usdc_minor" bigint;--> statement-breakpoint
ALTER TABLE "fiat_named_account_entries" ADD COLUMN "settlement_signature" text;--> statement-breakpoint
ALTER TABLE "fiat_named_account_conversions" ADD CONSTRAINT "fiat_named_account_conversions_account_id_fiat_named_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."fiat_named_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiat_named_account_conversions" ADD CONSTRAINT "fiat_named_account_conversions_order_id_fiat_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."fiat_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "fiat_named_account_conversion_live_unique" ON "fiat_named_account_conversions" USING btree ("account_id") WHERE "fiat_named_account_conversions"."status" IN ('opening', 'paying');--> statement-breakpoint
CREATE UNIQUE INDEX "fiat_named_account_conversion_withdrawal_unique" ON "fiat_named_account_conversions" USING btree ("account_id","withdrawal_id");--> statement-breakpoint
CREATE INDEX "fiat_named_account_entries_signature_idx" ON "fiat_named_account_entries" USING btree ("settlement_signature") WHERE "fiat_named_account_entries"."settlement_signature" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "fiat_named_account_entries" ADD CONSTRAINT "fiat_named_account_entries_auto_convert_status_check" CHECK ("fiat_named_account_entries"."auto_convert_status" IN ('pending', 'processing', 'completed', 'failed'));