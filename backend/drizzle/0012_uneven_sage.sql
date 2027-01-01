ALTER TABLE "jobs" ADD COLUMN "stopped_by_id" uuid;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "stop_reason" text;