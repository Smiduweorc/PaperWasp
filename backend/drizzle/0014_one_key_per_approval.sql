ALTER TABLE "api_keys" ADD COLUMN "approval_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "api_keys_approval_idx" ON "api_keys" USING btree ("approval_id");