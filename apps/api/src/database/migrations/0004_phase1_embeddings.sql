CREATE TABLE IF NOT EXISTS "memory_embeddings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"memory_id" uuid NOT NULL,
	"provider" varchar(64) NOT NULL,
	"model" varchar(128) NOT NULL,
	"dimensions" integer NOT NULL,
	"content_hash" varchar(128) NOT NULL,
	"embedding" "vector",
	"status" varchar(32) DEFAULT 'active' NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"last_error" varchar(500),
	"last_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"invalidated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_memory_embeddings_mem_prov_model_dim" UNIQUE("memory_id","provider","model","dimensions"),
	CONSTRAINT "chk_memory_embeddings_dimensions_positive" CHECK ("memory_embeddings"."dimensions" > 0),
	CONSTRAINT "chk_memory_embeddings_vector_dims_match" CHECK ("memory_embeddings"."embedding" IS NULL OR vector_dims("memory_embeddings"."embedding") = "memory_embeddings"."dimensions"),
	CONSTRAINT "chk_memory_embeddings_active_requires_vector" CHECK ("memory_embeddings"."status" <> 'active' OR "memory_embeddings"."embedding" IS NOT NULL)
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "memory_embeddings" ADD CONSTRAINT "memory_embeddings_memory_id_memories_id_fk" FOREIGN KEY ("memory_id") REFERENCES "public"."memories"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_memory_embeddings_memory_status" ON "memory_embeddings" USING btree ("memory_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_memory_embeddings_config_status" ON "memory_embeddings" USING btree ("provider","model","dimensions","status");