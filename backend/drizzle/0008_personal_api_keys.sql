ALTER TABLE "api_keys" ALTER COLUMN "service_account_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "user_id" uuid;--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "department_id" uuid;--> statement-breakpoint
UPDATE "api_keys" SET "department_id" = a."department_id" FROM "service_accounts" a WHERE a."id" = "service_account_id";--> statement-breakpoint
ALTER TABLE "api_keys" ALTER COLUMN "department_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "audit_events" ADD COLUMN "api_key_id" uuid;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "api_keys_blocked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "api_keys_user_idx" ON "api_keys" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_one_holder" CHECK (num_nonnulls("api_keys"."service_account_id", "api_keys"."user_id") = 1);