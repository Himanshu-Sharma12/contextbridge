# ContextBridge — System Architecture

**Status:** Implemented Architecture (MVP Steps 0–8 complete)  
**Last Verified:** 2026-12-09  
**Target Stack:** React 18 + TypeScript + Vite + Tailwind CSS | Node.js 20 + NestJS 10 + TypeScript | PostgreSQL 16 + pgvector | Local filesystem document storage | Dev-local JWT authentication

---

## 1. Repository Assessment (Current State)

Based on direct read-only inspection of `/Users/hinanshu-sharma/Desktop/context memory`:
- **Repository Status:** Initialized Git repository; full ContextBridge monorepo with three apps and one shared package.
- **Application Code:** Substantially implemented — 18 NestJS API modules, React web frontend (13 feature areas including skills), stdio MCP server (18 tools), shared Zod/TypeScript schemas, 14 Drizzle migration files (54 tables), 30+ Vitest test files.
- **Existing Files:**
  - `apps/api/` — NestJS backend with auth, memories, personal-intelligence, coding-dna, project-dna, projects, documents, embeddings, context-studio, handoffs, working-state, workflow, sessions, token-intelligence, learning, local-ai, usage-analytics, health modules.
  - `apps/web/` — React + Vite + Tailwind SPA with auth, dashboard, personal intelligence, memory center, projects, context studio, working state, handoff, usage analytics, workflow, documents, and outcomes features.
  - `apps/mcp-server/` — Stdio JSON-RPC MCP server exposing 18 tools.
  - `packages/shared-types/` — 18 shared Zod schema + TypeScript DTO modules.
  - `apps/api/src/database/migrations/` — 14 SQL migration files (`0000_phase0_foundation.sql` through `0011_personal_coding_dna.sql`).
  - `apps/api/test/` — 30+ Vitest suites including `mvp-end-to-end.test.ts` (complete 9-stage workflow test against real PostgreSQL + pgvector).
  - `ContextBridge — Master Product Blueprint` — product specification.
  - `ContextBridge — Master AI Development Prompt` — engineering & governance instructions.
  - `unslop/` — related UI skill repository (not ContextBridge application code).
- **Environment Tooling:** macOS (Apple Silicon), Node.js via `nvm` (pinned to `20.19.5` in `.nvmrc`), `pnpm@9.15.4` (workspaces), Docker Desktop for PostgreSQL 16 + pgvector. PostgreSQL CLI not required on default PATH when using Docker.

---

## 2. Architectural Principles & Hard Boundaries

1. **Modular Monolith First:** Build a cleanly separated NestJS modular backend and React SPA frontend inside a single TypeScript monorepo (`pnpm` workspaces). Avoid premature microservices while keeping engine boundaries strict so workers or services can split later.
2. **Strict Engine Separation:**
   - The **Memory Engine** must **never** directly execute external actions or tools.
   - All external or state-mutating actions must pass through the **Permission / Trust Engine** and **Automation / Approval Layer**.
   - **AI Providers** (OpenAI, Gemini, Ollama) are isolated behind `HandoffProviderService` which normalizes prompts, responses, errors, and token telemetry. Anthropic is not implemented in MVP.
3. **Evidence & Grounding:**
   - Repository scanning (Project DNA) is strictly **read-only** and links observations to concrete file paths/commits.
   - Visual diagrams tag edges/nodes with `evidenceType: 'verified' | 'inferred' | 'illustrative'`.
   - Usage events tag `measurementSource: 'provider_reported' | 'tokenizer_estimate' | 'manual_import' | 'subscription_unmetered'`.
4. **No Unnecessary Infrastructure in MVP:** PostgreSQL + `pgvector` serves both relational and vector similarity workloads—do **not** add a separate vector DB or graph DB in MVP. Add Redis only when async background job queues (BullMQ) or caching are introduced (Phase 6+).

---

## 3. High-Level System Architecture & Data Flow

```
+-------------------------------------------------------------------------+
|                           COLLECTION & CLIENTS                          |
|  Web App (React/Vite) | Manual Document Imports | MCP Server (stdio) |
|  Local Folder Scanner (Read-Only)   | [Phase 6: Chrome, VS Code] |
+------------------------------------+------------------------------------+
                                     | HTTPS / REST (/api/v1) only
                                     v
+-------------------------------------------------------------------------+
|                        API GATEWAY & TRUST BOUNDARY                     |
|  Dev-Local JWT Auth Guard | RBAC & Tenant Isolation | Zod/DTO Validation |
|  Rate Limiting | Idempotency Keys | Secret Redaction | Audit Interceptor|
+------------------------------------+------------------------------------+
                                     |
        +----------------------------+----------------------------+
        v                            v                            v
+------------------+      +---------------------+      +------------------+
| INTELLIGENCE     |      | CONTEXT & REASONING |      | USAGE & TRUST    |
| PROCESSING       |      | LAYER               |      | GOVERNANCE       |
| - Personal DNA   |      | - Context Retriever |      | - Token Telemetry|
| - Unified Memory |      | - Quality Scorer    |      | - Pricing Snapsh.|
| - Project DNA    |      | - Compression       |      | - Budget Alerts  |
|   (Read-Only)    |      | - Instruction Comp. |      | - Permission Gate|
| - Failure Memory |      | - Handoff Protocol  |      | - Approval Queue |
| - Conflict Check |      | - Diagram Generator |      | - Audit Logs     |
+--------+---------+      +----------+----------+      +--------+---------+
         |                           |                          |
         +---------------------------+--------------------------+
                                     |
         +---------------------------+---------------------------+
         v                                                       v
+-----------------------------------+    +--------------------------------+
|       DATA & STORAGE LAYER        |    |   AI PROVIDER ADAPTER LAYER    |
|  PostgreSQL 16 + pgvector         |    |  Common Interface              |
|  Local filesystem document storage|    |  - OpenAI (API key required)   |
|  (`.local-storage/documents`)     |    |  - Gemini (API key required)   |
|                                   |    |  - Ollama (local, optional)  |
+-----------------------------------+    +--------------------------------+
```

### Core Request/Intelligence Loop
1. **Ingest & Normalize:** Conversation exports, project files, or API events enter via validated `/api/v1` endpoints or authorized connectors and are normalized with `source`, `timestamp`, `scope`, and `provenance`.
2. **Process (Async/Sync):** Extraction jobs propose candidate memories (with confidence & evidence) or build Project DNA profiles without mutating user-confirmed truth automatically.
3. **Store:** Relational metadata + `pgvector` embeddings stored in PostgreSQL with strict `user_id` / `project_id` scoping.
4. **Compose Context:** Context Engine retrieves Personal Twin + Project DNA + verified Memories, runs duplicate/contradiction checks, computes a `ContextQualityScore`, compresses to budget, and compiles platform-specific instructions or handoff packages.
5. **Explain & Execute:** Visual Engine builds React Flow / Mermaid models; any automation action checks `permission_grants` and creates `approval_requests` before execution.
6. **Measure & Learn:** Provider adapters emit `ai_usage_events` tied to `pricing_snapshots`; verified task outcomes feed back into Memory and Workstyle observations.

---

## 4. Actual Monorepo Folder Structure

```text
contextbridge/
├── apps/
│   ├── api/                 # NestJS backend — 18 modules
│   ├── web/                 # React 18 + Vite + Tailwind SPA — 13 feature areas (incl. skills)
│   └── mcp-server/          # Stdio JSON-RPC MCP server — 18 tools
├── packages/
│   └── shared-types/        # 18 Zod schema + TypeScript DTO modules
├── docs/
├── infra/
│   ├── docker/
│   │   └── init-pgvector.sql
│   └── docker-compose.yml   # PostgreSQL 16 + pgvector only
├── scripts/
├── unslop/
├── .env, .env.example, .gitignore, .nvmrc (20.19.5), .npmrc
├── package.json, pnpm-lock.yaml, pnpm-workspace.yaml, tsconfig.base.json
├── README.md
├── ContextBridge — Master Product Blueprint
├── ContextBridge — Master AI Development Prompt
└── GLOSSARY.md, CODE_OF_CONDUCT.md, CONTRIBUTING.md, SECURITY.md, LICENSE
```

---

## 5. Key Technology Decisions & Rationale

| Area | Decision | Rationale |
|---|---|---|
| **Package Manager / Monorepo** | `pnpm` workspaces | Strict dependency isolation, fast installs, clean sharing of `shared-types` between NestJS and Vite. |
| **Frontend** | React 18+, TypeScript (strict), Vite, Tailwind CSS, TanStack Query, React Flow, Mermaid, Framer Motion | Directly mandated by specification; React Flow + Mermaid cover both interactive canvases and portable text export. |
| **Backend** | NestJS + TypeScript (strict), REST `/api/v1`, OpenAPI (`@nestjs/swagger`) | Enforces modular boundaries matching the 9 engines, built-in DI for testing and provider adapters, native OpenAPI generation. |
| **ORM & Migrations** | Drizzle ORM with SQL migrations + raw SQL support for `pgvector` (`vector(1536)` + HNSW cosine index) | Type-safe queries with explicit migration history (`drizzle-kit generate` / `drizzle-kit migrate`); raw parameterized SQL for cosine distance `<=>` queries. 14 migration files across phases 0–8 (54 tables). |
| **Database** | PostgreSQL 16 + `pgvector` | Required relational + semantic store without premature separate vector/graph DBs. |
| **Async Jobs & Cache** | None (synchronous processing) | Document processing jobs, repo scans, and embedding syncs run synchronously within HTTP requests. Redis + BullMQ deferred to Phase 6+ when async background jobs are needed. |
| **Auth** | Dev-local JWT adapter (HS256, scrypt password hashing, HttpOnly cookies) | `AUTH_MODE=dev` local adapter only; throws if `NODE_ENV=production`. No Supabase OAuth/SSO in MVP. `DEV_JWT_SECRET` must be ≥32 characters. |
| **Validation** | `zod` (shared schemas) + NestJS validation pipes | Single source of truth for request validation and frontend form/API types. |
| **Testing** | Vitest (unit + integration), Supertest against test PostgreSQL | 30+ test suites including `mvp-end-to-end.test.ts` (complete 9-stage workflow against real PostgreSQL + pgvector). No Playwright E2E suite exists. |

---

## 6. Deployment & Observability Topology (MVP)

- **Local Development:** `docker compose -f infra/docker-compose.yml up -d` running PostgreSQL 16 (`pgvector/pgvector:pg16`) only. No Redis, no MinIO. `apps/api` and `apps/web` run locally via Node 20 LTS with `pnpm dev`.
- **Document Storage:** Local filesystem at `.local-storage/documents` (configurable via `DOCUMENT_STORAGE_DIR`). No S3/MinIO object storage.
- **Production / Staging:** Containerized `api` and static `web` bundle behind TLS reverse proxy. No separate worker service in MVP.
- **Observability:** Structured JSON logs (`pino` with correlation/request IDs and mandatory secret redaction), `/health/live` & `/health/ready` endpoints, database-backed `audit_logs` + `document_processing_jobs`.
