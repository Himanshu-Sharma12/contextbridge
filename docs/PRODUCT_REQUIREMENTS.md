# ContextBridge — Product Requirements Document (PRD)

**Status:** MVP Implemented (Steps 0–8 complete)  
**Last Verified:** 2026-12-09  
**Product Category:** Continuous Intelligence Layer for Human-AI Work  
**Tagline:** *Your memory. Your intelligence. Your AI-powered workflow.*  
**Source Specifications:**
- `ContextBridge — Master Product Blueprint` (v1.0)
- `ContextBridge — Master AI Development Prompt`

---

## 1. Executive Summary & Product Vision

ContextBridge is a cross-platform AI intelligence and workflow platform that establishes continuity between:
- **People** (preferences, workstyle, coding habits, goals, problem-solving patterns),
- **Projects** (architecture, codebase, technology stack, decisions, technical debt, conventions),
- **AI Assistants & Workflows** (handoffs, compiled instructions, verified outcomes, failures), and
- **AI Usage & Expenditure** (provider-reported vs. estimated tokens, versioned pricing, budgets).

Instead of acting as a generic chatbot, note-taking app, or thin AI API wrapper, ContextBridge builds and combines two interconnected intelligence profiles:
1. **Personal Intelligence Twin** — understands *how* the user works across projects.
2. **Project Intelligence Twin** — understands *what* a project is, how it is structured, and what decisions govern it.

**The Defining Product Loop:**
> Understand the person → Understand the project → Prepare the right context → Connect the right AI → Support the work → Verify the outcome → Learn from the result.

---

## 2. Target Audience & Core Problems Solved

### 2.1 Primary Launch Audience (MVP)
- Individual software developers and AI power users working across multiple AI tools and repositories.

### 2.2 Future Expansion Audiences (Post-MVP)
- Technical teams and organizations (with tenant isolation).
- Product managers, designers, researchers, students, freelancers, and consultants.

### 2.3 Core User Problems Addressed
1. AI assistants lose context across sessions and platforms.
2. Users repeatedly re-explain their project architecture, rules, and conventions.
3. Active tasks cannot be transferred cleanly across AI tools (e.g., ChatGPT ↔ Claude ↔ Gemini ↔ IDE).
4. AI-generated project rules (`CLAUDE.md`, `AGENTS.md`, Cursor rules) are generic rather than codebase-grounded.
5. Project knowledge, decisions, and debugging lessons are fragmented across chats, docs, and repos.
6. Users repeat failed debugging paths because failed attempts are not preserved separately from confirmed solutions.
7. Complex execution flows (auth, API-to-DB requests, agent workflows) are opaque without visual grounding.
8. AI automation risks unintended or destructive mutations without explicit permission boundaries.
9. Token consumption and API spend are hard to track accurately across multiple providers.
10. Successful workflows are not systematically captured as reusable skills.

---

## 3. Nine Modular Intelligence Engines

| # | Engine | Core Responsibility | Key Non-Negotiable Constraints |
|---|---|---|---|
| 1 | **Personal Intelligence** | Workstyle DNA, Personal AI Identity, coding style, tool/learning preferences, goals, behavior evolution | Never treat a single temporary instruction as a permanent preference; distinguish observed patterns from user-confirmed preferences. |
| 2 | **Unified Memory** | Episodic, semantic, procedural, project, temporal, decision, and AI failure memories; semantic retrieval; duplicate/contradiction detection; lifecycle & review | Retain source, scope, confidence, timestamp, and verification status. Never silently promote AI assumptions into verified facts. Never execute external actions directly. |
| 3 | **Project Intelligence** | Read-only Project DNA Scanner (repos, docs, manifests, routes, migrations, tests, git history), tech profile, architecture, decisions, debt | Ground all findings in verified repository evidence with file/line references. Never invent dependencies or modify repositories during analysis. |
| 4 | **Context & Instruction** | Retrieval, compression, quality scoring, platform-specific instruction compilation (`CLAUDE.md`, `AGENTS.md`, `.github/copilot-instructions.md`, Cursor rules, skills), AI Handoff Protocol | Follow each target platform's actual format and capabilities; never generate identical generic boilerplate for all platforms. |
| 5 | **Visual & Learning** | Interactive React Flow / Mermaid diagrams (architecture, request flow, auth, DB, debugging), beginner/advanced explanations, voice input/narration, SVG/PNG/Mermaid export | Ground diagrams in verified project data; explicitly distinguish verified execution paths from inferred/illustrative flows. |
| 6 | **Agent & Automation** | Orchestration, specialized agents (Architect, Developer, Security, Testing, Documentation, Code Reviewer), approval-based workflows | Default permission is **Suggest only**. Require explicit approval for destructive/high-impact actions. Verify outcomes before claiming success. |
| 7 | **Trust & Safety** | Permissions, approvals, provenance, confidence, audit logs, policy enforcement, secret detection, rollback support, integration health | Prompt instructions alone are **not** a security boundary; enforce deterministically via backend checks, OS/CI controls, and permission gates. |
| 8 | **Integrations & Ecosystem** | OpenAI/Anthropic/Gemini APIs, GitHub, manual conversation imports/exports; later Chrome MV3, VS Code extension, MCP server, Developer API | Use official APIs and user-authorized integrations only; never assume access to private platform data not exposed by the integration. |
| 9 | **AI Usage & Token Intelligence** | Provider-independent usage events (input, output, cached, reasoning tokens), cost tracking, versioned pricing snapshots, budgets, forecasts, optimization | Strictly separate exact provider-reported usage, tokenizer estimates, estimated costs, and subscription usage. Never mix them into one misleading total. |

---

## 4. Scope Breakdown: MVP (Version 1) vs. Deferred (Post-MVP)

### 4.1 MVP Scope (Phases 0–5 Core) — Implemented

| Area | Status | Details |
|---|---|---|
| **Foundation & Auth** | ✅ Implemented & verified | User registration, login, logout, `/auth/me`, dev-local JWT (HS256 + scrypt), HttpOnly cookies, CSRF, rate limiting, RBAC foundation (`owner`/`editor`/`viewer`), audit logging. `AUTH_MODE=dev` only; `DEV_JWT_SECRET` ≥32 chars required. |
| **User Dashboard** | ✅ Implemented | Overview page with profile config status, project count, memory counts (total + pending review), handoff count, outcome count, recent audit activity. |
| **Projects & Project DNA (Read-Only)** | ✅ Implemented & verified | Project CRUD, member management (add/update/remove/transfer ownership), read-only local directory scanning with `.gitignore`/symlink/secret guards, path traversal protection, manifest-based tech detection, architecture summary, conventions, decisions timeline. GitHub scanning not implemented. |
| **Unified Structured Memory** | ✅ Implemented & verified | Memory CRUD with source provenance, evidence, versioning (`memory_versions`), lifecycle state machine (active/archived/superseded/rejected), feedback (approve/reject/confirm/flag_stale/edit), hybrid keyword + pgvector semantic search, soft + permanent delete. Document import with secret scanning/redaction, chunking, candidate extraction, processing jobs. |
| **Personal Intelligence** | ✅ Implemented & verified | Personal identity profile, workstyle profile, observation extraction (keyword-based), observation review (approve/reject/edit), goals, confirmed instructions, Coding DNA (9 categories with authorship detection, contradiction detection, context selection). |
| **AI Failure Memory** | ✅ Implemented & verified | Failure records with failed approach, error message, environment, suspected/confirmed cause, working solution, solution status (`unverified`/`confirmed`). Task outcomes with suggested pending-review memory generation. Failed attempts never auto-confirmed. |
| **Context & Instruction Studio** | ✅ Implemented & verified | Context package generation combining Personal Intelligence + Project DNA + memories, deduplication, token budget enforcement, Context Quality Score (completeness, relevance, freshness, deduplication, constraints coverage), platform-specific instruction rendering (`claude_md`, `agents_md`, `cursor_rules`, `copilot_instructions`, `generic_prompt`), package review/edit. |
| **Visual & Workflow Intelligence** | ✅ Implemented (visual) | Interactive workflow canvas (React Flow), dependency-layered graph from Project DNA + working state, verification states (`independently_verified`, `tests_passing`, `manually_marked`, `needs_verification`, `failed`), version diffs, export preview/write. **Voice Assistant not implemented** — no speech input/TTS code exists. |
| **Usage & Cost Intelligence** | ✅ Implemented & verified | Usage events with `measurementSource` attribution (`provider_reported`, `tokenizer_estimate`, `subscription_unmetered`, `imported_metadata`), user-entered pricing snapshots, cost calculation from recorded tokens × price snapshot, budgets with 50/75/90/100% alerts, forecasts, trend analysis, model efficiency rankings (`suggestion_only`), repeated-context and high-usage task detection. |
| **Trust & Permissions Foundation** | ✅ Implemented (partial) | Secret redaction in documents/memories/handoffs/sessions, audit logging on all mutations, suggest-only default automation posture, `permission_grants`/`approval_requests`/`execution_logs` tables exist but **no execution engine or approval UI** (Phase 6). |

### 4.2 Deferred Until Post-MVP (Phases 6–7)

- Chrome Manifest V3 extension & broad automatic web-chat capture — **not implemented**
- VS Code extension — **not implemented**
- MCP server — **implemented** (18 stdio tools, requires manual client configuration)
- Full multi-agent autonomous coding — **not implemented**
- Advanced realtime duplex voice streaming — **not implemented**
- Desktop and mobile native applications — **not implemented**
- What-if Simulator with isolated prototype sandboxes — **not implemented**
- Team/Organization multi-user intelligence — **not implemented** (`organization_id` columns exist but unused)
- Skills Marketplace — **not implemented**
- Public Developer API — **not implemented**
- Supabase Auth / OAuth / SSO — **not implemented** (dev-local JWT only)
- Redis / BullMQ background jobs — **not implemented** (synchronous processing only)
- Object storage (S3/MinIO) — **not implemented** (local filesystem only)
- WebSocket real-time updates — **not implemented** (REST only)
- Workflow execution engine / approval-based automation — **not implemented** (tables exist, no engine)
- Associative memory (`memory_relationships`) — **not implemented** (table exists, no API)
- Memory conflict resolution UI — **not implemented** (table exists, no API)
- Frontend Design DNA — **not implemented** (no frontend design category in Coding DNA)
- Proactive Intelligence — **not implemented** (all features user-initiated)
- Automatic cross-AI capture (browser/IDE extensions) — **not implemented** (manual session import only)

*Architectural Requirement:* All MVP data models and service boundaries support Phase 6–7 extensions (e.g., `organization_id` readiness, adapter interfaces, versioned APIs) without rewriting core engines.

---

## 5. UI/UX & Information Architecture Requirements

**Design Tone:** Calm, intelligent, modern, trustworthy, technically crisp without cluttered dashboards or gratuitous animations. Every view must support loading, empty, error, and provenance-inspection states.

**Navigation Modules (implemented vs. planned):**

| Module | Status | Description |
|---|---|---|
| Overview Dashboard | ✅ Implemented | `apps/web/src/features/dashboard/OverviewPage.tsx` — profile status, project/memory/handoff/outcome counts, recent activity |
| Preferences | ✅ Implemented | `apps/web/src/features/dashboard/PreferencesPage.tsx` — theme, explanation depth, privacy settings |
| Personal Intelligence | ✅ Implemented | `apps/web/src/features/personal/PersonalIntelligencePage.tsx` — identity profile, workstyle, observations |
| Coding DNA Panel | ✅ Implemented | `apps/web/src/features/personal/CodingDnaPanel.tsx` — pattern review, confirmation, scope toggle |
| Memory Center | ✅ Implemented | `apps/web/src/features/memories/MemoryCenterPage.tsx` — list, filter, approve/reject/edit |
| Projects & Project DNA | ✅ Implemented | `apps/web/src/features/projects/ProjectsDnaPage.tsx` — project list, DNA snapshot |
| Context Studio | ✅ Implemented | `apps/web/src/features/context-studio/ContextStudioPage.tsx` — package generation, quality score |
| Working State | ✅ Implemented | `apps/web/src/features/working-state/WorkingStatePage.tsx` — tasks, items, tests, file changes, timeline |
| Handoff Panel | ✅ Implemented | `apps/web/src/features/working-state/HandoffPanel.tsx` — AI handoff creation |
| AI Handoff Page | ✅ Implemented | `apps/web/src/features/handoff/AiHandoffPage.tsx` — handoff providers, outcomes |
| AI Usage & Costs | ✅ Implemented | `apps/web/src/features/usage/AiUsagePage.tsx` — analytics, budgets, pricing, efficiency |
| Workflow Studio | ✅ Implemented | `apps/web/src/features/workflow/WorkflowPage.tsx` — canvas, diff, versions, export |
| Documents | ✅ Implemented | `apps/web/src/features/documents/DocumentsPage.tsx` — upload, list, versions, download |
| Outcomes | ✅ Implemented | `apps/web/src/features/outcomes/OutcomesPage.tsx` — task outcomes, failure memory |
| Voice Assistant | ❌ Not implemented | No speech input/TTS code exists; listed as planned Phase 4 |
| Instruction Studio | ⚠️ Part of Context Studio | Platform instruction rendering is within Context Studio, not a separate view |
| Integrations | ❌ Not implemented | No integration management UI (tables exist but unused) |
| Trust & Permissions | ⚠️ Tables only | `permission_grants`/`approval_requests`/`execution_logs` exist but no UI or execution engine |
| Automation Center | ❌ Not implemented | Phase 6 |
| AI Skills Library | ❌ Not implemented | Phase 7 |
| Model Performance Benchmarks | ❌ Not implemented | Phase 7 |
| What-if Simulator | ❌ Not implemented | Phase 7 |
| Goals & Progress (advanced) | ⚠️ Basic only | Goal CRUD exists; advanced tracking is Phase 7 |

No non-functional placeholder buttons or fake metrics are permitted in any shipped milestone.

---

## 6. MVP Central Acceptance Test (End-to-End Scenario)

Version 1 is accepted **only** when the complete closed loop executes end-to-end with real persistence, tests, and provenance. This scenario is verified by `apps/api/test/mvp-end-to-end.test.ts` (340 lines) which executes all 16 steps against real PostgreSQL + pgvector:

1. User registers and logs in — ✅ Verified by test
2. User creates a project — ✅ Verified by test
3. User imports an AI conversation — ✅ Verified via document upload + memory extraction (`/documents`, `/documents/:id/extract`)
4. ContextBridge extracts candidate structured memories with source, scope, and confidence — ✅ Verified by test
5. User reviews, optionally edits, and approves/rejects memories in Memory Center — ✅ Verified by test (`/memories/:id/feedback`)
6. User connects an authorized repository or uploads project documentation — ✅ Verified via document upload and local directory scan (`/projects/:id/dna/analyze` with `local_readonly` mode)
7. ContextBridge executes a read-only Project DNA scan and builds a source-linked Project DNA profile — ✅ Verified by test (tech detection, conventions, evidence refs)
8. User requests help implementing a feature — ✅ Verified via context package generation
9. ContextBridge combines Personal Intelligence + Project DNA + Memory into a scored, compressed context package — ✅ Verified by test (`/context-studio/generate`)
10. System generates a grounded implementation plan — ✅ Verified via compiled context + instructions
11. System compiles platform-specific instructions (e.g., `CLAUDE.md`, `AGENTS.md`, Cursor rules) — ✅ Verified (5 target platforms supported)
12. System produces an interactive visual workflow explanation (distinguishing verified vs. inferred paths) — ✅ Verified (`/workflow` live graph, version diffs)
13. System exports a portable AI Handoff package so another AI assistant can resume from exact state — ✅ Verified (`/handoffs` with `manual_copy` provider; external providers return honest `dispatch_failed` when unconfigured)
14. System records available token usage from the executed AI provider call(s) — ✅ Verified (`/usage/events`, usage analytics)
15. Usage & Cost Dashboard displays token counts and costs using versioned pricing, clearly labeled as provider-reported vs. estimated — ✅ Verified (measurement source attribution, user-entered pricing)
16. User inspects the exact context items, sources, evidence, and decisions that informed the plan — ✅ Verified (context package item provenance, memory sources/evidence/versions)

Cross-user isolation is also verified: an outsider token cannot access another user's project DNA (403).

---

## 7. Key Product Success Metrics

| Category | Metrics |
|---|---|
| **Memory Quality** | Retrieval relevance, user correction rate, duplicate rate, stale memory rate, user-confirmed accuracy |
| **Project Understanding** | Architecture description accuracy (grounded in files), convention detection accuracy, onboarding time |
| **Cross-AI Continuity** | Handoff completion rate, task resumption time, reduction in repeated explanations |
| **Workflow Intelligence** | Source-grounded diagram percentage, explanation accuracy, workflow reuse rate |
| **AI Efficiency** | Tokens per completed task, cost per completed task, context compression ratio |
| **Trust & Safety** | Zero unauthorized executions, 100% approval compliance on high-impact ops, 100% provenance coverage |
