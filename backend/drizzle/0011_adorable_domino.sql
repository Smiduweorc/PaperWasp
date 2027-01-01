ALTER TABLE "code_challenges" ADD COLUMN "surface" text DEFAULT 'user' NOT NULL;--> statement-breakpoint
ALTER TABLE "department_members" ADD COLUMN "joined_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "surface" text DEFAULT 'user' NOT NULL;--> statement-breakpoint
CREATE INDEX "files_owner_idx" ON "files" USING btree ("owner_id","department_id","created_at","id") WHERE "files"."owner_id" is not null;--> statement-breakpoint
CREATE INDEX "files_service_idx" ON "files" USING btree ("service_account_id","department_id","created_at","id") WHERE "files"."service_account_id" is not null;--> statement-breakpoint
CREATE INDEX "files_stored_idx" ON "files" USING btree ("department_id","size") WHERE "files"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "files_deleted_idx" ON "files" USING btree ("department_id","deleted_at") WHERE "files"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "jobs_creator_idx" ON "jobs" USING btree ("created_by_id","department_id","created_at","id") WHERE "jobs"."created_by_id" is not null;--> statement-breakpoint
CREATE INDEX "jobs_service_idx" ON "jobs" USING btree ("service_account_id","department_id","created_at","id") WHERE "jobs"."service_account_id" is not null;--> statement-breakpoint
CREATE INDEX "jobs_finished_idx" ON "jobs" USING btree ("department_id","finished_at") WHERE "jobs"."finished_at" is not null;--> statement-breakpoint
CREATE INDEX "tasks_backlog_idx" ON "tasks" USING btree ("queue","status","available_at") WHERE "tasks"."status" in ('waiting', 'queued', 'running');