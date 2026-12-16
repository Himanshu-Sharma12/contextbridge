CREATE TABLE IF NOT EXISTS "handoff_packages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid,
	"version" integer NOT NULL,
	"destination" varchar(32) NOT NULL,
	"status" varchar(24) DEFAULT 'prepared' NOT NULL,
	"source_provider" varchar(64),
	"source_model" varchar(128),
	"source_session_id" uuid,
	"source_origin" varchar(16),
	"state_version" integer NOT NULL,
	"repo_head" varchar(64),
	"content_hash" varchar(64) NOT NULL,
	"snapshot" jsonb NOT NULL,
	"rendered_markdown" text NOT NULL,
	"estimated_tokens" integer DEFAULT 0 NOT NULL,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"supersedes_id" uuid,
	"task_handoff_id" uuid,
	"delivery_method" varchar(32),
	"delivered_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "project_working_states" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"current_phase" varchar(120),
	"summary" text DEFAULT '' NOT NULL,
	"next_action" text,
	"active_task_id" uuid,
	"repository_path" text,
	"repository_label" varchar(255),
	"last_repo_head" varchar(64),
	"last_repo_branch" varchar(255),
	"last_repo_dirty" boolean,
	"last_repo_refresh_at" timestamp with time zone,
	"last_repo_refresh_status" varchar(16) DEFAULT 'never' NOT NULL,
	"last_repo_refresh_note" varchar(500),
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_working_states_project_id_unique" UNIQUE("project_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "working_state_conflicts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"file_path" varchar(500) NOT NULL,
	"kind" varchar(32) NOT NULL,
	"severity" varchar(16) NOT NULL,
	"status" varchar(16) DEFAULT 'open' NOT NULL,
	"summary" varchar(500) NOT NULL,
	"involved" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"detected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"resolution_note" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "working_state_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid,
	"event_type" varchar(32) NOT NULL,
	"summary" varchar(500) NOT NULL,
	"origin" varchar(16) DEFAULT 'manual' NOT NULL,
	"actor_provider" varchar(64),
	"actor_model" varchar(128),
	"actor_session_id" uuid,
	"ref_type" varchar(40),
	"ref_id" uuid,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ingestion_key" varchar(160),
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "working_state_file_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid,
	"path" varchar(500) NOT NULL,
	"change_type" varchar(16) NOT NULL,
	"content_hash" varchar(64),
	"base_hash" varchar(64),
	"base_commit" varchar(64),
	"origin" varchar(16) DEFAULT 'manual' NOT NULL,
	"actor_key" varchar(220) NOT NULL,
	"actor_provider" varchar(64),
	"actor_model" varchar(128),
	"actor_session_id" uuid,
	"recorded_by" uuid,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "working_state_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid,
	"parent_item_id" uuid,
	"kind" varchar(16) NOT NULL,
	"title" varchar(200) NOT NULL,
	"detail" text,
	"status" varchar(16) DEFAULT 'pending' NOT NULL,
	"origin" varchar(16) DEFAULT 'manual' NOT NULL,
	"actor_provider" varchar(64),
	"actor_model" varchar(128),
	"actor_session_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "working_state_test_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid,
	"command" varchar(300) NOT NULL,
	"outcome" varchar(16) NOT NULL,
	"total" integer,
	"passed" integer,
	"failed" integer,
	"duration_ms" integer,
	"summary" text,
	"commit_sha" varchar(64),
	"origin" varchar(16) DEFAULT 'manual' NOT NULL,
	"actor_provider" varchar(64),
	"actor_model" varchar(128),
	"actor_session_id" uuid,
	"recorded_by" uuid,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "handoff_packages" ADD CONSTRAINT "handoff_packages_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "handoff_packages" ADD CONSTRAINT "handoff_packages_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "handoff_packages" ADD CONSTRAINT "handoff_packages_source_session_id_ai_sessions_id_fk" FOREIGN KEY ("source_session_id") REFERENCES "public"."ai_sessions"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "handoff_packages" ADD CONSTRAINT "handoff_packages_supersedes_id_handoff_packages_id_fk" FOREIGN KEY ("supersedes_id") REFERENCES "public"."handoff_packages"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "handoff_packages" ADD CONSTRAINT "handoff_packages_task_handoff_id_task_handoffs_id_fk" FOREIGN KEY ("task_handoff_id") REFERENCES "public"."task_handoffs"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "handoff_packages" ADD CONSTRAINT "handoff_packages_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "project_working_states" ADD CONSTRAINT "project_working_states_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "project_working_states" ADD CONSTRAINT "project_working_states_active_task_id_tasks_id_fk" FOREIGN KEY ("active_task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "project_working_states" ADD CONSTRAINT "project_working_states_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "working_state_conflicts" ADD CONSTRAINT "working_state_conflicts_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "working_state_conflicts" ADD CONSTRAINT "working_state_conflicts_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "working_state_events" ADD CONSTRAINT "working_state_events_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "working_state_events" ADD CONSTRAINT "working_state_events_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "working_state_events" ADD CONSTRAINT "working_state_events_actor_session_id_ai_sessions_id_fk" FOREIGN KEY ("actor_session_id") REFERENCES "public"."ai_sessions"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "working_state_events" ADD CONSTRAINT "working_state_events_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "working_state_file_changes" ADD CONSTRAINT "working_state_file_changes_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "working_state_file_changes" ADD CONSTRAINT "working_state_file_changes_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "working_state_file_changes" ADD CONSTRAINT "working_state_file_changes_actor_session_id_ai_sessions_id_fk" FOREIGN KEY ("actor_session_id") REFERENCES "public"."ai_sessions"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "working_state_file_changes" ADD CONSTRAINT "working_state_file_changes_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "working_state_items" ADD CONSTRAINT "working_state_items_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "working_state_items" ADD CONSTRAINT "working_state_items_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "working_state_items" ADD CONSTRAINT "working_state_items_parent_item_id_working_state_items_id_fk" FOREIGN KEY ("parent_item_id") REFERENCES "public"."working_state_items"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "working_state_items" ADD CONSTRAINT "working_state_items_actor_session_id_ai_sessions_id_fk" FOREIGN KEY ("actor_session_id") REFERENCES "public"."ai_sessions"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "working_state_items" ADD CONSTRAINT "working_state_items_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "working_state_test_results" ADD CONSTRAINT "working_state_test_results_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "working_state_test_results" ADD CONSTRAINT "working_state_test_results_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "working_state_test_results" ADD CONSTRAINT "working_state_test_results_actor_session_id_ai_sessions_id_fk" FOREIGN KEY ("actor_session_id") REFERENCES "public"."ai_sessions"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "working_state_test_results" ADD CONSTRAINT "working_state_test_results_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_handoff_packages_project_version" ON "handoff_packages" USING btree ("project_id","version");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_handoff_packages_dest_hash" ON "handoff_packages" USING btree ("project_id","destination","content_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ws_conflicts_project_status" ON "working_state_conflicts" USING btree ("project_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_ws_conflicts_live" ON "working_state_conflicts" USING btree ("project_id","file_path","kind") WHERE status in ('open', 'acknowledged');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ws_events_project_occurred" ON "working_state_events" USING btree ("project_id","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_ws_events_ingestion" ON "working_state_events" USING btree ("project_id","ingestion_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ws_changes_project_path" ON "working_state_file_changes" USING btree ("project_id","path","occurred_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ws_items_project_task" ON "working_state_items" USING btree ("project_id","task_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ws_tests_project_recorded" ON "working_state_test_results" USING btree ("project_id","recorded_at");