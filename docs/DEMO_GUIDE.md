# ContextBridge — Repeatable Demo Guide

This guide explains how to seed and reset a complete, isolated MVP demonstration environment **without touching your `contextbridge` development database**.

---

## Prerequisites

1. PostgreSQL 16 + `pgvector` running (`docker compose -f infra/docker-compose.yml up -d`).
2. An isolated test/demo database (`contextbridge_test`) with migrations applied.
3. Node.js `20.19.5` and `pnpm@9.15.4`.

---

## 1. Seed the Isolated Demo Environment

Set `TEST_DATABASE_URL` to your `contextbridge_test` database (the script **refuses** to run against the `contextbridge` development database):

```bash
export PATH="$HOME/.nvm/versions/node/20.19.5/bin:$PATH"
export TEST_DATABASE_URL="postgresql://contextbridge:contextbridge_dev_password@localhost:5432/contextbridge_test"
node scripts/demo-seed.mjs
```

This creates a single isolated demo account (`demo@contextbridge.local` / `DemoPass123!`) with:
- **Sample Project:** `Demo Commerce API`
- **Project DNA & Repository Intelligence:** TypeScript, NestJS, PostgreSQL, Drizzle ORM, Vitest
- **Personal Coding DNA:** Confirmed and inferred patterns with file-level evidence
- **Memories:** Approved project & global memories
- **Working State:** Active task and sample subtask. Test evidence is intentionally absent until you record real results.
- **AI Handoff & Workflow:** Prepare a handoff and generate a workflow through the UI during the demonstration.
- **AI Usage & Efficiency Analytics:** Exact, estimated, and unmetered usage events across 3 days, a pricing snapshot, and a monthly budget with alerts

---

## 2. Run the Demo Servers

In two terminals (using isolated demo/test ports if your dev server is already on `3001`):

```bash
# Terminal 1 — API on 3101 against contextbridge_test
export DATABASE_URL="$TEST_DATABASE_URL"
export PORT=3101
export AUTH_MODE=dev
export DEV_JWT_SECRET="demo-secret-at-least-32-characters-long"
export CORS_ORIGIN="http://localhost:5199"
node apps/api/dist/main.js

# Terminal 2 — Web UI on 5199
export VITE_API_URL="http://localhost:3101/api/v1"
pnpm --filter @contextbridge/web exec vite --port 5199 --strictPort
```

Open `http://localhost:5199` and sign in with `demo@contextbridge.local` / `DemoPass123!`.

---

## 3. Reset Only the Demo Data Safely

To remove **only** the `demo@contextbridge.local` user and its cascaded project/demo records without affecting any other users or projects:

```bash
node scripts/demo-seed.mjs --reset
```
