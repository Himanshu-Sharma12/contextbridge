CREATE TABLE IF NOT EXISTS "memories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"project_id" uuid,
	"scope" varchar(16) NOT NULL,
	"memory_type" varchar(32) NOT NULL,
	"title" varchar(200) NOT NULL,
	"content" text NOT NULL,
	"origin" varchar(32) DEFAULT 'user_provided' NOT NULL,
	"status" varchar(32) DEFAULT 'active' NOT NULL,
	"verification_status" varchar(32) DEFAULT 'approved' NOT NULL,
	"confidence" real DEFAULT 1 NOT NULL,
	"freshness_score" real DEFAULT 1 NOT NULL,
	"superseded_by_id" uuid,
	"last_confirmed_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "memory_evidence" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"memory_id" uuid NOT NULL,
	"source_id" uuid,
	"evidence_type" varchar(64) NOT NULL,
	"excerpt" text NOT NULL,
	"file_path" varchar(500),
	"line_range" varchar(64),
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "memory_feedback" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"memory_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"action" varchar(32) NOT NULL,
	"notes" varchar(1000),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "memory_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"memory_id" uuid NOT NULL,
	"source_type" varchar(32) NOT NULL,
	"source_uri" varchar(500),
	"provider" varchar(64),
	"external_id" varchar(255),
	"raw_excerpt_hash" varchar(128),
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "memory_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"memory_id" uuid NOT NULL,
	"version_num" integer NOT NULL,
	"previous_title" varchar(200) NOT NULL,
	"new_title" varchar(200) NOT NULL,
	"previous_content" text NOT NULL,
	"new_content" text NOT NULL,
	"previous_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"new_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"changed_by" uuid NOT NULL,
	"change_reason" varchar(500),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_memory_versions_memory_num" UNIQUE("memory_id","version_num")
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "memories" ADD CONSTRAINT "memories_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "memories" ADD CONSTRAINT "memories_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "memory_evidence" ADD CONSTRAINT "memory_evidence_memory_id_memories_id_fk" FOREIGN KEY ("memory_id") REFERENCES "public"."memories"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "memory_evidence" ADD CONSTRAINT "memory_evidence_source_id_memory_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."memory_sources"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "memory_feedback" ADD CONSTRAINT "memory_feedback_memory_id_memories_id_fk" FOREIGN KEY ("memory_id") REFERENCES "public"."memories"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "memory_feedback" ADD CONSTRAINT "memory_feedback_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "memory_sources" ADD CONSTRAINT "memory_sources_memory_id_memories_id_fk" FOREIGN KEY ("memory_id") REFERENCES "public"."memories"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "memory_versions" ADD CONSTRAINT "memory_versions_memory_id_memories_id_fk" FOREIGN KEY ("memory_id") REFERENCES "public"."memories"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "memory_versions" ADD CONSTRAINT "memory_versions_changed_by_users_id_fk" FOREIGN KEY ("changed_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_memories_user_scope_status" ON "memories" USING btree ("user_id","scope","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_memories_project_status" ON "memories" USING btree ("project_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_memories_type_verification" ON "memories" USING btree ("memory_type","verification_status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_memory_evidence_memory_id" ON "memory_evidence" USING btree ("memory_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_memory_feedback_memory_id" ON "memory_feedback" USING btree ("memory_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_memory_sources_memory_id" ON "memory_sources" USING btree ("memory_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_memory_sources_excerpt_hash" ON "memory_sources" USING btree ("raw_excerpt_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_memory_versions_memory_id" ON "memory_versions" USING btree ("memory_id");