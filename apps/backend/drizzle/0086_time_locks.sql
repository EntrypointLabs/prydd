CREATE TABLE "send_time_locks" (
	"user_id" text PRIMARY KEY NOT NULL,
	"from_usd" integer,
	"delay_seconds" integer,
	"pending_at" timestamp with time zone,
	"pending_from_usd" integer,
	"pending_delay_seconds" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "scheduled_transfers" ADD COLUMN "held" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "sponsored_sends" ADD COLUMN "usd_value" numeric(24, 6);--> statement-breakpoint
ALTER TABLE "send_time_locks" ADD CONSTRAINT "send_time_locks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;