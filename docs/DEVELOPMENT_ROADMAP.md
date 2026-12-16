# ContextBridge — Development Roadmap & Milestone Plan

**Status:** MVP Steps 0–8 implemented; Phases 6–7 planned  
**Last Verified:** 2026-12-09  
**Execution Rule:** Work strictly milestone-by-milestone. Do not advance to the next major milestone until the current milestone passes its acceptance criteria (unit, integration, security, and verification checks) or the user explicitly approves a different sequence.

---

## MVP Target (Phases 0 – 5 Core) — Implemented

The MVP is complete. The 16-step end-to-end acceptance loop (see `docs/PRODUCT_REQUIREMENTS.md` §6) executes against real PostgreSQL + `pgvector` with real auth, verified by `apps/api/test/mvp-end-to-end.test.ts`.

### Phase 0 — Engineering Foundation ✅ Implemented

**Goal:** Establish monorepo, tooling, database, auth, error handling, and CI baseline.

**Deliverables (all complete):**
- Git repository and `pnpm` monorepo (`apps/web`, `apps/api`, `packages/shared-types`, `apps/mcp-server`).
- Docker Compose (`postgres:16` + `pgvector` only; no Redis, no MinIO).
- NestJS backend: typed env validation, `/api/v1` prefix, OpenAPI/Swagger, `pino` structured logging with secret redaction, global exception filter, validation pipe, `/health/live`, `/health/ready`.
- Database migration pipeline + Phase 0 tables (`users`, `user_profiles`, `user_preferences`, `audit_logs`, `permission_grants`).
- Dev-local JWT auth adapter (`AUTH_MODE=dev`) + `/api/v1/auth/*` endpoints (register, login, logout, me).
- React + Vite + Tailwind + TanStack Query shell with login/register flow and authenticated layout shell.
- Testing harness (Vitest + Supertest against test PostgreSQL `contextbridge_test`).

**Exit Criteria:** Met — User can register/log in, `/health/ready` passes, migrations apply cleanly, auth/tenant isolation tests pass.

---

### Phase 1 — Memory Foundation ✅ Implemented

**Goal:** Deliver the core structured memory lifecycle with provenance and semantic search.

**Deliverables (all complete):**
- Phase 1 tables: `projects`, `project_members`, `documents`, `document_versions`, `document_processing_jobs`, `memories`, `memory_sources`, `memory_evidence`, `memory_embeddings`, `memory_versions`, `memory_feedback`.
- Project CRUD and Overview Dashboard.
- Handoff provider service (OpenAI, Gemini, Ollama; manual_copy always available).
- Document import with secret detection pre-scan, candidate memory extraction (`verification_status = 'pending_review'`).
- Memory Center: list/filter, provenance/evidence inspector, approve/reject/edit/scope-switch, soft & permanent deletion.
- Hybrid keyword + pgvector semantic search (`POST /memories/retrieve`).

**Exit Criteria:** Met — User imports a document, extracts candidate memories, reviews/approves them, searches semantically, edits/deletes with full provenance retained.

---

### Phase 2 — Personal & Project Intelligence ✅ Implemented

**Goal:** Build the Personal Intelligence Twin and read-only Project Intelligence Twin + Failure Memory.

**Deliverables (all complete):**
- Phase 2 tables: `personal_identity_profiles`, `workstyle_profiles`, `workstyle_observations`, `user_goals`, `project_repository_profiles`, `project_scans`, `project_technology_profiles`, `project_architecture`, `project_decisions`, `tasks`, `task_outcomes`, `failure_records`.
- Read-only Project DNA Scanner (uploaded docs, authorized local directory with canonical path guard, inline files) linking findings to exact file paths. GitHub scanning **not implemented**.
- Personal Intelligence & Workstyle DNA views (separating temporary observations from confirmed preferences).
- Coding DNA (9 categories with authorship detection, contradiction detection, context selection).
- Project Workspace (Architecture, Tech Stack, Decisions Timeline) and AI Failure Memory UI (`unverified` vs. `confirmed` solution split).
- `memory_relationships` and `memory_conflicts` tables **not created** — no conflict resolution UI.

**Exit Criteria:** Met — Scanning a real repository produces source-linked Project DNA without modifying any repo files; Failure Memory works end-to-end.

---

### Phase 3 — Context Intelligence & Handoff Protocol ✅ Implemented

**Goal:** Combine Personal + Project + Memory into scored, compressed context packages, platform instructions, and AI handoffs.

**Deliverables (all complete):**
- Phase 3 tables: `context_packages`, `context_package_items`, `task_handoffs`.
- Context Retriever + Context Quality Scorer (relevance, freshness, completeness, duplicates, contradictions, token efficiency) + Compressor.
- Platform-specific instruction rendering (`claude_md`, `agents_md`, `cursor_rules`, `copilot_instructions`, `generic_prompt`) inline in context-studio service.
- AI Handoff Protocol generator (`task_handoffs`) with manual_copy, OpenAI, Gemini, Ollama dispatch.
- Context Studio UI with full source/decision transparency.
- `instruction_templates`, `generated_instructions`, `guardrail_policies`, `policy_versions` tables **not created**.

**Exit Criteria:** Met — Requesting help on a feature produces a scored context package, grounded implementation plan, platform instructions, and portable handoff package.

---

### Phase 4 — Visual & Voice Intelligence ✅ Implemented (visual only)

**Goal:** Interactive grounded diagrams.

**Deliverables (complete):**
- Phase 4 tables: `working_state_events`, `working_state_items`, `working_state_test_results`, `working_state_file_changes`, `working_state_conflicts`, `project_working_states`, `workflow_versions`, `workflow_node_states`, `ai_sessions`, `ai_session_turns`, `ai_session_signals`, `learning_user_settings`, `cross_project_patterns`.
- Workflow Studio UI: interactive canvas, dependency-layered graph, verification states (`independently_verified`, `tests_passing`, `manually_marked`, `needs_verification`, `failed`), version diffs, export preview/write.
- Skills module: list, recommend, get, run executable diagnostic skills (react-doctor, improve-codebase-architecture).
- Voice Assistant **not implemented** — no speech input/TTS code exists. `media_assets` table not created.
- `workflows` and `workflow_steps` tables **not created**.

**Exit Criteria:** Met — User generates a grounded workflow diagram, inspects source-linked nodes, exports Mermaid/SVG, runs diagnostic skills.

---

### Phase 5 — AI Usage & Cost Intelligence ✅ Implemented

**Goal:** Accurate provider-independent token telemetry, versioned pricing, and budget alerts.

**Deliverables (all complete):**
- Phase 5 tables: `ai_model_pricing`, `ai_usage_events`, `ai_budgets`, `ai_budget_alerts`, `ai_task_categories`, `model_preferences`.
- Usage capture hooks with strict `measurement_source` attribution (`provider_reported`, `tokenizer_estimate`, `subscription_unmetered`, `imported_metadata`).
- Strict separation of exact vs. estimated vs. unavailable tokens and costs.
- AI Usage & Costs Dashboard + Budget alerts (50%, 75%, 90%, 100%) + forecasts + trend analysis.
- Model efficiency rankings (`suggestion_only`) — never silently changes user's selected model.
- `ai_providers`, `ai_models`, `model_evaluations` tables **not created**.

**Exit Criteria:** Met — All 16 steps of the MVP Central Acceptance Test pass end-to-end with verified tests.

---

## Post-MVP Expansion (Phases 6 – 7) — Planned

### Phase 6 — Integrations & Controlled Automation (Not Started)

- Chrome Manifest V3 extension (explicit user capture, site adapters, optional permissions).
- VS Code extension & ContextBridge MCP server enhancements.
- GitHub App integration (read-only repo scanning via API, least-privilege scopes).
- Workflow execution engine with `workflow_executions` table.
- Permission Manager with `approval_requests` UI and `execution_logs`.
- Execution verification and rollback hooks.
- `permission_grants` table exists but has no API/service/UI implementation.

### Phase 7 — Advanced Intelligence & Collaboration (Not Started)

- Multi-agent orchestration (Architect, Developer, Security, Testing, Documentation, Code Reviewer).
- Full Personal AI Skills Library & marketplace foundation.
- What-if Simulator (labeled estimates + isolated sandboxes).
- Organization/Team multi-tenant intelligence (`organizations`, `organization_members` tables not created).
- Model performance benchmarks (`model_evaluations` table not created).
- Public Developer API.
- `integrations` and `integration_credentials` tables not created.

---

## Key Risks, Dependencies & Mitigations

| Risk / Dependency | Impact | Mitigation |
|---|---|---|
| **Local Node/Postgres setup** | Node via `nvm` is outside default shell PATH; `psql` not installed locally. | Standardize via Docker Compose (`pgvector/pg16`) and explicit Node 20 LTS `.nvmrc` / setup script. |
| **AI extraction & Project DNA accuracy** | Hallucinated memories or architecture erode trust. | Mandate `pending_review` state, file-path evidence links, confidence scores, and AI quality eval fixtures. |
| **Token cost vs. exact telemetry differences** | Providers expose different cached/reasoning token fields; subscription chats lack API cost. | Separate `measurement_source` categories at DB & API layers; link costs to user-entered `pricing_snapshots`. |
| **Prompt injection in imported chats/repos** | Untrusted content could manipulate extraction or tools. | Isolate Memory Engine from all tool execution; treat imports/repos strictly as untrusted data blocks. |
| **Scope explosion (9 engines, 20 UI modules)** | Delays shipping a working product. | Enforce incremental Phase 0–5 MVP boundary; defer Phase 6–7 extensions cleanly behind interfaces. |
| **No Playwright E2E tests** | Frontend-backend integration not browser-tested. | Introduce Playwright for critical user journeys before adding new features. |
