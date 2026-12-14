CREATE TABLE "checkout_swap_forwards" (
	"intent_id" text PRIMARY KEY NOT NULL,
	"amount_raw" text NOT NULL,
	"destination" text NOT NULL,
	"signature" text,
	"signed_tx_base64" text,
	"last_valid_block_height" bigint,
	"confirmed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "checkout_swap_forwards_signature_unique" UNIQUE("signature")
);
--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD COLUMN "route" text DEFAULT 'spending-limit' NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD COLUMN "pay_with_mint" text;--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD COLUMN "pay_with_amount_raw" text;--> statement-breakpoint
ALTER TABLE "squads_accounts" ADD COLUMN "pending_primary_checkout_change_index" text;--> statement-breakpoint
ALTER TABLE "checkout_swap_forwards" ADD CONSTRAINT "checkout_swap_forwards_intent_id_payment_intents_id_fk" FOREIGN KEY ("intent_id") REFERENCES "public"."payment_intents"("id") ON DELETE no action ON UPDATE no action;