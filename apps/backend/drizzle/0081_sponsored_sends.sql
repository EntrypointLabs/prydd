CREATE TABLE "sponsored_sends" (
	"intent_id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"opens_account" boolean NOT NULL,
	"bank_deposit" boolean NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "sends_blocked_at" timestamp;--> statement-breakpoint
ALTER TABLE "sponsored_sends" ADD CONSTRAINT "sponsored_sends_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sponsored_sends_user_idx" ON "sponsored_sends" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "sponsored_sends_created_idx" ON "sponsored_sends" USING btree ("created_at");--> statement-breakpoint
UPDATE "users" SET "sends_blocked_at" = now() WHERE "id" = 'bmywt8srxusuzsi1jnt12e6e';
