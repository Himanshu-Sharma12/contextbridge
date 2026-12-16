# ContextBridge

**Continuous Intelligence Layer for Human-AI Work**  
*Your memory. Your intelligence. Your AI-powered workflow.*

ContextBridge is a local-first developer intelligence workspace that captures your Personal Intelligence, Personal Coding DNA, Project DNA & Repository Intelligence, verified Memories, Document Knowledge, Working State & AI Handoffs, Interactive Project Workflows, and AI Usage & Model Efficiency Analytics—keeping private repository code under your control.

> **Status:** MVP Steps 0–8 implemented and verified. See [docs/IMPLEMENTATION_STATUS.md](./docs/IMPLEMENTATION_STATUS.md) for the complete feature matrix and [docs/DEMO_GUIDE.md](./docs/DEMO_GUIDE.md) for the repeatable demo walkthrough.

---

## Architecture & Monorepo Structure

```text
contextbridge/
├── apps/
│   ├── api/                 # NestJS modular REST API (/api/v1), Drizzle ORM, PostgreSQL + pgvector
│   ├── web/                 # React 18, Vite, TypeScript, Tailwind CSS, TanStack Query, React Flow
│   └── mcp-server/          # Stdio MCP server exposing 18 tools to AI coding assistants
├── packages/
│   └── shared-types/        # Shared Zod validation schemas and TypeScript DTO contracts
├── docs/                    # Architecture, database, API, security, status, and demo docs
├── infra/                   # Docker Compose for PostgreSQL 16 + pgvector
└── scripts/                 # Node version guard, dev runner, and isolated demo seeder
```

### Technology Stack
- **Backend:** NestJS, TypeScript (strict), Drizzle ORM, PostgreSQL 16 + `pgvector`, Zod, Pino structured logging, Helmet, CSRF + HttpOnly cookie auth (`AUTH_MODE=dev` local adapter).
- **Frontend:** React 18, Vite, Tailwind CSS, React Router v6, TanStack Query, React Flow (`@xyflow/react`), hand-built accessible SVG charts.
- **MCP Integration:** Custom stdio JSON-RPC MCP server (`apps/mcp-server`) with 18 tools.
- **Local AI (Optional):** Ollama (`OLLAMA_BASE_URL`, e.g. `nomic-embed-text` for embeddings and `qwen2.5-coder:7b` for local chat/handoff).
- **Tooling:** Node `20.19.5`, `pnpm@9.15.4`, Vitest, Testing Library, ESLint, TypeScript.

---

## Features Currently Implemented

1. **Authentication, Preferences & Security:** Local dev auth with HttpOnly cookies, CSRF protection, per-user isolation, RBAC (`owner`, `editor`, `viewer`), and rate limiting.
2. **Personal Intelligence & Personal Coding DNA:** Developer identity, confirmed instructions, workstyle observations, goals, and evidence-backed Coding DNA extraction across 9 categories with authorship distinction (`user_authored` vs `ai_generated`), contradiction detection, provenance history, and explicit approval before entering context.
3. **Projects & Project DNA / Repository Intelligence:** Read-only local repository scanning (respecting `.gitignore`, symlinks, `PROJECT_SCAN_ROOTS`, and secret exclusions), stack/architecture extraction, decisions, and cross-project patterns.
4. **Memory Center & Sandbox:** Scoped (`global` / `project`) memories with evidence, versioning, lifecycle decay, keyword + optional vector retrieval, and pending-review sandboxing.
5. **Document Import & Retrieval:** JSON text/base64 import, secret scanning/redaction, chunking, and background processing jobs.
6. **Context Studio:** Assembles budgeted, deduplicated, quality-scored context packages combining Personal Intelligence, approved Coding DNA, Project DNA, and verified memories.
7. **Working State & AI Handoff:** Live task/subtask/blocker/test-run tracking, conflict detection, versioned handoff packages, and dispatch to Ollama, OpenAI, Gemini, or manual copy.
8. **Interactive Project Workflow:** Deterministic dependency-layered workflow graph with honest verification states (`independently_verified`, `tests_passing`, `manually_marked`, `needs_verification`), version diffs, and downloadable/optional-write reports.
9. **AI Usage & Model Efficiency Analytics:** Strict separation of exact, estimated, and unavailable tokens; append-only historical pricing; UTC daily/monthly budgets with 50/75/90/100% alerts; and category-scoped, evidence-based model comparisons (`suggestion_only`).

---

## Local Installation & Setup

### Prerequisites
- **Node.js:** `20.x >= 20.19.5` (enforced by `.nvmrc`, `.npmrc` `engine-strict=true`, and `scripts/assert-node-version.mjs`).
- **Package Manager:** `pnpm@9.15.4` (enable via `corepack enable`).
- **Docker:** Docker Desktop or Docker Engine with Compose for PostgreSQL 16 + `pgvector`.

### 1. Install Dependencies
```bash
nvm use
corepack enable
pnpm install --frozen-lockfile
```

### 2. Configure Environment
```bash
cp .env.example .env
```
Set `DEV_JWT_SECRET` in `.env` to a string of at least 32 characters. Never commit `.env`.

**Precedence (highest to lowest):**
1. Process / shell environment variables
2. `apps/api/.env`
3. `<repo root>/.env`

> **Security note:** `AUTH_MODE=dev` is strictly for local development/testing. The API refuses to start if `AUTH_MODE=dev` is combined with `NODE_ENV=production`.

### 3. Start PostgreSQL 16 + pgvector & Run Migrations
```bash
docker compose -f infra/docker-compose.yml up -d
pnpm db:migrate
```
For running tests safely, create an isolated `contextbridge_test` database and point `TEST_DATABASE_URL` to it:
```bash
export TEST_DATABASE_URL="postgresql://contextbridge:contextbridge_dev_password@localhost:5432/contextbridge_test"
```

### 4. Start Development Servers
```bash
pnpm dev
```
- **Web App:** `http://localhost:5173` (proxies `/api` to `http://127.0.0.1:3001`)
- **API Base:** `http://127.0.0.1:3001/api/v1`
- **Health:** `GET /api/v1/health/live` and `GET /api/v1/health/ready`
- **Swagger (`NODE_ENV=development` only):** `http://127.0.0.1:3001/api/docs`

---

## Ollama Local AI Integration

ContextBridge works without any cloud AI keys. To enable local embeddings or local handoff dispatch via Ollama:
1. Install and start Ollama locally (`http://127.0.0.1:11434`).
2. Pull a local chat and/or embedding model:
   ```bash
   ollama pull qwen2.5-coder:7b
   ollama pull nomic-embed-text
   ```
3. Configure `.env`:
   ```env
   OLLAMA_BASE_URL=http://127.0.0.1:11434
   OLLAMA_CHAT_MODEL=qwen2.5-coder:7b
   EMBEDDING_PROVIDER=ollama
   EMBEDDING_MODEL=nomic-embed-text
   EMBEDDING_DIMENSIONS=768
   ```

---

## MCP Server Setup (`apps/mcp-server`)

Build the MCP server and configure your MCP client to run it over stdio:
```bash
pnpm --filter @contextbridge/mcp-server build
```
Command: `node apps/mcp-server/dist/index.js` with `CONTEXTBRIDGE_API_URL=http://127.0.0.1:3001/api/v1` and `CONTEXTBRIDGE_API_TOKEN=<bearer-token>`.

Exposed tools (18): `get_personal_workstyle`, `get_relevant_project_history`, `get_previous_similar_tasks`, `get_user_coding_preferences`, `get_recommended_instructions`, `prepare_new_session_context`, `get_model_recommendation`, `get_context_budget`, `record_task_outcome`, `suggest_personal_profile_update`, `get_project_working_state`, `get_latest_handoff`, `prepare_handoff`, `report_working_state_update`, `report_ai_usage`, `list_skills`, `get_skill`, `run_skill_check`.

---

## Testing, Linting & Build Commands

| Command | Purpose |
|---|---|
| `pnpm typecheck` | Build `shared-types` and typecheck all packages |
| `pnpm lint` | Run ESLint across all workspace packages |
| `pnpm build` | Production build for `shared-types`, `api`, `mcp-server`, and `web` |
| `pnpm test` | Run Vitest suites across `api` (requires `TEST_DATABASE_URL`), `web`, and `mcp-server` |

---

## Security & Privacy Model

- **Local-First & Private:** Repository code and conversations are never sent to external analytics or third-party AI services unless you explicitly authorize a hosted handoff provider.
- **Repository Scanning Guardrails:** `PROJECT_SCAN_ROOTS` is deny-by-default (empty). Symlink escapes, `.gitignore`d files, dependency folders, and secret files (`.env`, private keys, credentials) are blocked.
- **Secret Redaction:** `SecretScannerService` scans imported documents, sessions, handoffs, and error logs to redact API keys and tokens.
- **Auth, CSRF & Rate Limiting:** Helmet headers, strict CORS, HttpOnly cookies, `x-csrf-token` validation, and per-user/IP rate limits are enabled by default.

---

## Current Limitations & Unsupported Integrations

- **Auth Adapter:** Only `AUTH_MODE=dev` (local JWT/cookie) is implemented; production OAuth/Supabase SSO is post-MVP.
- **Automatic Usage Reporting:** Only Ollama, OpenAI, and Gemini handoff dispatches report usage automatically. Anthropic, Claude Code, Codex, and Antigravity require MCP (`report_ai_usage`) or manual entry/JSON import.
- **Built-in Pricing:** ContextBridge ships no built-in model prices; users enter pricing snapshots to calculate historical costs.
- **Analytics Scope:** Usage & efficiency analytics are personal to each user; "completion time" reflects total request time rather than wall-clock coding time.
- **Workflow Export:** Writing workflow reports into a repository requires `PROJECT_EXPORT_WRITE_ENABLED=true` and explicit per-file confirmation; otherwise reports are download-only.
