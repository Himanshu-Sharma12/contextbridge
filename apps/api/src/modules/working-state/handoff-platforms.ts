import type { HandoffDestination, HandoffPlatformDto } from '@contextbridge/shared-types';

/**
 * Destination platforms for a handoff. This registry is deliberately conservative.
 *
 * Rules it enforces:
 *  - `automaticInjection` is ALWAYS 'none': ContextBridge never writes into another tool's session
 *    or into a workspace. Every path ends with a person pasting, saving or confirming.
 *  - A capability is only 'supported' when it works with what ContextBridge itself provides.
 *    Anything that depends on the third-party tool behaving a certain way is 'unverified' and says so.
 *  - Nothing here is invented: file-name conventions are listed only where the tool documents them.
 */
const COPY_PROMPT = (tool: string) => ({
  method: 'copy_prompt' as const,
  availability: 'supported' as const,
  note: `Copy the prepared handoff and paste it as the first message of a new ${tool} session. You stay in control of what is sent.`,
});

const DOWNLOAD = {
  method: 'download' as const,
  availability: 'supported' as const,
  note: 'Download the handoff as a Markdown file you can keep, review or attach.',
};

const UNVERIFIED_MCP = (tool: string) => ({
  method: 'mcp' as const,
  availability: 'unverified' as const,
  note: `ContextBridge ships a minimal MCP server (apps/mcp-server) whose tools can read the working state and report progress. Compatibility with ${tool} has not been verified, and you must configure ${tool} to use it yourself.`,
});

export const HANDOFF_PLATFORMS: readonly HandoffPlatformDto[] = [
  {
    platformId: 'claude_code',
    displayName: 'Claude Code',
    automaticInjection: 'none',
    deliveryMethods: [
      COPY_PROMPT('Claude Code'),
      {
        method: 'workspace_file',
        availability: 'supported',
        note: 'Save the export as HANDOFF.md in your repository and reference it from CLAUDE.md, which Claude Code reads from the project. ContextBridge does not write files into your repository: you save it.',
      },
      UNVERIFIED_MCP('Claude Code'),
      DOWNLOAD,
    ],
    suggestedFileName: 'HANDOFF.md',
    limitations: [
      'ContextBridge cannot inject context into a running Claude Code session.',
      'Claude Code activity is not captured automatically: progress arrives when you or a configured tool reports it.',
    ],
  },
  {
    platformId: 'codex',
    displayName: 'Codex (OpenAI Codex CLI)',
    automaticInjection: 'none',
    deliveryMethods: [
      COPY_PROMPT('Codex'),
      {
        method: 'workspace_file',
        availability: 'supported',
        note: 'Save the export as HANDOFF.md in your repository and reference it from AGENTS.md, the project instruction file Codex documents. You save the file; ContextBridge does not.',
      },
      UNVERIFIED_MCP('Codex'),
      DOWNLOAD,
    ],
    suggestedFileName: 'HANDOFF.md',
    limitations: [
      'ContextBridge cannot inject context into a running Codex session.',
      'Codex activity is not captured automatically.',
    ],
  },
  {
    platformId: 'gemini',
    displayName: 'Gemini (Gemini CLI / web)',
    automaticInjection: 'none',
    deliveryMethods: [
      COPY_PROMPT('Gemini'),
      {
        method: 'workspace_file',
        availability: 'supported',
        note: 'For Gemini CLI, save the export as HANDOFF.md and reference it from GEMINI.md, the project context file it documents. You save the file.',
      },
      UNVERIFIED_MCP('Gemini'),
      DOWNLOAD,
    ],
    suggestedFileName: 'HANDOFF.md',
    limitations: [
      'ContextBridge cannot inject context into a running Gemini session.',
      'The Gemini web app has no workspace file: use copy and paste.',
    ],
  },
  {
    platformId: 'antigravity',
    displayName: 'Antigravity',
    automaticInjection: 'none',
    deliveryMethods: [
      COPY_PROMPT('Antigravity'),
      {
        method: 'workspace_file',
        availability: 'unverified',
        note: 'ContextBridge has not verified how Antigravity reads project instruction files. Save the export into your workspace and point the agent at it manually.',
      },
      UNVERIFIED_MCP('Antigravity'),
      DOWNLOAD,
    ],
    suggestedFileName: 'HANDOFF.md',
    limitations: [
      'No Antigravity-specific integration exists; this destination is a prepared, copy-and-paste handoff.',
      'ContextBridge does not know whether Antigravity can read workspace instruction files or MCP servers.',
    ],
  },
  {
    platformId: 'ollama_local',
    displayName: 'Ollama (local model)',
    automaticInjection: 'none',
    deliveryMethods: [
      COPY_PROMPT('local model'),
      {
        method: 'local_dispatch',
        availability: 'requires_user_setup',
        note: 'Sends the handoff to your local Ollama daemon (Local AI settings). It never leaves your machine. Requires Ollama running with a pulled chat model.',
      },
      DOWNLOAD,
    ],
    suggestedFileName: 'HANDOFF.md',
    limitations: ['Dispatch only works while the local Ollama service and a chat model are available.'],
  },
  {
    platformId: 'generic_markdown',
    displayName: 'Any other tool (Markdown)',
    automaticInjection: 'none',
    deliveryMethods: [COPY_PROMPT('AI tool'), DOWNLOAD],
    suggestedFileName: 'HANDOFF.md',
    limitations: ['Works with any tool that accepts pasted text; nothing is integrated.'],
  },
];

export function getHandoffPlatform(id: HandoffDestination): HandoffPlatformDto {
  const platform = HANDOFF_PLATFORMS.find((p) => p.platformId === id);
  if (!platform) throw new Error(`Unknown handoff destination: ${id}`);
  return platform;
}
