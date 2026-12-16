CREATE TABLE IF NOT EXISTS "ai_budget_alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"budget_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"threshold" integer NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"value_at_trigger" double precision NOT NULL,
	"acknowledged" boolean DEFAULT false NOT NULL,
	"triggered_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_ai_budget_alert_period" UNIQUE("budget_id","period_start","threshold")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_budgets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" varchar(80) NOT NULL,
	"period" varchar(16) NOT NULL,
	"scope" varchar(16) DEFAULT 'all' NOT NULL,
	"project_id" uuid,
	"provider" varchar(64),
	"model" varchar(128),
	"metric" varchar(16) DEFAULT 'cost' NOT NULL,
	"limit_value" double precision NOT NULL,
	"currency" varchar(8) DEFAULT 'USD' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_model_pricing" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" varchar(64) NOT NULL,
	"model" varchar(128) NOT NULL,
	"input_per_mtok" double precision NOT NULL,
	"output_per_mtok" double precision NOT NULL,
	"cached_input_per_mtok" double precision,
	"reasoning_per_mtok" double precision,
	"currency" varchar(8) DEFAULT 'USD' NOT NULL,
	"effective_from" timestamp with time zone DEFAULT now() NOT NULL,
	"source" varchar(32) DEFAULT 'user_entered' NOT NULL,
	"note" varchar(300) DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_ai_model_pricing_effective" UNIQUE("user_id","provider","model","effective_from")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_task_categories" (
	"task_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"category" varchar(32) NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_usage_events" ADD COLUMN "task_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_usage_events" ADD COLUMN "task_category" varchar(32);--> statement-breakpoint
ALTER TABLE "ai_usage_events" ADD COLUMN "occurred_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ai_usage_events" ADD COLUMN "duration_ms" integer;--> statement-breakpoint
ALTER TABLE "ai_usage_events" ADD COLUMN "request_status" varchar(16) DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_usage_events" ADD COLUMN "retry_count" integer;--> statement-breakpoint
ALTER TABLE "ai_usage_events" ADD COLUMN "correction_count" integer;--> statement-breakpoint
ALTER TABLE "ai_usage_events" ADD COLUMN "record_origin" varchar(24) DEFAULT 'api' NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_usage_events" ADD COLUMN "dedupe_key" varchar(128);--> statement-breakpoint
ALTER TABLE "ai_usage_events" ADD COLUMN "cost_amount" double precision;--> statement-breakpoint
ALTER TABLE "ai_usage_events" ADD COLUMN "cost_basis" varchar(24);--> statement-breakpoint
ALTER TABLE "ai_usage_events" ADD COLUMN "pricing_id" uuid;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "ai_budget_alerts" ADD CONSTRAINT "ai_budget_alerts_budget_id_ai_budgets_id_fk" FOREIGN KEY ("budget_id") REFERENCES "public"."ai_budgets"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "ai_budget_alerts" ADD CONSTRAINT "ai_budget_alerts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "ai_budgets" ADD CONSTRAINT "ai_budgets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "ai_budgets" ADD CONSTRAINT "ai_budgets_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "ai_model_pricing" ADD CONSTRAINT "ai_model_pricing_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "ai_task_categories" ADD CONSTRAINT "ai_task_categories_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "ai_task_categories" ADD CONSTRAINT "ai_task_categories_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ai_budget_alerts_user" ON "ai_budget_alerts" USING btree ("user_id","triggered_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ai_budgets_user" ON "ai_budgets" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ai_model_pricing_lookup" ON "ai_model_pricing" USING btree ("user_id","provider","model","effective_from");--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "ai_usage_events" ADD CONSTRAINT "ai_usage_events_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "ai_usage_events" ADD CONSTRAINT "ai_usage_events_pricing_id_ai_model_pricing_id_fk" FOREIGN KEY ("pricing_id") REFERENCES "public"."ai_model_pricing"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ai_usage_events_task" ON "ai_usage_events" USING btree ("task_id");--> statement-breakpoint
ALTER TABLE "ai_usage_events" ADD CONSTRAINT "uq_ai_usage_events_dedupe" UNIQUE("user_id","dedupe_key");