# ContextBridge — Database Design

**Engine:** PostgreSQL 16 with `pgvector` extension  
**Status:** Implemented Schema (54 tables across 14 migration files, phases 0–8)  
**Last Verified:** 2026-12-09  
**Migration Files:** `apps/api/src/database/migrations/` (`0000_phase0_foundation.sql` through `0011_personal_coding_dna.sql`)  
**Schema Source:** `apps/api/src/database/schema/` (`phase0.schema.ts` through `phase8-coding-dna.schema.ts`)  
**Column Naming:** Database columns use snake_case (e.g., `user_id`, `created_at`). Drizzle ORM entity properties use camelCase in TypeScript.

---

## 1. Core Database Engineering Standards

Every table created across migrations MUST adhere to these standards:

1. **Primary Keys:** `UUID` (`gen_random_uuid()`).
2. **Timestamps:** `created_at TIMESTAMPTZ NOT NULL DEFAULT now()` and `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
3. **Referential Integrity:** Explicit `FOREIGN KEY` constraints with well-defined `ON DELETE` behaviors.
4. **Tenant & User Isolation:** Every user-owned or project-owned table includes `user_id` indexed for row-level filtering. `organization_id` is NOT used in MVP (single-user only).
5. **Migration-Only Changes:** All DDL via versioned forward SQL migrations; zero manual schema edits.
6. **Soft Delete vs. Permanent Delete:** Soft delete (`deleted_at TIMESTAMPTZ NULL`) where undo/audit reference is justified (e.g., `projects`, `memories`, `documents`).
7. **Credential Separation:** No `integration_credentials` table exists in MVP. Provider credentials are configured via environment variables only (`OPENAI_API_KEY`, `GEMINI_API_KEY`, `OLLAMA_BASE_URL`).
8. **Incremental Implementation Rule:** Tables are created incrementally by phase across 14 migration files.

---

## 2. Implemented Tables by Domain

All 54 tables below are created by Drizzle migration files. Tables marked **"Not created"** do not exist in the database at all.

### Domain 1: User, Identity & Organization

| Table | Phase | Purpose & Key Columns |
|---|---|---|
| `users` | P0 | `id`, `auth_provider_id`, `email`, `password_hash`, `roles`, `status`, `last_login_at`, `created_at`, `updated_at` |
| `user_profiles` | P0 | `id`, `user_id`, `display_name`, `role_title`, `updated_at` |
| `user_preferences` | P0 | `id`, `user_id`, `privacy_settings`, `updated_at` |
| `personal_identity_profiles` | P2 | `id`, `user_id`, `summary`, `primary_languages`, `preferred_stack`, `tools`, `confirmed_instructions`, `updated_at` |
| `workstyle_profiles` | P2 | `id`, `user_id`, `coding_style`, `communication_style`, `review_preferences`, `updated_at` |
| `workstyle_observations` | P2 | `id`, `user_id`, `signal_type`, `observation`, `source_ref`, `status`, `classification`, `occurrence_count`, `confidence`, `first_seen_at`, `last_seen_at`, `updated_at` |
| `user_goals` | P2 | `id`, `user_id`, `project_id`, `title`, `description`, `status`, `target_date`, `created_at`, `updated_at` |
| `organizations` / `organization_members` | P7 | **Not created** — reserved for Phase 7 multi-tenancy; single-user only in MVP |

---

### Domain 2: Projects & Project DNA

| Table | Phase | Purpose & Key Columns |
|---|---|---|
| `projects` | P1 | `id`, `user_id`, `name`, `slug`, `description`, `status`, `deleted_at`, `created_at`, `updated_at` |
| `project_members` | P1 | `id`, `project_id`, `user_id`, `role` (`owner`, `editor`, `viewer`), `created_at`, `updated_at` |
| `project_repository_profiles` | P2 | `id`, `project_id`, `scan_id`, `git_info`, `classification`, `architecture_layers`, `api_routes`, `database_info`, `tooling_and_ci`, `security_findings`, `file_hashes`, `incremental_stats`, `evidence_refs`, `updated_at` |
| `project_scans` | P2 | `id`, `project_id`, `triggered_by`, `scan_type`, `source_label`, `status` (`completed`, `failed`), `files_scanned`, `error_message`, `created_at` |
| `project_technology_profiles` | P2 | `id`, `project_id`, `scan_id`, `languages`, `frameworks`, `databases`, `dependencies`, `evidence_refs`, `updated_at` |
| `project_architecture` | P2 | `id`, `project_id`, `scan_id`, `summary`, `components`, `conventions`, `evidence_refs`, `updated_at` |
| `project_decisions` | P2 | `id`, `project_id`, `created_by`, `title`, `context`, `decision`, `consequences`, `status`, `verification_status`, `source_refs`, `created_at`, `updated_at` |
| `project_snapshots` | P2 | **Not created** — Project DNA data stored in `project_repository_profiles`, `project_technology_profiles`, `project_architecture` |

---

### Domain 3: Unified Memory (Core Differentiator)

| Table | Phase | Purpose & Key Columns |
|---|---|---|
| `memories` | P1 | `id`, `user_id`, `project_id`, `scope` (`global`, `project`), `memory_type`, `title`, `content`, `origin`, `status` (`active`, `archived`, `superseded`, `rejected`), `verification_status` (`pending_review`, `approved`, `rejected`, `expired`), `confidence`, `freshness_score`, `last_confirmed_at`, `expires_at`, `superseded_by_id`, `deleted_at`, `created_at`, `updated_at` |
| `memory_sources` | P1 | `id`, `memory_id`, `document_id`, `source_type`, `source_uri`, `provider`, `external_id`, `raw_excerpt_hash`, `metadata`, `created_at` |
| `memory_evidence` | P1 | `id`, `memory_id`, `source_id`, `evidence_type`, `excerpt`, `file_path`, `line_range`, `captured_at` |
| `memory_embeddings` | P1 | `id`, `memory_id`, `provider`, `model`, `dimensions`, `content_hash`, `embedding`, `status` (`active`, `invalidated`, `failed`), `attempts`, `last_error`, `invalidated_at`, `created_at`, `updated_at` |
| `memory_versions` | P1 | `id`, `memory_id`, `version_num`, `previous_title`, `new_title`, `previous_content`, `new_content`, `previous_metadata`, `new_metadata`, `changed_by`, `change_reason`, `created_at` |
| `memory_feedback` | P1 | `id`, `memory_id`, `user_id`, `action` (`approve`, `reject`, `confirm`, `flag_stale`, `edit`), `notes`, `created_at` |
| `memory_relationships` | P2 | **Not created** — reserved for future associative memory; no API or UI implementation. |
| `memory_conflicts` | P2 | **Not created** — reserved for future conflict resolution; no API or UI implementation. |

---

### Domain 4: Tasks, Handoffs & AI Failure Memory

| Table | Phase | Purpose & Key Columns |
|---|---|---|
| `tasks` | P2 | `id`, `user_id`, `project_id`, `title`, `objective`, `status` (`in_progress`, `completed`, `failed`, `blocked`, `open`), `created_at`, `updated_at` |
| `task_events` | P2 | **Not created** — timeline events stored in `working_state_events` |
| `task_artifacts` | P2 | **Not created** |
| `task_handoffs` | P3 | `id`, `task_id`, `user_id`, `project_id`, `context_package_id`, `provider`, `model`, `delivery_status`, `delivery_note`, `external_response_summary`, `rendered_prompt`, `created_at` |
| `task_outcomes` | P2 | `id`, `task_id`, `handoff_id`, `user_id`, `project_id`, `outcome` (`success`, `partial`, `failure`), `summary`, `failed_approach`, `error_message`, `working_solution`, `lessons_learned`, `suggested_memory_ids`, `created_at` |
| `failure_records` | P2 | `id`, `user_id`, `project_id`, `task_id`, `failed_approach`, `error_message`, `environment`, `suspected_cause`, `confirmed_cause`, `working_solution`, `solution_status` (`unverified`, `confirmed`), `verification_evidence`, `created_at` |

---

### Domain 5: Context, Instructions & Guardrails

| Table | Phase | Purpose & Key Columns |
|---|---|---|
| `context_packages` | P3 | `id`, `user_id`, `project_id`, `task_title`, `query_text`, `target_platform`, `token_budget`, `estimated_tokens`, `quality_score`, `quality_breakdown`, `compiled_context`, `compiled_instructions`, `created_at`, `updated_at` |
| `context_package_items` | P3 | `id`, `context_package_id`, `item_type`, `reference_id`, `title`, `content`, `source_label`, `relevance_score`, `included`, `inclusion_reason` |
| `instruction_templates` | P3 | **Not created** — platform instruction rendering is inline in `context-studio.service.ts` |
| `generated_instructions` | P3 | **Not created** |
| `guardrail_policies` | P3/P6 | **Not created** — reserved for future permission-controlled automation |
| `policy_versions` | P3/P6 | **Not created** — reserved for future permission-controlled automation |

---

### Domain 6: Automation, Workflows, Permissions & Audit

| Table | Phase | Purpose & Key Columns |
|---|---|---|
| `audit_logs` | P0 | `id`, `user_id`, `project_id`, `action`, `resource_type`, `resource_id`, `outcome`, `request_id`, `ip_address`, `metadata`, `created_at` (immutable append-only) |
| `permission_grants` | P0 | Exists in migration but **no API or service implementation** — reserved for future permission-controlled automation |
| `workflows` | P4 | **Not created** — workflow graph data stored in `workflow_versions` |
| `workflow_steps` | P4 | **Not created** — step data inline in workflow graph JSON |
| `workflow_executions` | P6 | **Not created** — workflows are visual/graph only, not executable |
| `approval_requests` | P6 | **Not created** — no approval UI workflow |
| `execution_logs` | P6 | **Not created** — no execution engine |
| `workflow_versions` | P4 | `id`, `project_id`, `version`, `summary`, `graph`, `diff_from_previous`, `content_hash`, `node_count`, `edge_count`, `repository_head`, `created_by`, `created_at` |
| `workflow_node_states` | P4 | `id`, `project_id`, `node_key`, `manual_status`, `note`, `depends_on`, `phase_key`, `task_id`, `updated_by`, `updated_at` |
| `working_state_events` | P4 | `id`, `project_id`, `task_id`, `event_type`, `origin`, `actor`, `ref_type`, `ref_id`, `ingestion_key`, `created_by`, `created_at`, `occurred_at` |
| `project_working_states` | P4 | `id`, `project_id`, `user_id`, `current_phase`, `summary`, `next_action`, `active_task_id`, `repository_path`, `last_repo_refresh_status`, `last_repo_head`, `last_repo_dirty`, `version`, `created_at`, `updated_at` |
| `working_state_items` | P4 | `id`, `project_id`, `task_id`, `parent_item_id`, `kind`, `title`, `detail`, `status`, `origin`, `actor_provider`, `actor_model`, `created_by`, `created_at`, `completed_at`, `updated_at` |
| `working_state_test_results` | P4 | `id`, `project_id`, `task_id`, `command`, `outcome`, `total`, `passed`, `failed`, `duration_ms`, `summary`, `commit_sha`, `origin`, `recorded_by`, `recorded_at` |
| `working_state_file_changes` | P4 | `id`, `project_id`, `task_id`, `path`, `change_type`, `content_hash`, `base_hash`, `base_commit`, `origin`, `actor_key`, `actor_provider`, `actor_model`, `recorded_by`, `occurred_at` |
| `working_state_conflicts` | P4 | `id`, `project_id`, `path`, `kind`, `severity`, `status`, `summary`, `created_at` |
| `ai_session_turns` | P4 | `id`, `session_id`, `turn_index`, `role`, `content`, `accepted_or_rejected`, `created_at` |
| `ai_session_signals` | P4 | `id`, `session_id`, `user_id`, `signal_type`, `excerpt`, `confidence`, `created_at` |
| `ai_sessions` | P4 | `id`, `user_id`, `project_id`, `external_session_ref`, `platform_id`, `task_type`, `title`, `summary`, `model_used`, `provider_used`, `status`, `unresolved_issues`, `active_files`, `started_at`, `ended_at`, `created_at` |
| `learning_user_settings` | P4 | `id`, `user_id`, `learning_paused`, `default_context_budget`, `compression_level`, `updated_at` |
| `cross_project_patterns` | P4 | `id`, `user_id`, `pattern_type`, `title`, `description`, `technologies`, `supporting_project_ids`, `occurrence_count`, `confidence`, `status`, `created_at`, `updated_at` |
| `personal_coding_patterns` | P8 | `id`, `user_id`, `project_id`, `fingerprint`, `category`, `title`, `description`, `scope`, `status` (`inferred`, `awaiting_review`, `confirmed`, `rejected`), `authorship`, `confidence`, `observation_count`, `source_project_ids`, `file_paths`, `evidence`, `contradicts_pattern_ids`, `enabled_for_context`, `first_observed_at`, `last_observed_at`, `reviewed_at`, `created_at`, `updated_at` |
| `personal_coding_pattern_history` | P8 | `id`, `pattern_id`, `user_id`, `action`, `previous_state`, `new_state`, `note`, `created_at` |
| `ai_task_categories` | P5 | `id`, `task_id`, `user_id`, `category`, `updated_at` |
| `model_preferences` | P5 | `id`, `user_id`, `task_type`, `preferred_provider`, `preferred_model`, `updated_at` |

---

### Domain 7: AI Usage, Pricing & Budgets

| Table | Phase | Purpose & Key Columns |
|---|---|---|
| `ai_providers` | P5 | **Not created** — provider name stored as string in `ai_usage_events` |
| `ai_models` | P5 | **Not created** — model name stored as string in `ai_usage_events` |
| `ai_model_pricing` | P5 | `id`, `user_id`, `provider`, `model`, `input_per_mtok`, `output_per_mtok`, `cached_input_per_mtok`, `reasoning_per_mtok`, `currency`, `effective_from`, `source`, `note`, `created_at` |
| `ai_sessions` | P4 | See Domain 6 — `ai_sessions` table |
| `ai_usage_events` | P5 | `id`, `user_id`, `project_id`, `session_id`, `handoff_id`, `task_id`, `provider`, `model`, `measurement_source` (`provider_reported`, `tokenizer_estimate`, `subscription_unmetered`, `imported_metadata`), `input_tokens`, `output_tokens`, `cached_tokens`, `reasoning_tokens`, `context_window_max`, `context_utilization_pct`, `duration_ms`, `request_status`, `retry_count`, `correction_count`, `task_category`, `cost_amount`, `estimated_cost_usd`, `cost_basis`, `currency`, `pricing_id`, `confidence`, `record_origin`, `dedupe_key`, `occurred_at`, `created_at` |
| `ai_budgets` | P5 | `id`, `user_id`, `name`, `period` (`daily`, `monthly`), `scope`, `project_id`, `provider`, `model`, `metric`, `limit_value`, `currency`, `active`, `created_at` |
| `ai_budget_alerts` | P5 | `id`, `budget_id`, `user_id`, `threshold` (`50`, `75`, `90`, `100`), `period_start`, `triggered_at`, `acknowledged`, `value_at_trigger`, `created_at` |
| `model_evaluations` | P7 | **Not created** — reserved for Phase 7 |

---

### Domain 8: Documents & Storage

| Table | Phase | Purpose & Key Columns |
|---|---|---|
| `integrations` | P2/P6 | **Not created** — no integration management UI; provider credentials via env vars only |
| `integration_credentials` | P2/P6 | **Not created** — credentials stored only via environment variables |
| `integration_events` | P6 | **Not created** |
| `integration_health` | P6 | **Not created** |
| `documents` | P1 | `id`, `user_id`, `project_id`, `scope`, `doc_type`, `filename`, `mime_type`, `size_bytes`, `storage_key`, `sha256`, `status` (`active`, `archived`), `deleted_at`, `created_at`, `updated_at` |
| `document_versions` | P1 | `id`, `document_id`, `version_num`, `storage_key`, `mime_type`, `size_bytes`, `sha256`, `metadata`, `created_by`, `created_at` |
| `media_assets` | P4 | **Not created** — no voice audio or diagram media assets |
| `document_processing_jobs` | P1 | `id`, `document_id`, `document_version_id`, `job_type` (`extract_memories`, `parse_project_doc`), `status`, `attempts`, `error_message`, `started_at`, `finished_at`, `created_at`, `updated_at` |
| `pending_file_deletions` | P1 | `id`, `storage_key`, `attempts`, `last_error`, `created_at`, `updated_at` — cleanup queue for permanent document deletion |
| `documents` storage | P1 | Local filesystem at `.local-storage/documents` (configurable via `DOCUMENT_STORAGE_DIR`). No S3/MinIO object storage. |

---

## 3. Indexing & Query Strategy

- **Vector Search (`memory_embeddings`):** pgvector cosine similarity (`<=>` operator) with HNSW index, filtered by `user_id`, `project_id`, `scope`, and `verification_status`. Embeddings disabled by default (`EMBEDDING_PROVIDER=disabled`); graceful fallback to keyword-only retrieval when no provider configured.
- **Time-Series Usage (`ai_usage_events`):** B-tree indexes on `(user_id, created_at DESC)`, `(project_id, created_at DESC)`, and `(measurement_source, user_id, created_at DESC)`.
- **Audit Logs (`audit_logs`):** Indexed on `(user_id, created_at DESC)` and `(resource_type, resource_id)`.
- **Idempotency:** Unique constraint on `ai_usage_events.dedupe_key`; dedup hashes on `memory_sources.raw_excerpt_hash`.
