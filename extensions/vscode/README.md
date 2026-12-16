# ContextBridge for VS Code / Cursor

Pull ContextBridge context into your editor AI (Copilot Chat, Claude Code, Cursor, Codex — anything you paste into), prepare handoffs, and report working state — without leaving VS Code.

Local-first: talks only to your ContextBridge API (`http://localhost:3001/api/v1` by default). No cloud, no paid services.

## Prerequisites

- ContextBridge API running: `pnpm dev` in the repo root (API :3001, web :5173)
- PostgreSQL + pgvector: `docker compose -f infra/docker-compose.yml up -d`
- A ContextBridge account (register in the web app)

## Install (development)

```bash
cd extensions/vscode
npm install
npm run compile
```
Then press **F5** in VS Code ("Extension Development Host"), or package with `npx @vscode/vsce package` and install the `.vsix`.

## Commands

| Command | What it does |
|---|---|
| `ContextBridge: Sign In` | Email + password → token stored in VS Code SecretStorage |
| `ContextBridge: Sign Out` | Local sign-out (server logout best-effort) |
| `ContextBridge: Select Project` | Pick the ContextBridge project for this workspace |
| `ContextBridge: Generate Context Package` | Builds a scored context package (Personal Intelligence + Project DNA + memories) → opens doc + copies to clipboard |
| `ContextBridge: Generate & Inject Context at Cursor` | Same, inserted into the active editor at the cursor |
| `ContextBridge: Prepare AI Handoff` | Portable handoff package (manual_copy / ollama / openai / gemini) |
| `ContextBridge: Show Project Working State` | Opens the live working-state JSON view |
| `ContextBridge: Report Progress to Working State` | Records a note via idempotent ingest |
| `ContextBridge: Scan Project DNA (Read-Only)` | Scans the open workspace folder (server-side allow-list `PROJECT_SCAN_ROOTS` applies) |
| `ContextBridge: Open ContextBridge Dashboard` | Opens the web app |

Also available from the editor right-click menu, and as a `@contextbridge` chat participant where the VS Code Chat API is available.

## Settings

| Setting | Default |
|---|---|
| `contextbridge.apiUrl` | `http://localhost:3001/api/v1` |
| `contextbridge.webUrl` | `http://localhost:5173` |
| `contextbridge.projectId` | _(pick via Select Project)_ |
| `contextbridge.targetPlatform` | `agents_md` |
| `contextbridge.tokenBudget` | `3000` |
| `contextbridge.autoReportFileChanges` | `false` (opt-in) |

## Privacy

- **Auto file reporting is OFF by default.** When enabled, only relative paths + change types + SHA-256 hashes are sent — never file contents.
- Tokens live in VS Code SecretStorage, never in settings or source files.
- Project DNA scans run server-side and are deny-by-default (`PROJECT_SCAN_ROOTS` must include your folder).

## Troubleshooting

- "Cannot reach ContextBridge API" → start `pnpm dev`; check `contextbridge.apiUrl`.
- "Not signed in" → run `ContextBridge: Sign In`.
- Scan rejected → add your workspace folder to `PROJECT_SCAN_ROOTS` in the repo `.env` (server-side), restart the API.
