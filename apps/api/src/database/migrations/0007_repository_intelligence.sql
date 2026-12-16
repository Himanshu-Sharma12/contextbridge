CREATE TABLE IF NOT EXISTS "project_repository_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"scan_id" uuid NOT NULL,
	"git_info" jsonb NOT NULL,
	"classification" jsonb NOT NULL,
	"architecture_layers" jsonb NOT NULL,
	"api_routes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"database_info" jsonb NOT NULL,
	"tooling_and_ci" jsonb NOT NULL,
	"security_findings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"file_hashes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"incremental_stats" jsonb NOT NULL,
	"evidence_refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "project_repository_profiles" ADD CONSTRAINT "project_repository_profiles_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "project_repository_profiles" ADD CONSTRAINT "project_repository_profiles_scan_id_project_scans_id_fk" FOREIGN KEY ("scan_id") REFERENCES "public"."project_scans"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_project_repo_profiles_project" ON "project_repository_profiles" USING btree ("project_id");