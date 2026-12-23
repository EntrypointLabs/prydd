CREATE TABLE "fiat_named_account_entries" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_transaction_id" text NOT NULL,
	"direction" text NOT NULL,
	"status" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"fee_minor" bigint NOT NULL,
	"counterparty_name" text,
	"counterparty_bank" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fiat_named_account_entries_direction_check" CHECK ("fiat_named_account_entries"."direction" IN ('credit', 'debit')),
	CONSTRAINT "fiat_named_account_entries_status_check" CHECK ("fiat_named_account_entries"."status" IN ('pending', 'successful', 'failed', 'reversed'))
);
--> statement-breakpoint
CREATE TABLE "fiat_named_accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"provider" text NOT NULL,
	"external_user_id" text NOT NULL,
	"status" text NOT NULL,
	"account_number" text,
	"account_name" text,
	"bank_name" text,
	"balance_minor" bigint,
	"available_minor" bigint,
	"withdrawal_fee_minor" bigint,
	"observed_at" timestamp with time zone,
	"entries_synced_through" timestamp with time zone,
	"entries_sync_until" timestamp with time zone,
	"entries_sync_next_page" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fiat_named_accounts_status_check" CHECK ("fiat_named_accounts"."status" IN ('opening', 'enabled', 'disabled', 'closed'))
);
--> statement-breakpoint
ALTER TABLE "fiat_named_account_entries" ADD CONSTRAINT "fiat_named_account_entries_account_id_fiat_named_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."fiat_named_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiat_named_accounts" ADD CONSTRAINT "fiat_named_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "fiat_named_account_entry_unique" ON "fiat_named_account_entries" USING btree ("account_id","provider_transaction_id");--> statement-breakpoint
CREATE INDEX "fiat_named_account_entries_time_idx" ON "fiat_named_account_entries" USING btree ("account_id","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "fiat_named_account_owner_unique" ON "fiat_named_accounts" USING btree ("user_id","provider");--> statement-breakpoint
CREATE UNIQUE INDEX "fiat_named_account_external_unique" ON "fiat_named_accounts" USING btree ("provider","external_user_id");