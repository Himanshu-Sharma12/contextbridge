#!/bin/bash
# ContextBridge Chrome Extension — Install Helper
echo "🌉 ContextBridge Chrome Extension"
echo "=================================="

EXTENSION_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Check if manifest exists
if [ ! -f "$EXTENSION_DIR/manifest.json" ]; then
  echo "❌ manifest.json not found in $EXTENSION_DIR"
  exit 1
fi

echo "✓ Extension found at: $EXTENSION_DIR"
echo ""
echo "To install:"
echo "1. Open Chrome and navigate to: chrome://extensions/"
echo "2. Enable 'Developer mode' (toggle in top-right corner)"
echo "3. Click 'Load unpacked'"
echo "4. Select this folder: $EXTENSION_DIR"
echo "5. The ContextBridge icon will appear in your toolbar"
echo ""
echo "Prerequisites:"
echo "- ContextBridge API running: pnpm dev (API on port 3001)"
echo "- PostgreSQL 16 + pgvector: docker compose -f infra/docker-compose.yml up -d"
echo "- Register an account at http://localhost:5173/register"
echo ""
echo "Then sign in to the extension and start using it on:"
echo "  - chatgpt.com / chat.openai.com"
echo "  - claude.ai"
echo "  - gemini.google.com"
echo "  - cursor.sh / cursor.com"
