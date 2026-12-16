# ContextBridge — API Specification

**Base Path:** `/api/v1`  
**Protocol:** HTTPS REST (JSON) only — no WebSocket endpoint  
**Documentation Standard:** OpenAPI 3.1 generated via `@nestjs/swagger` (served only in authorized/dev environments or behind auth as configured)

---

## 1. Cross-Cutting API Standards

### 1.1 Standard Response & Error Envelopes
**Success Response:**
```json
{
  "data": { },
  "meta": {
    "requestId": "req_01J...",
    "timestamp": "2026-12-01T13:00:00.000Z"
  }
}
```
**Paginated Collection Response:**
```json
{
  "data": [],
  "meta": {
    "requestId": "req_01J...",
    "pagination": {
      "page": 1,
      "pageSize": 25,
      "totalItems": 140,
      "totalPages": 6
    }
  }
}
```
**Standard Error Response:**
```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Human-readable description without internal stack traces or secrets",
    "details": [{ "field": "tokenBudget", "reason": "Must be >= 500" }],
    "requestId": "req_01J..."
  }
}
```

### 1.2 Mandatory Cross-Cutting Controls
- **Authentication:** `Authorization: Bearer <dev-local_jwt>` required on all endpoints except `/health/*` and public auth callbacks. Auth uses a dev-local JWT adapter (HS256, scrypt password hashing, HttpOnly cookies). `AUTH_MODE=dev` required; `DEV_JWT_SECRET` must be ≥32 characters. No Supabase OAuth/SSO in MVP.
- **Validation:** Strict DTO/Zod schema validation (`whitelist: true`, `forbidNonWhitelisted: true`).
- **Pagination, Filtering, Sorting:** Standardized query params `?page=1&pageSize=25&sortBy=createdAt&sortOrder=desc`.
- **Idempotency:** Required `Idempotency-Key` header on retryable mutations (`POST /memories/import`, `POST /usage/events`, `POST /projects/:id/scan`, `POST /workflows/:id/execute`).
- **Rate Limiting:** Per-user & per-IP sliding window limits (stricter on auth, scan, AI generation, and import endpoints).
- **Secret Hygiene:** API responses MUST NEVER return raw API keys, OAuth tokens, decrypted `integration_credentials`, or internal stack traces.

---

## 2. Endpoint Catalogue by Domain

### 2.1 Health & Auth (`/auth`, `/users`) — *Phase 0*
| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/v1/health/live` | Process liveness check *(implemented)* |
| `GET` | `/api/v1/health/ready` | PostgreSQL + `pgvector` readiness check *(implemented)* |
| `POST` | `/api/v1/auth/register` | Register local user account *(implemented, dev-local mode)* |
| `POST` | `/api/v1/auth/login` | Authenticate and set `HttpOnly` cookie / return Bearer JWT *(implemented)* |
| `POST` | `/api/v1/auth/logout` | Clear auth cookies & log logout *(implemented)* |
| `GET` | `/api/v1/auth/me` | Return authenticated user profile & roles *(implemented)* |
| `GET` | `/api/v1/users/me/preferences` | Fetch authenticated user preferences *(implemented)* |
| `PATCH` | `/api/v1/users/me/preferences` | Update UI/privacy/explanation preferences *(implemented)* |
| `POST` | `/api/v1/users/me/export` | Request full user data export |
| `DELETE` | `/api/v1/users/me` | Permanent account & data deletion workflow (requires explicit confirmation) |

### 2.2 Personal Intelligence (`/personal`) — *Phase 2*
| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/v1/personal/profile` | Fetch Personal Intelligence Twin summary |
| `PATCH` | `/api/v1/personal/profile` | User-confirmed updates to Personal AI Identity |
| `GET` | `/api/v1/personal/workstyle` | Retrieve Workstyle DNA (coding, debugging, collaboration patterns) |
| `GET` | `/api/v1/personal/observations` | Inspect candidate observations & evidence weights |
| `POST` | `/api/v1/personal/feedback` | Confirm, correct, or reject inferred workstyle patterns |

### 2.3 Unified Memory (`/memories`) — *Phase 1 (Core) & Phase 2 (Conflicts)*
| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/v1/memories` | List & filter accessible global and project memories (`scope`, `projectId`, `memoryType`, `status`, `verificationStatus`, `origin`, `minConfidence`) *(implemented)* |
| `POST` | `/api/v1/memories` | Create structured memory with source, evidence & v1 version *(implemented)* |
| `GET` | `/api/v1/memories/:id` | Get full memory detail + sources + evidence + version history + feedback *(implemented)* |
| `PATCH` | `/api/v1/memories/:id` | Update active memory content/metadata & append `memory_versions` *(implemented)* |
| `POST` | `/api/v1/memories/:id/sources` | Attach additional source & evidence provenance to a memory *(implemented)* |
| `POST` | `/api/v1/memories/:id/archive` | Archive a memory (`status -> archived`) *(implemented)* |
| `POST` | `/api/v1/memories/:id/restore` | Restore archived/approved-rejected memory (`status -> active`) *(implemented)* |
| `POST` | `/api/v1/memories/:id/transition` | Explicit validated lifecycle status transition *(implemented)* |
| `POST` | `/api/v1/memories/:id/feedback` | Submit feedback (`approve`, `reject`, `confirm`, `flag_stale`, `edit`; requires `editor`+ for project memories—viewers are read-only) *(implemented)* |
| `POST` | `/api/v1/memories/import` | Import conversation JSON/Markdown/text & extract candidates *(not implemented)* — memory extraction from documents is available at `POST /documents/:id/extract` |
| `DELETE` | `/api/v1/memories/:id` | Soft-delete (`editor+`) or permanently delete (`?permanent=true`, `owner`) *(implemented)* |
| `POST` | `/api/v1/memories/retrieve` | Hybrid semantic (`pgvector`) + keyword search *(implemented)* — semantic only when embedding provider enabled; falls back to keyword-only |
| `GET` | `/api/v1/memories/export` | Export memories in JSON/Markdown *(not implemented)* |
| `GET` | `/api/v1/memories/conflicts` | List open duplicate/contradiction pairs *(not implemented)* — `memory_conflicts` table exists but no API |
| `POST` | `/api/v1/memories/conflicts/:id/resolve` | Resolve conflict (`keep_a`, `keep_b`, `merge`, `dismiss`) *(not implemented)* — `memory_conflicts` table exists but no API |

### 2.4 Projects & Project DNA (`/projects`, `/project-scans`) — *Phase 1 & Phase 2*
| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/v1/projects` | List user's accessible projects with `myRole` and pagination *(implemented)* |
| `POST` | `/api/v1/projects` | Create a new project & owner membership *(implemented)* |
| `GET` | `/api/v1/projects/:id` | Get project details (`viewer`+) *(implemented)* |
| `PATCH` | `/api/v1/projects/:id` | Update project metadata/status (`editor`+) *(implemented)* |
| `GET` | `/api/v1/projects/:id/members` | List project members (`viewer`+) *(implemented)* |
| `POST` | `/api/v1/projects/:id/members` | Add project member as `editor` or `viewer` (`owner` only) *(implemented)* |
| `PATCH` | `/api/v1/projects/:id/members/:memberUserId` | Update non-owner member role (`owner` only) *(implemented)* |
| `DELETE` | `/api/v1/projects/:id/members/:memberUserId` | Remove non-owner project member (`owner` only) *(implemented)* |
| `POST` | `/api/v1/projects/:id/transfer-ownership` | Atomically transfer project ownership (`owner` only) *(implemented)* |
| `DELETE` | `/api/v1/projects/:id` | Soft-delete / permanently delete project *(not implemented)* — no delete endpoint in `projects.controller.ts` |
| `POST` | `/api/v1/projects/:id/dna/analyze` | Trigger read-only Project DNA scan (local directory, inline files, or uploaded project docs) *(implemented)* |
| `GET` | `/api/v1/projects/:id/dna` | Fetch Project DNA snapshot (tech profile, architecture, conventions, decisions, latest scan) *(implemented)* |
| `POST` | `/api/v1/projects/:id/dna/decisions` | Record a source-linked project architecture/engineering decision *(implemented)* |
| `PATCH` | `/api/v1/projects/:id/dna/decisions/:decisionId` | Update or verify a project decision *(implemented)* |

### 2.5 Tasks & Failure Memory (`/tasks`) — *Phase 2*
### 2.5 Tasks & Failure Memory — *Phase 2*

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/v1/handoffs/tasks?projectId=` | List tasks for a project *(implemented)* |
| `POST` | `/api/v1/projects/:id/working-state/tasks` | Create a task under working state *(implemented)* |
| `POST` | `/api/v1/handoffs` | Create a task and execute/prepare an AI handoff *(implemented)* |
| `GET` | `/api/v1/handoffs/outcomes?projectId=` | List task outcomes and failure records for a project *(implemented)* |
| `POST` | `/api/v1/outcomes` | Record task outcome and generate pending_review memory suggestions *(implemented)* |
| `GET` | `/api/v1/projects/:id/working-state` | Get current working state (phase, active task, subtasks, blockers, tests, file changes, conflicts) *(implemented)* |
| `PATCH` | `/api/v1/projects/:id/working-state` | Update working state phase/summary/next-action (optimistic concurrency) *(implemented)* |
| `POST` | `/api/v1/projects/:id/working-state/items` | Add a subtask, blocker, issue, note or decision *(implemented)* |
| `POST` | `/api/v1/projects/:id/working-state/test-results` | Record a reported test/verification result *(implemented)* |
| `POST` | `/api/v1/projects/:id/working-state/file-changes` | Report files changed (feeds conflict detection) *(implemented)* |
| `POST` | `/api/v1/projects/:id/working-state/ingest` | Idempotent bulk update from a tool/MCP client *(implemented)* |
| `GET` | `/api/v1/projects/:id/working-state/timeline` | Unified task timeline *(implemented)* |
| `GET` | `/api/v1/projects/:id/working-state/conflicts` | File conflicts between AI tools *(implemented)* |
| `PATCH` | `/api/v1/projects/:id/working-state/conflicts/:conflictId` | Acknowledge/resolve/dismiss a conflict *(implemented)* |

### 2.6 Context, Instructions & Handoffs (`/context-studio`, `/handoffs`, `/instructions`) — *Phase 3*
| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/v1/context-studio/generate` | Assemble Personal + Project + Memory context package; score quality; render platform instructions *(implemented)* |
| `GET` | `/api/v1/context-studio/packages?projectId=` | List generated context packages for a project *(implemented)* |
| `GET` | `/api/v1/context-studio/packages/:id` | Get a context package with item provenance and quality score *(implemented)* |
| `PATCH` | `/api/v1/context-studio/packages/:id` | Review and edit compiled context/instructions before handoff *(implemented)* |
| `POST` | `/api/v1/handoffs` | Create a task and execute/prepare an AI handoff (providers: `manual_copy`, `openai`, `gemini`, `ollama`) *(implemented)* |
| `GET` | `/api/v1/handoffs?projectId=` | List AI handoffs for a project *(implemented)* |
| `GET` | `/api/v1/handoffs/providers` | List AI handoff providers and real configuration availability *(implemented)* |
| `POST` | `/api/v1/outcomes` | Record task outcome (success/partial/failure) and generate pending_review memory suggestions *(implemented)* |
| `GET` | `/api/v1/overview` | Get dashboard overview metrics and recent activity *(implemented)* |

### 2.7 Visual Workflows (`/projects/:id/workflow`) — *Phase 4*
| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/v1/projects/:id/workflow` | Live workflow graph recomputed from current evidence (never writes) *(implemented)* |
| `POST` | `/api/v1/projects/:id/workflow/preview` | Refresh repo state, build candidate workflow, diff against latest saved version *(implemented)* |
| `POST` | `/api/v1/projects/:id/workflow/versions` | Save reviewed candidate as immutable version *(implemented)* |
| `GET` | `/api/v1/projects/:id/workflow/versions` | List saved workflow versions, newest first *(implemented)* |
| `GET` | `/api/v1/projects/:id/workflow/versions/:version` | Get one saved workflow version with full graph *(implemented)* |
| `GET` | `/api/v1/projects/:id/workflow/diff` | Compare two saved versions, or saved version with live *(implemented)* |
| `POST` | `/api/v1/projects/:id/workflow/tasks` | Add a task to the workflow (stored in working state) *(implemented)* |
| `GET` | `/api/v1/projects/:id/workflow/nodes/:key` | Node details: evidence, dependencies, history, instructions, suggested actions *(implemented)* |
| `PATCH` | `/api/v1/projects/:id/workflow/nodes/:key` | Update node status, note, or title/objective *(implemented)* |
| `PUT` | `/api/v1/projects/:id/workflow/nodes/:key/dependencies` | Set node dependencies (cycles rejected) *(implemented)* |
| `POST` | `/api/v1/projects/:id/workflow/nodes/:key/blockers` | Record a blocker on a task *(implemented)* |
| `POST` | `/api/v1/projects/:id/workflow/export/preview` | Render report files, show what writing would create (writes nothing) *(implemented)* |
| `POST` | `/api/v1/projects/:id/workflow/export` | Write confirmed reports into `<repository>/contextbridge/` (explicit confirmation) *(implemented, gated by `PROJECT_EXPORT_WRITE_ENABLED`)* |
| `GET` | `/api/v1/projects/:id/workflow/export/files/:name` | Render one report for download *(implemented)* |

Voice narration (`/workflows/:id/narrate`), workflow execution (`/workflows/:id/execute`), and approvals (`/approvals/*`) are **not implemented** — related tables exist but no API or UI.

### 2.8 AI Usage & Budgets (`/usage/events`, `/usage/summary`, `/models/*`, `/budgets/*`) — *Phase 5*
| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/v1/usage/events` | Record normalized usage event (with `measurementSource` & dedupeKey) *(implemented)* |
| `GET` | `/api/v1/usage/summary` | Get aggregated token usage and measurement attribution summary *(implemented)* — totals split by exact/estimated/unavailable, by provider, by model, by project, by task; budget progress and alerts included |
| `POST` | `/api/v1/usage/pricing` | Create an append-only model pricing snapshot *(implemented)* |
| `GET` | `/api/v1/usage/pricing` | List all pricing snapshots for the user *(implemented)* |
| `POST` | `/api/v1/usage/calculate-missing-costs` | Price events that have tokens but no cost, using price snapshot in effect at event time *(implemented)* |
| `GET` | `/api/v1/models/preferences` | List user-configured model preferences by task type *(implemented)* |
| `PUT` | `/api/v1/models/preferences` | Set preferred provider and model for a task type *(implemented)* |
| `GET` | `/api/v1/models/recommend?taskType=` | Get transparent, optional model recommendation for a task type *(implemented)* |
| `POST` | `/api/v1/sessions/prepare-context` | Prepare compact, budget-aware starting context for a new AI session *(implemented)* |
| `POST` | `/api/v1/budgets` | Configure daily/monthly/project/provider/model budget *(implemented)* |
| `PATCH` | `/api/v1/budgets/:id` | Update budget name/limit/active *(implemented)* |
| `DELETE` | `/api/v1/budgets/:id` | Delete a budget *(implemented)* |
| `GET` | `/api/v1/budgets/alerts` | Retrieve 50%/75%/90%/100% budget alerts *(implemented)* |
| `PATCH` | `/api/v1/budgets/alerts/:id/acknowledge` | Acknowledge a budget alert *(implemented)* |
| `POST` | `/api/v1/usage/tasks/:taskId/category` | Set task category for efficiency analysis *(implemented)* |

Usage events tag `measurementSource: 'provider_reported' | 'tokenizer_estimate' | 'subscription_unmetered' | 'imported_metadata'`. Costs are never invented — calculated only from user-entered price snapshots.

### 2.9 Documents (`/documents`) — *Phase 1*
| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/v1/documents` | Upload UTF-8/base64 document (<= 2 MB, MIME/content validated, secret-scanned) *(implemented)* |
| `GET` | `/api/v1/documents` | List & filter accessible global and project documents *(implemented)* |
| `GET` | `/api/v1/documents/:id` | Fetch document metadata, versions & processing jobs *(implemented)* |
| `PATCH` | `/api/v1/documents/:id` | Rename or archive/restore document (`editor`+) *(implemented)* |
| `POST` | `/api/v1/documents/:id/versions` | Upload a new document version (`editor`+) *(implemented)* |
| `GET` | `/api/v1/documents/:id/download` | Download stored document version securely *(implemented)* |
| `POST` | `/api/v1/documents/:id/jobs` | Enqueue processing job (`extract_memories` / `parse_project_doc`, `editor`+) *(implemented)* |
| `POST` | `/api/v1/documents/:id/jobs/:jobId/retry` | Retry a failed processing job (`editor`+) *(implemented)* |
| `DELETE` | `/api/v1/documents/:id` | Soft-delete (`editor+`) or permanently delete (`?permanent=true`, `owner`) *(implemented)* |
| `POST` | `/api/v1/documents/:id/extract` | Extract pending_review candidate memories from a stored document *(implemented)* |

Document storage is local filesystem at `.local-storage/documents` (configurable via `DOCUMENT_STORAGE_DIR`). No S3/MinIO object storage.

Integrations management (`/integrations/*`) is **not implemented** — `integrations` and `integration_credentials` tables exist but no API or UI. Provider credentials are configured via environment variables (`OPENAI_API_KEY`, `GEMINI_API_KEY`, `OLLAMA_BASE_URL`) only.

---

### 2.10 Personal Intelligence (`/personal-intelligence`) — *Phase 2*

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/v1/personal-intelligence` | Get Personal Intelligence Twin snapshot (identity, workstyle, observations, goals) *(implemented)* |
| `PUT` | `/api/v1/personal-intelligence/profile` | Update Personal Identity Profile, workstyle, and confirmed instructions *(implemented)* |
| `POST` | `/api/v1/personal-intelligence/observations/extract` | Extract pending_review workstyle observations from imported text *(implemented)* |
| `POST` | `/api/v1/personal-intelligence/observations/:id/review` | Approve, edit, or reject an inferred workstyle observation *(implemented)* |
| `POST` | `/api/v1/personal-intelligence/goals` | Create a personal or project-linked goal *(implemented)* |
| `PATCH` | `/api/v1/personal-intelligence/goals/:id` | Update a personal goal *(implemented)* |
| `DELETE` | `/api/v1/personal-intelligence/goals/:id` | Delete a personal goal *(implemented)* |
| `GET` | `/api/v1/personal-intelligence/coding-dna` | Get Personal Coding DNA overview, patterns, and evidence *(implemented)* |
| `POST` | `/api/v1/personal-intelligence/coding-dna/analyze` | Analyze authorized projects to extract/update Coding DNA patterns *(implemented)* |
| `PATCH` | `/api/v1/personal-intelligence/coding-dna/patterns/:id` | Approve, reject, edit, re-scope, or toggle context for a Coding DNA pattern *(implemented)* |
| `GET` | `/api/v1/personal-intelligence/coding-dna/patterns/:id/history` | Get provenance and review history for a Coding DNA pattern *(implemented)* |

### 2.11 Sessions & Platforms (`/platforms`, `/sessions`) — *Phase 4*

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/v1/platforms` | List supported AI platform adapters and their honest capabilities *(implemented)* |
| `POST` | `/api/v1/sessions/import` | Import and normalize an AI conversation/session with deduplication by content hash *(implemented)* |
| `GET` | `/api/v1/sessions?projectId=` | List normalized AI sessions for the authenticated user *(implemented)* |
| `GET` | `/api/v1/sessions/:id` | Get normalized AI session detail, turns, and extracted signals *(implemented)* |

### 2.12 Learning & Cross-Project Patterns (`/learning/*`) — *Phase 4*

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/v1/learning/settings` | Get learning settings (pause, default context budget, compression level) *(implemented)* |
| `PATCH` | `/api/v1/learning/settings` | Update learning settings *(implemented)* |
| `POST` | `/api/v1/learning/analyze` | Run learning analysis: aggregate session signals into observations, detect cross-project patterns *(implemented)* |
| `GET` | `/api/v1/learning/cross-project-patterns` | List cross-project patterns (shared tech stacks, conventions across 2+ projects) *(implemented)* |
| `PATCH` | `/api/v1/learning/cross-project-patterns/:patternId/review` | Approve or reject a cross-project pattern *(implemented)* |
| `GET` | `/api/v1/learning/workspace-recommendations` | Get workspace recommendations: similar projects, reusable patterns, mistakes to avoid, model recommendation *(implemented)* |
| `POST` | `/api/v1/learning/export` | Export all learned data (settings, observations, patterns, sessions, preferences) *(implemented)* |
| `DELETE` | `/api/v1/learning/data` | Delete all learned data for the user *(implemented)* |

### 2.13 Local AI (`/local-ai/*`) — *Optional, Ollama*

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/v1/local-ai/status` | Discover local/remote Ollama models, check health, compute hardware-aware recommendations *(implemented)* |
| `GET` | `/api/v1/local-ai/health` | Check local Ollama server reachability and model counts *(implemented)* |

### 2.14 Embeddings (`/embeddings/*`, `/memories/*/embeddings/*`) — *Optional, disabled by default*

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/v1/embeddings/config` | Get active embedding provider, model, and dimension configuration *(implemented)* |
| `GET` | `/api/v1/embeddings/incompatible?projectId=` | Detect active embeddings from incompatible provider/model/dimension *(implemented)* |
| `POST` | `/api/v1/embeddings/reembed` | Controlled re-embedding for eligible memories *(implemented)* |
| `GET` | `/api/v1/memories/:id/embeddings` | Get embedding metadata records for a memory (no raw vectors) *(implemented)* |
| `POST` | `/api/v1/memories/:id/embeddings/sync?force=` | Generate or retry embedding for an eligible memory *(implemented)* |

Embedding provider is `disabled` by default (`EMBEDDING_PROVIDER=disabled`); semantic memory search gracefully falls back to keyword-only retrieval.

### 2.15 Skills (`/skills`) — *Implemented*

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/v1/skills?projectId=` | List installed Agent Skills (SKILL.md) across project, workspace, and global roots *(implemented)* |
| `POST` | `/api/v1/skills/recommend` | Recommend relevant Agent Skills for a task objective and optional project stack *(implemented)* |
| `GET` | `/api/v1/skills/:slug?projectId=` | Get full SKILL.md content and reference files for a skill *(implemented)* |
| `POST` | `/api/v1/skills/:slug/run` | Run an executable diagnostic skill (e.g. react-doctor, improve-codebase-architecture) on a linked project *(implemented)* |

Skills are scanned from `.agents/skills` directories in project, workspace, and global roots. Two skills are executable: `react-doctor` and `improve-codebase-architecture`. Skill execution requires a linked local repository.

### 2.16 MCP Server (`apps/mcp-server`) — *18 stdio JSON-RPC Tools*

| Tool | Purpose |
|---|---|
| `get_personal_workstyle` | Retrieve personal workstyle, coding style, and confirmed instructions |
| `get_user_coding_preferences` | Retrieve preferred programming languages, frameworks, tools, and conventions |
| `get_relevant_project_history` | Retrieve Project DNA and approved cross-project patterns for a project |
| `get_previous_similar_tasks` | Retrieve previous tasks and relevant verified memories for a query |
| `get_recommended_instructions` | Get workspace and personal recommendations for a detected technology stack |
| `prepare_new_session_context` | Assemble a compact, budget-aware starting context packet for a new AI session |
| `get_model_recommendation` | Get transparent, optional model recommendation for a task type |
| `get_context_budget` | Get the user's default context token budget, compression level, and learning pause status |
| `record_task_outcome` | Record a task outcome, failure/solution, and generate pending_review memory suggestions |
| `suggest_personal_profile_update` | Propose a pending_review personal workstyle observation (never auto-confirmed) |
| `get_project_working_state` | Read what is happening on a project right now (phase, active task, subtasks, blockers, tests, file changes, conflicts) |
| `get_latest_handoff` | Fetch the most recent prepared handoff for a project |
| `report_working_state_update` | Report progress (note, subtasks, test results, file changes) with idempotent ingestion key |
| `report_ai_usage` | Report AI usage with strict measurementSource attribution |
| `list_skills` | List Agent Skills installed in ContextBridge or recommend skills matching a query |
| `get_skill` | Retrieve the full SKILL.md playbook and reference files for a specific skill slug |
| `run_skill_check` | Run an executable diagnostic skill on a linked project repository |

All 18 tools forward to the ContextBridge REST API (`/api/v1`) with bearer token auth. The MCP server runs over stdio and requires manual client configuration (`CONTEXTBRIDGE_API_URL`, `CONTEXTBRIDGE_API_TOKEN`).
