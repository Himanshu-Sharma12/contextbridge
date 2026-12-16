# ContextBridge — Project Guide

ContextBridge is a **local-first developer intelligence workspace** designed to keep your personal coding preferences, project architecture, verified memories, task working state, workflows, and AI usage analytics in one place—without sending private repository code to external analytics.

---

## 1. Monorepo Structure

```text
contextbridge/
├── apps/
│   ├── api/                 # NestJS REST API (/api/v1), Drizzle ORM, PostgreSQL 16 + pgvector
│   ├── web/                 # React 18 + Vite + Tailwind CSS + TanStack Query + React Flow UI
│   └── mcp-server/          # Stdio JSON-RPC MCP server (14 tools for AI coding assistants)
├── packages/
│   └── shared-types/        # Shared Zod schemas and TypeScript DTO contracts
├── docs/                    # Architecture, database, API, security, status, and demo docs
├── infra/                   # Docker Compose for PostgreSQL 16 + pgvector
└── scripts/                 # Node version guard, dev runner, and isolated demo seeder
```

---

## 2. What Each Module Does

### Authentication, Preferences & Security
- **Backend:** `apps/api/src/modules/auth/`, `apps/api/src/modules/users/`, `apps/api/src/common/`
- **What it does:** Local dev authentication (`AUTH_MODE=dev`) using HttpOnly cookies + CSRF (`x-csrf-token`), global `AuthGuard` and `RateLimitGuard`, Helmet security headers, and user preferences (theme, explanation depth, privacy settings).

### Personal Intelligence & Personal Coding DNA
- **Backend:** `apps/api/src/modules/personal-intelligence/` (`personal-intelligence.service.ts`, `coding-dna.service.ts`, `coding-dna-extractor.ts`)
- **Frontend:** `apps/web/src/features/personal/` (`PersonalIntelligencePage.tsx`, `CodingDnaPanel.tsx`)
- **What it does:**
  - Stores your developer profile, primary languages, preferred stack, tools, and **Confirmed AI Instructions**.
  - Extracts **Personal Coding DNA** patterns across 9 categories (`language_framework`, `naming_formatting`, `project_structure`, `code_organization`, `api_database`, `error_handling_logging`, `testing_debugging`, `architecture_design`, `refactoring_workflow`).
  - Tracks file-level evidence, authorship (`user_authored` vs `ai_generated`), confidence, observation counts (deduplicated), and cross-project contradictions.
  - Inferred patterns stay unconfirmed until you explicitly **Approve**, **Reject**, **Edit**, **Make Global / Project-specific**, or **Disable in context**.

### Projects, Project DNA & Repository Intelligence
- **Backend:** `apps/api/src/modules/projects/`, `apps/api/src/modules/project-dna/`
- **Frontend:** `apps/web/src/features/projects/ProjectsDnaPage.tsx`
- **What it does:** Manages projects with role-based access (`owner`, `editor`, `viewer`). Scans authorized local directories (read-only, respecting `PROJECT_SCAN_ROOTS`, `.gitignore`, symlink boundaries, and secret exclusions) or inline/uploaded files to extract stack, architecture layers, API routes, database info, and project decisions.

### Memory Center & Documents
- **Backend:** `apps/api/src/modules/memories/`, `apps/api/src/modules/documents/`, `apps/api/src/modules/embeddings/`
- **Frontend:** `apps/web/src/features/memories/MemoryCenterPage.tsx`, `apps/web/src/features/documents/DocumentsPage.tsx`
- **What it does:**
  - **Memory Sandbox:** Stores `global` and `project` memories with source provenance, evidence, version history (`memory_versions`), and `pending_review` sandboxing.
  - **Documents:** Imports text/Markdown/base64 documents, scans and redacts secrets (`SecretScannerService`), chunks content, and runs background processing jobs.

### Context Studio
- **Backend:** `apps/api/src/modules/context-studio/`
- **Frontend:** `apps/web/src/features/context-studio/ContextStudioPage.tsx`
- **What it does:** Assembles a token-budgeted, deduplicated, quality-scored context package combining your Personal Intelligence, approved Coding DNA, Project DNA, and verified memories for target formats (`claude_md`, `agents_md`, `cursor_rules`, `copilot_instructions`, `generic_prompt`).

### Working State, AI Handoff & Outcomes
- **Backend:** `apps/api/src/modules/working-state/`, `apps/api/src/modules/handoffs/`
- **Frontend:** `apps/web/src/features/working-state/`, `apps/web/src/features/handoff/AiHandoffPage.tsx`, `apps/web/src/features/outcomes/OutcomesPage.tsx`
- **What it does:** Tracks live tasks, subtasks, blockers, decisions, file changes, conflicts, and test runs; generates versioned handoff packages; supports manual copy or dispatch to Ollama, OpenAI, or Gemini; and records task outcomes and failure memory.

### Interactive Project Workflow
- **Backend:** `apps/api/src/modules/workflow/`
- **Frontend:** `apps/web/src/features/workflow/`
- **What it does:** Generates a deterministic, dependency-layered workflow graph with honest verification states (`independently_verified`, `tests_passing`, `manually_marked`, `needs_verification`), version diffs, and downloadable/optional-write reports.

### AI Usage & Model Efficiency Analytics
- **Backend:** `apps/api/src/modules/usage-analytics/` (`usage-core.ts`, `usage-aggregate.ts`, `usage-budget.ts`, `usage-efficiency.ts`)
- **Frontend:** `apps/web/src/features/usage/` (`AiUsagePage.tsx`, `charts.tsx`, `BudgetsPanel.tsx`, `PricingPanel.tsx`, `EfficiencyPanel.tsx`, `RecordUsagePanel.tsx`)
- **What it does:**
  - Keeps **exact**, **estimated**, and **unavailable** token counts strictly separate.
  - Supports append-only historical model pricing (`ai_model_pricing`), UTC daily/monthly budgets with 50/75/90/100% alerts, and category-scoped, evidence-based model efficiency rankings (`suggestion_only`).

### MCP Server (`apps/mcp-server`) & Local AI (`apps/api/src/modules/local-ai`)
- **MCP Server:** Exposes 14 stdio JSON-RPC tools (`get_personal_workstyle`, `get_relevant_project_history`, `get_previous_similar_tasks`, `get_user_coding_preferences`, `get_recommended_instructions`, `prepare_new_session_context`, `get_model_recommendation`, `get_context_budget`, `record_task_outcome`, `suggest_personal_profile_update`, `get_project_working_state`, `get_latest_handoff`, `report_working_state_update`, `report_ai_usage`).
- **Local AI:** Integrates with local Ollama (`OLLAMA_BASE_URL`) for embeddings and local chat/handoff without cloud API keys.

---

## 3. Database & Migrations

- **Engine:** PostgreSQL 16 + `pgvector` (via `infra/docker-compose.yml`).
- **Schema:** `apps/api/src/database/schema/` (`phase0` through `phase8-coding-dna.schema.ts`).
- **Migrations:** `apps/api/src/database/migrations/` (`0000_phase0_foundation.sql` through `0011_personal_coding_dna.sql`, 54 `public` tables total).
- **Databases:**
  - `contextbridge` — Development database.
  - `contextbridge_test` — Isolated test/demo database used by Vitest and `scripts/demo-seed.mjs`.

---

## 4. Common Commands

```bash
# Use Node 20.19.5
export PATH="$HOME/.nvm/versions/node/v20.19.5/bin:$PATH"

pnpm dev          # Start API (3001) + Web (5173)
pnpm typecheck    # Build shared-types and typecheck all packages
pnpm lint         # Run ESLint across all packages
pnpm build        # Production build for all packages
pnpm test         # Run Vitest suites (requires TEST_DATABASE_URL -> contextbridge_test)
pnpm db:migrate   # Apply pending Drizzle migrations to DATABASE_URL
```

---

## 5. Further Reading
- [README.md](../README.md) — Setup, environment variables, Ollama, MCP, and security model.
- [IMPLEMENTATION_STATUS.md](./IMPLEMENTATION_STATUS.md) — Complete MVP feature matrix and known limitations.
- [DEMO_GUIDE.md](./DEMO_GUIDE.md) — Repeatable isolated demo setup and reset instructions.
