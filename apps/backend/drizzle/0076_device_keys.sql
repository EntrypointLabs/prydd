CREATE TABLE "device_keys" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"sub_organization_id" text NOT NULL,
	"hardware_public_key" text NOT NULL,
	"device_name" text NOT NULL,
	"platform" text,
	"security" text,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "device_link_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"sub_organization_id" text NOT NULL,
	"hardware_public_key" text NOT NULL,
	"device_name" text NOT NULL,
	"platform" text NOT NULL,
	"security" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "device_keys" ADD CONSTRAINT "device_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_link_requests" ADD CONSTRAINT "device_link_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "device_keys_sub_org_key_idx" ON "device_keys" USING btree ("sub_organization_id","hardware_public_key");--> statement-breakpoint
CREATE INDEX "device_keys_user_idx" ON "device_keys" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "device_link_requests_user_idx" ON "device_link_requests" USING btree ("user_id");