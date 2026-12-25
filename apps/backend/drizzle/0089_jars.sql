CREATE TABLE "jars" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"art" text NOT NULL,
	"target_minor" text,
	"keep_until" date,
	"provider" text NOT NULL,
	"mint" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "earn_operations" ADD COLUMN "jar_id" uuid;--> statement-breakpoint
ALTER TABLE "earn_operations" ADD COLUMN "slot" bigint;--> statement-breakpoint
ALTER TABLE "jars" ADD CONSTRAINT "jars_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "jars_user_idx" ON "jars" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "earn_operations" ADD CONSTRAINT "earn_operations_jar_id_jars_id_fk" FOREIGN KEY ("jar_id") REFERENCES "public"."jars"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "earn_operations_jar_idx" ON "earn_operations" USING btree ("jar_id");