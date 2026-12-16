# ContextBridge Chrome Extension

Automatic cross-AI context continuity for ContextBridge. Captures context from AI chat platforms (ChatGPT, Claude, Gemini, Cursor) and injects ContextBridge context packages back into your AI conversations.

## Installation

1. Open Chrome and go to `chrome://extensions/`
2. Enable **Developer mode** (toggle in top-right)
3. Click **Load unpacked** and select this folder: `extensions/chrome/`
4. The ContextBridge icon appears in your toolbar

## Prerequisites

- ContextBridge API running on `http://localhost:3001` (`pnpm dev` in the repo root)
- PostgreSQL 16 + pgvector running (`docker compose -f infra/docker-compose.yml up -d`)
- A registered ContextBridge account

## Usage

### 1. Sign In
Click the ContextBridge extension icon, enter your ContextBridge credentials, and sign in.

### 2. Generate Context
On any AI chat page (ChatGPT, Claude, Gemini, Cursor):
- Select a ContextBridge project in the extension popup
- Fill in Task Title and Objective in the extension popup
- Click **Generate Context Package**
- ContextBridge combines your Personal Intelligence, Project DNA, and verified memories into a scored context package
- Click **Prepare to Insert on Current Tab**, then click **🌉 ContextBridge** on the chat page to insert the instructions into the composer

### 3. Create Handoff
Prepare a portable AI Handoff package to transfer work between AI assistants:
- Choose provider: `manual_copy` (default), `openai`, `gemini`, or `ollama`
- Click **Create Handoff**
- The handoff package contains objective, completed work, decisions, failed attempts, errors, tests, and next actions

### 4. Report Working State
Report progress from your AI session back to ContextBridge:
- Select a project and enter the progress note and actor provider
- Click **Report Progress**
- This records subtasks, test results, and file changes in ContextBridge's working state

## Supported Platforms

| Platform | URL Pattern | Capture | Inject |
|----------|-------------|---------|--------|
| ChatGPT | chatgpt.com, chat.openai.com | ✅ | ✅ |
| Claude | claude.ai | ✅ | ✅ |
| Gemini | gemini.google.com | ✅ | ✅ |
| Cursor | cursor.sh, cursor.com | ✅ | ✅ |

## Development

The extension uses Manifest V3:
- `background/service-worker.js` — Auth proxy to ContextBridge API
- `content/content.js` — Page script injected into AI chat pages
- `popup/popup.html` + `popup/popup.js` — Extension popup UI

## API Endpoints Used

- `POST /auth/login`, `POST /auth/register`, `POST /auth/logout`
- `POST /context-studio/generate`
- `POST /handoffs`
- `POST /projects/:id/working-state/ingest`
- `GET /projects/:id/working-state`
- `GET /projects`
- `GET /projects/:id/dna`
