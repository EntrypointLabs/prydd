CREATE TABLE "scheduled_transfer_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"schedule_id" text NOT NULL,
	"sequence" integer NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"nonce_address" text,
	"message_base64" text,
	"unsigned_tx_base64" text,
	"signed_tx_base64" text,
	"signature" text,
	"transfer_id" text,
	"fiat_order_id" text,
	"failure_reason" text,
	"opening_fee_raw" text,
	"rent_reclaimed_at" timestamp with time zone,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scheduled_transfers" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"smart_account_id" text NOT NULL,
	"rail" text NOT NULL,
	"recipient_label" text NOT NULL,
	"to_address" text,
	"mint" text,
	"decimals" integer,
	"amount_raw" text,
	"fee_raw" text,
	"bank" jsonb,
	"repeat" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"time_zone" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"primary_signer" text,
	"approval_signer" text,
	"top_up_requested_at" timestamp with time zone,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"cancelled_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "sponsored_sends" ADD COLUMN "nonces" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "scheduled_transfer_runs" ADD CONSTRAINT "scheduled_transfer_runs_schedule_id_scheduled_transfers_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."scheduled_transfers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_transfers" ADD CONSTRAINT "scheduled_transfers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_transfers" ADD CONSTRAINT "scheduled_transfers_smart_account_id_smart_accounts_id_fk" FOREIGN KEY ("smart_account_id") REFERENCES "public"."smart_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "scheduled_transfer_runs_sequence_idx" ON "scheduled_transfer_runs" USING btree ("schedule_id","sequence");--> statement-breakpoint
CREATE INDEX "scheduled_transfer_runs_due_idx" ON "scheduled_transfer_runs" USING btree ("status","due_at");--> statement-breakpoint
CREATE INDEX "scheduled_transfers_user_idx" ON "scheduled_transfers" USING btree ("user_id","status");