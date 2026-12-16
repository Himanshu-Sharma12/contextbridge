import { Injectable } from '@nestjs/common';
import type {
  AiPlatformCapabilitiesDto,
  TokenMeasurementSource,
} from '@contextbridge/shared-types';

export interface NormalizedTurn {
  role: 'user' | 'assistant' | 'system';
  content: string;
  acceptedOrRejected: 'accepted' | 'modified' | 'rejected' | 'unknown';
}

export interface NormalizedSessionResult {
  turns: NormalizedTurn[];
  summary: string;
  detectedModel: string | null;
  detectedProvider: string | null;
  usageMetadata: {
    measurementSource: TokenMeasurementSource;
    inputTokens: number | null;
    outputTokens: number | null;
    cachedTokens: number | null;
  };
}

export interface AiPlatformAdapter {
  readonly capabilities: AiPlatformCapabilitiesDto;
  normalize(rawContent: string, fallbackModel?: string): NormalizedSessionResult;
}

const PLATFORM_CATALOG: AiPlatformCapabilitiesDto[] = [
  {
    platformId: 'chatgpt_export',
    displayName: 'ChatGPT (Export Import)',
    authMethod: 'manual_import_only',
    canFetchRemoteHistory: false,
    canImportExportArchive: true,
    tokenTelemetry: 'tokenizer_estimate',
    supportsDirectDispatch: false,
    supportsMcp: false,
    limitations: [
      'No public remote ChatGPT web history API; requires user-exported JSON or Markdown.',
      'Web subscription exports do not include marginal API dollar costs.',
    ],
  },
  {
    platformId: 'claude_code_jsonl',
    displayName: 'Claude Code (JSONL / MCP)',
    authMethod: 'local_authorized_file',
    canFetchRemoteHistory: false,
    canImportExportArchive: true,
    tokenTelemetry: 'imported_metadata',
    supportsDirectDispatch: false,
    supportsMcp: true,
    limitations: [
      'Reads only user-selected/authorized session exports or receives explicit MCP tool calls.',
      'Cannot silently inject into sessions without MCP or user-approved CLAUDE.md.',
    ],
  },
  {
    platformId: 'openai',
    displayName: 'OpenAI API',
    authMethod: 'api_key_env',
    canFetchRemoteHistory: false,
    canImportExportArchive: true,
    tokenTelemetry: 'provider_reported',
    supportsDirectDispatch: true,
    supportsMcp: false,
    limitations: ['Direct dispatch requires operator OPENAI_API_KEY in server environment.'],
  },
  {
    platformId: 'gemini',
    displayName: 'Google Gemini / Gemini CLI',
    authMethod: 'api_key_env',
    canFetchRemoteHistory: false,
    canImportExportArchive: true,
    tokenTelemetry: 'provider_reported',
    supportsDirectDispatch: true,
    supportsMcp: true,
    limitations: ['Direct dispatch requires operator GEMINI_API_KEY in server environment.'],
  },
  {
    platformId: 'ollama_local',
    displayName: 'Ollama / Local Models',
    authMethod: 'none_local',
    canFetchRemoteHistory: false,
    canImportExportArchive: true,
    tokenTelemetry: 'provider_reported',
    supportsDirectDispatch: false,
    supportsMcp: true,
    limitations: ['Runs locally; requires local Ollama runtime or manual session export.'],
  },
  {
    platformId: 'cursor_export',
    displayName: 'Cursor / Windsurf / Antigravity / Copilot',
    authMethod: 'manual_import_only',
    canFetchRemoteHistory: false,
    canImportExportArchive: true,
    tokenTelemetry: 'subscription_unmetered',
    supportsDirectDispatch: false,
    supportsMcp: true,
    limitations: [
      'No universal remote chat history API; use MCP tools or import exported Markdown/JSON.',
    ],
  },
  {
    platformId: 'generic_markdown',
    displayName: 'Generic Markdown / Text Transcript',
    authMethod: 'manual_import_only',
    canFetchRemoteHistory: false,
    canImportExportArchive: true,
    tokenTelemetry: 'tokenizer_estimate',
    supportsDirectDispatch: false,
    supportsMcp: false,
    limitations: ['Token counts are estimated from character length.'],
  },
];

@Injectable()
export class PlatformAdapterRegistry {
  listCapabilities(): AiPlatformCapabilitiesDto[] {
    return PLATFORM_CATALOG;
  }

  getCapabilities(platformId: string): AiPlatformCapabilitiesDto {
    return (
      PLATFORM_CATALOG.find((p) => p.platformId === platformId) ??
      PLATFORM_CATALOG.find((p) => p.platformId === 'generic_markdown')!
    );
  }

  normalizeSession(
    platformId: string,
    rawContent: string,
    fallbackModel?: string,
  ): NormalizedSessionResult {
    if (platformId === 'claude_code_jsonl') {
      return this.parseClaudeJsonl(rawContent, fallbackModel);
    }
    if (platformId === 'chatgpt_export') {
      return this.parseChatGptExport(rawContent, fallbackModel);
    }
    return this.parseGenericTranscript(platformId, rawContent, fallbackModel);
  }

  private parseClaudeJsonl(raw: string, fallbackModel?: string): NormalizedSessionResult {
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const turns: NormalizedTurn[] = [];
    let inputTokens = 0;
    let outputTokens = 0;
    let cachedTokens = 0;
    let hasReportedUsage = false;
    let detectedModel: string | null = fallbackModel ?? null;

    for (const line of lines) {
      try {
        const entry = JSON.parse(line) as {
          type?: string;
          role?: string;
          message?: {
            role?: string;
            model?: string;
            content?: unknown;
            usage?: {
              input_tokens?: number;
              output_tokens?: number;
              cache_read_input_tokens?: number;
            };
          };
          content?: unknown;
        };

        const roleRaw = entry.message?.role ?? entry.role ?? entry.type;
        const role: NormalizedTurn['role'] =
          roleRaw === 'assistant' ? 'assistant' : roleRaw === 'system' ? 'system' : 'user';
        const text = this.extractText(entry.message?.content ?? entry.content);

        if (entry.message?.model && !detectedModel) {
          detectedModel = entry.message.model;
        }
        if (entry.message?.usage) {
          hasReportedUsage = true;
          inputTokens += entry.message.usage.input_tokens ?? 0;
          outputTokens += entry.message.usage.output_tokens ?? 0;
          cachedTokens += entry.message.usage.cache_read_input_tokens ?? 0;
        }

        if (text.trim()) {
          turns.push({ role, content: text.trim().slice(0, 8000), acceptedOrRejected: 'unknown' });
        }
      } catch {
        // Skip non-JSON lines
      }
    }

    if (turns.length === 0) {
      return this.parseGenericTranscript('claude_code_jsonl', raw, fallbackModel);
    }

    return {
      turns: turns.slice(0, 60),
      summary: turns[0]!.content.slice(0, 300),
      detectedModel,
      detectedProvider: 'anthropic',
      usageMetadata: hasReportedUsage
        ? {
            measurementSource: 'imported_metadata',
            inputTokens,
            outputTokens,
            cachedTokens,
          }
        : {
            measurementSource: 'tokenizer_estimate',
            inputTokens: Math.ceil(raw.length / 4),
            outputTokens: null,
            cachedTokens: null,
          },
    };
  }

  private parseChatGptExport(raw: string, fallbackModel?: string): NormalizedSessionResult {
    try {
      const parsed = JSON.parse(raw) as
        | Array<{ mapping?: Record<string, { message?: { author?: { role?: string }; content?: { parts?: unknown[] }; metadata?: { model_slug?: string } } }> }>
        | { messages?: Array<{ role?: string; content?: unknown }>; mapping?: Record<string, { message?: { author?: { role?: string }; content?: { parts?: unknown[] }; metadata?: { model_slug?: string } } }> };

      const turns: NormalizedTurn[] = [];
      let detectedModel: string | null = fallbackModel ?? null;

      const rootObj = Array.isArray(parsed) ? parsed[0] : parsed;
      if (rootObj && 'mapping' in rootObj && rootObj.mapping) {
        for (const node of Object.values(rootObj.mapping)) {
          const msg = node?.message;
          if (!msg) continue;
          const roleRaw = msg.author?.role;
          if (roleRaw !== 'user' && roleRaw !== 'assistant' && roleRaw !== 'system') continue;
          const text = this.extractText(msg.content?.parts ?? '');
          if (msg.metadata?.model_slug && !detectedModel) {
            detectedModel = msg.metadata.model_slug;
          }
          if (text.trim()) {
            turns.push({ role: roleRaw, content: text.trim().slice(0, 8000), acceptedOrRejected: 'unknown' });
          }
        }
      } else if (rootObj && 'messages' in rootObj && Array.isArray(rootObj.messages)) {
        for (const msg of rootObj.messages) {
          const role: NormalizedTurn['role'] =
            msg.role === 'assistant' ? 'assistant' : msg.role === 'system' ? 'system' : 'user';
          const text = this.extractText(msg.content);
          if (text.trim()) {
            turns.push({ role, content: text.trim().slice(0, 8000), acceptedOrRejected: 'unknown' });
          }
        }
      }

      if (turns.length > 0) {
        return {
          turns: turns.slice(0, 60),
          summary: turns[0]!.content.slice(0, 300),
          detectedModel,
          detectedProvider: 'openai',
          usageMetadata: {
            measurementSource: 'tokenizer_estimate',
            inputTokens: Math.ceil(raw.length / 4),
            outputTokens: null,
            cachedTokens: null,
          },
        };
      }
    } catch {
      // Fall through to generic Markdown/text parser
    }

    return this.parseGenericTranscript('chatgpt_export', raw, fallbackModel);
  }

  private parseGenericTranscript(
    platformId: string,
    raw: string,
    fallbackModel?: string,
  ): NormalizedSessionResult {
    const blocks = raw
      .split(/\r?\n\r?\n/)
      .map((b) => b.trim())
      .filter((b) => b.length > 0)
      .slice(0, 40);

    const turns: NormalizedTurn[] = blocks.map((block) => {
      const lower = block.toLowerCase();
      let role: NormalizedTurn['role'] = 'user';
      if (lower.startsWith('assistant:') || lower.startsWith('ai:') || lower.startsWith('claude:') || lower.startsWith('gpt:')) {
        role = 'assistant';
      } else if (lower.startsWith('system:')) {
        role = 'system';
      }
      return {
        role,
        content: block.slice(0, 8000),
        acceptedOrRejected: 'unknown',
      };
    });

    return {
      turns,
      summary: (turns[0]?.content ?? raw).slice(0, 300),
      detectedModel: fallbackModel ?? null,
      detectedProvider: platformId,
      usageMetadata: {
        measurementSource: 'tokenizer_estimate',
        inputTokens: Math.ceil(raw.length / 4),
        outputTokens: null,
        cachedTokens: null,
      },
    };
  }

  private extractText(content: unknown): string {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content
        .map((part) => {
          if (typeof part === 'string') return part;
          if (part && typeof part === 'object' && 'text' in part) {
            return String((part as { text?: unknown }).text ?? '');
          }
          return '';
        })
        .filter(Boolean)
        .join('\n');
    }
    return '';
  }
}
