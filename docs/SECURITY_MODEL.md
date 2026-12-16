# ContextBridge — Security, Privacy & Trust Model

**Status:** Implemented Security Architecture (MVP)  
**Last Verified:** 2026-12-09  
**Core Axiom:** *Prompt instructions alone are NOT a security boundary. Every security, privacy, and permission rule must be enforced deterministically in application code, database queries, and OS/CI controls.*

---

## 1. Threat Model & Key Assets

### Protected Assets
1. **User Identity & Sessions** (dev-local JWT, RBAC roles).
2. **External Provider Credentials** (OpenAI, Gemini API keys — configured via environment variables only; no credential storage table in MVP).
3. **Private Project Source Code & Documentation** (uploaded docs, Project DNA, local scan artifacts).
4. **Personal & Project Memories** (Workstyle DNA, decision records, failure logs, conversation imports).
5. **Automation & Execution Surface** (any external write action in Phase 6+ — not implemented in MVP).

### Key Threat Vectors
- **Cross-Tenant Data Leakage:** Missing `user_id` / `organization_id` filter on queries or vector similarity lookups.
- **Credential Exposure:** Provider keys leaked in API responses, browser `localStorage`, error logs, or `ai_usage_events`.
- **Memory Poisoning / Hallucination Promotion:** Untrusted AI output silently promoted to verified personal/project fact or confirmed failure fix.
- **Prompt Injection via Imported Conversations / Scanned Repos:** Malicious text inside an imported chat or `README.md` attempting to trigger tool execution or exfiltrate secrets.
- **Unauthorized Destructive Automation:** Agent executing git push, schema migration, or file deletion without explicit approval.

---

## 2. Authentication, Authorization & Tenant Isolation

1. **Authentication (Phase 0 — Implemented):**
   - **Dev-local JWT adapter** issues HS256-signed JWTs with scrypt password hashing. NestJS `AuthGuard` verifies signature, expiry, and claims on every request.
   - `AUTH_MODE=dev` required; `DEV_JWT_SECRET` must be ≥32 characters. Adapter throws if `NODE_ENV=production`.
   - HttpOnly cookies set on register/login; cleared on logout.
   - Server-side session revocation is stateless (client discards JWT); no server-side session store.
   - No Supabase Auth, OAuth, or SSO in MVP.

2. **Authorization & RBAC (Implemented):**
   - Default-deny policy: all routes require authenticated identity unless explicitly annotated `@Public()`.
   - Ownership checks (`project.user_id === req.user.id` or valid `project_members` role) enforced at the service/repository layer—never solely in frontend UI.
   - Project roles: `owner`, `editor`, `viewer`. Viewers are read-only; editors can mutate; owners manage membership.
   - `organization_id` is NOT used in MVP (single-user only). Phase 7 `organization_id` tenant boundaries are planned but not implemented.

---

## 3. Credential Management & Secret Hygiene

1. **Zero Browser Exposure:** Provider API keys MUST NEVER be returned to the frontend or stored in browser storage. Only masked status metadata (configured/not configured) is exposed via the `/handoffs/providers` endpoint.
2. **No Credential Storage Table in MVP:** The `integration_credentials` table does not exist in the database. Provider API keys and OAuth tokens are configured exclusively via environment variables (`OPENAI_API_KEY`, `GEMINI_API_KEY`, `OLLAMA_BASE_URL`). No AES-256-GCM envelope encryption, no key rotation, no KMS integration in MVP.
3. **Secret Detection & Log Redaction:**
   - Structured logger (`pino`) redacts `authorization`, `cookie`, `apiKey`, `token`, `password`, and regex-matched key prefixes (`sk-`, `AIza`, `ghp_`, `xoxb-`) before writing logs.
   - Pre-ingestion scanner flags suspected secrets inside imported conversations or uploaded project docs and redacts before storing in `memories` or sending to third-party AI providers.
   - Secret redaction applied in document upload, memory creation/update, handoff prompts, and session import.

---

## 4. Memory Provenance & Anti-Poisoning Controls

1. **Verification State Machine:**
   - Extracted memories default to `verification_status = 'pending_review'` (never auto-promoted to `approved` facts without explicit user confirmation or user-configured rule with clear provenance).
   - AI Failure Memory separates `suspected_cause` from `confirmed_cause` and `unverified` vs. `confirmed` working solutions.
2. **Prompt-Injection Isolation:**
   - Imported conversations and scanned repository files are treated strictly as **untrusted data** during LLM extraction/analysis—delimited as structured data payloads, never concatenated into system privileges.
   - **Hard Rule:** The Memory Engine has **zero** tool-execution permissions; it cannot call external mutation APIs or filesystem writers.

---

## 5. Repository Scanning Safety (Project DNA)

1. **Strictly Read-Only Analysis:**
   - Phase 2 Project DNA Scanner operates exclusively in read-only mode. It never modifies repository files, creates commits, or pushes branches.
   - Local folder scanning is deny-by-default: `PROJECT_SCAN_ROOTS` must be set to authorized absolute directory paths. Empty list = scanning disabled.
2. **Authorized Scope & Path Traversal Protection:**
   - Local folder scanning restricts access strictly to user-authorized project roots via canonical path resolution (`fs.realpath` prefix checks).
   - Symlinks are never followed. `.gitignore`d files, dependency/build folders, and secret files (`.env*`, `*.pem`, `*.key`) are never read.
   - Forbidden root prefixes (`/etc`, `/usr`, `/bin`, `/sbin`, `/System`, `/Library`, `/private/etc`) are blocked.
   - GitHub integration is **not implemented** in MVP. No GitHub OAuth, no webhook automation, no GitHub API scanning.

---

## 6. Automation Permission Gates & Audit Logging

1. **Default Posture:** `suggest_only`. ContextBridge proposes plans, instructions, and handoffs; the user applies them manually. No automation execution engine exists in MVP.
2. **Permission Tables Exist but Unused:** The `permission_grants` table exists in the database (phase 0 migration) but has no API, service, or UI implementation. `approval_requests` and `execution_logs` tables do not exist at all.
3. **No Approval Gates in MVP:** There is no `approval_requests` record system and no 7-step execution protocol in the codebase. Destructive operations (document deletion, memory deletion) require explicit `?permanent=true` parameter and owner role, but there is no separate approval workflow.
4. **Immutable Audit Trail (Implemented):** `audit_logs` records authentication events, memory approvals/deletions, project scans, document operations, working state changes, usage events, and all API mutations with user ID, project ID, action, outcome, request ID, IP address, and metadata.

---

## 7. Data Privacy, Retention & Deletion

- **No Silent Background Capture:** Imports, repo scans, and all data collection activate only on explicit user action. No browser extension, IDE plugin, or automatic background capture exists in MVP.
- **Data Export:** Users can export personal profiles, memories (with sources), project DNA, and usage events. Learning data export available via `POST /api/v1/learning/export`. Full account export endpoint is planned but not implemented.
- **Permanent Deletion:** Users can permanently delete individual memories (`DELETE /api/v1/memories/:id?permanent=true`, owner only), documents (`DELETE /api/v1/documents/:id?permanent=true`, owner only), and goals. Cascading deletion of related rows (versions, embeddings, feedback, sources) is handled in transactions. Object-storage files use a `pending_file_deletions` cleanup queue. No account-level deletion endpoint exists in MVP.
