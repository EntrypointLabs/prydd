CREATE TABLE "group_leaves" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"transaction_index" bigint NOT NULL,
	"status" text NOT NULL,
	"confirmed_by" text,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"confirmed_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	CONSTRAINT "group_leaves_status_check" CHECK ("group_leaves"."status" IN ('asked', 'waiting', 'done', 'void'))
);
--> statement-breakpoint
ALTER TABLE "group_payments" DROP CONSTRAINT "group_payments_status_check";--> statement-breakpoint
ALTER TABLE "groups" DROP CONSTRAINT "groups_status_check";--> statement-breakpoint
ALTER TABLE "group_members" ADD COLUMN "left_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN "closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "group_leaves" ADD CONSTRAINT "group_leaves_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_leaves" ADD CONSTRAINT "group_leaves_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_leaves" ADD CONSTRAINT "group_leaves_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "group_leaves_open_key" ON "group_leaves" USING btree ("group_id") WHERE "group_leaves"."status" = 'waiting';--> statement-breakpoint
CREATE UNIQUE INDEX "group_leaves_index_key" ON "group_leaves" USING btree ("group_id","transaction_index") WHERE "group_leaves"."status" <> 'asked';--> statement-breakpoint
ALTER TABLE "group_payments" ADD CONSTRAINT "group_payments_status_check" CHECK ("group_payments"."status" IN ('waiting', 'sent', 'declined', 'cancelled'));--> statement-breakpoint
ALTER TABLE "groups" ADD CONSTRAINT "groups_status_check" CHECK ("groups"."status" IN ('setting-up', 'active', 'closed'));