CREATE TABLE "group_members" (
	"group_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"signer" text NOT NULL,
	"position" integer NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_members_group_id_user_id_pk" PRIMARY KEY("group_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "group_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"proposed_by" text NOT NULL,
	"route" text NOT NULL,
	"transaction_index" bigint,
	"amount_raw" bigint NOT NULL,
	"destination" text NOT NULL,
	"destination_token_account" text NOT NULL,
	"recipient_label" text NOT NULL,
	"note" text,
	"status" text NOT NULL,
	"decided_by" text,
	"signature" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "group_payments_signature_unique" UNIQUE("signature"),
	CONSTRAINT "group_payments_route_check" CHECK ("group_payments"."route" IN ('alone', 'shared')),
	CONSTRAINT "group_payments_status_check" CHECK ("group_payments"."status" IN ('waiting', 'sent', 'declined'))
);
--> statement-breakpoint
CREATE TABLE "groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"art" text NOT NULL,
	"settings_seed" bigint NOT NULL,
	"settings_address" text NOT NULL,
	"vault_address" text NOT NULL,
	"created_by" text NOT NULL,
	"member_count" integer NOT NULL,
	"daily_limit_raw" bigint NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"activated_at" timestamp with time zone,
	CONSTRAINT "groups_settings_address_unique" UNIQUE("settings_address"),
	CONSTRAINT "groups_vault_address_unique" UNIQUE("vault_address"),
	CONSTRAINT "groups_kind_check" CHECK ("groups"."kind" IN ('joint', 'trip')),
	CONSTRAINT "groups_status_check" CHECK ("groups"."status" IN ('setting-up', 'active'))
);
--> statement-breakpoint
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_payments" ADD CONSTRAINT "group_payments_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_payments" ADD CONSTRAINT "group_payments_proposed_by_users_id_fk" FOREIGN KEY ("proposed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_payments" ADD CONSTRAINT "group_payments_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "groups" ADD CONSTRAINT "groups_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "group_members_position_key" ON "group_members" USING btree ("group_id","position");--> statement-breakpoint
CREATE INDEX "group_members_user_idx" ON "group_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "group_payments_group_idx" ON "group_payments" USING btree ("group_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "group_payments_proposal_key" ON "group_payments" USING btree ("group_id","transaction_index");