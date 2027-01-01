CREATE TABLE "storage_days" (
	"day" date NOT NULL,
	"department_id" uuid NOT NULL,
	"files" integer NOT NULL,
	"bytes" bigint NOT NULL,
	CONSTRAINT "storage_days_day_department_id_pk" PRIMARY KEY("day","department_id")
);
--> statement-breakpoint
CREATE TABLE "usage_hours" (
	"hour" timestamp with time zone NOT NULL,
	"department_id" uuid NOT NULL,
	"caller_id" uuid NOT NULL,
	"is_service" boolean NOT NULL,
	"source_format" text NOT NULL,
	"target_format" text NOT NULL,
	"outcome" "task_status" NOT NULL,
	"error_code" text NOT NULL,
	"tasks" integer NOT NULL,
	"input_bytes" bigint NOT NULL,
	"output_bytes" bigint NOT NULL,
	"cpu_millis" bigint NOT NULL,
	"wait_millis" bigint NOT NULL,
	"started" integer NOT NULL,
	"started_soon" integer NOT NULL,
	CONSTRAINT "usage_hours_hour_department_id_caller_id_source_format_target_format_outcome_error_code_pk" PRIMARY KEY("hour","department_id","caller_id","source_format","target_format","outcome","error_code")
);
--> statement-breakpoint
ALTER TABLE "storage_days" ADD CONSTRAINT "storage_days_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_hours" ADD CONSTRAINT "usage_hours_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "usage_hours_department_idx" ON "usage_hours" USING btree ("department_id","hour");--> statement-breakpoint
CREATE INDEX "usage_hours_caller_idx" ON "usage_hours" USING btree ("caller_id","hour");