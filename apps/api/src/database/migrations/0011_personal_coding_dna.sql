CREATE TABLE IF NOT EXISTS "personal_coding_patterns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"project_id" uuid,
	"fingerprint" varchar(256) NOT NULL,
	"category" varchar(48) NOT NULL,
	"title" varchar(200) NOT NULL,
	"description" text NOT NULL,
	"scope" varchar(16) DEFAULT 'project' NOT NULL,
	"status" varchar(24) DEFAULT 'inferred' NOT NULL,
	"authorship" varchar(24) DEFAULT 'unknown' NOT NULL,
	"confidence" real DEFAULT 0.5 NOT NULL,
	"observation_count" integer DEFAULT 1 NOT NULL,
	"source_project_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"file_paths" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"evidence" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"contradicts_pattern_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"enabled_for_context" boolean DEFAULT true NOT NULL,
	"first_observed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_observed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_coding_patterns_user_scope_proj_fp" UNIQUE NULLS NOT DISTINCT ("user_id","scope","project_id","fingerprint")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "personal_coding_pattern_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pattern_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"action" varchar(32) NOT NULL,
	"previous_state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"new_state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"note" varchar(500) DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "personal_coding_patterns" ADD CONSTRAINT "personal_coding_patterns_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "personal_coding_patterns" ADD CONSTRAINT "personal_coding_patterns_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "personal_coding_pattern_history" ADD CONSTRAINT "personal_coding_pattern_history_pattern_id_personal_coding_patterns_id_fk" FOREIGN KEY ("pattern_id") REFERENCES "public"."personal_coding_patterns"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "personal_coding_pattern_history" ADD CONSTRAINT "personal_coding_pattern_history_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_coding_patterns_user_status" ON "personal_coding_patterns" ("user_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_coding_patterns_user_scope" ON "personal_coding_patterns" ("user_id","scope");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_coding_pattern_history_pattern" ON "personal_coding_pattern_history" ("pattern_id","created_at");
