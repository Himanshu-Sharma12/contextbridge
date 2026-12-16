import { Inject, Injectable } from '@nestjs/common';
import type {
  AiHandoffProvider,
  HandoffDeliveryStatus,
  HandoffProviderAvailabilityDto,
} from '@contextbridge/shared-types';
import { type AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/tokens';
import { sanitizeSecretFromText } from '../embeddings/providers/embedding-provider.interface';

/** Token counts exactly as the provider's own response reported them. Absent fields stay null. */
export interface ProviderUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens: number | null;
  reasoningTokens: number | null;
}

export interface HandoffDispatchResult {
  provider: AiHandoffProvider;
  model: string | null;
  deliveryStatus: HandoffDeliveryStatus;
  deliveryNote: string;
  externalResponseSummary: string | null;
  /** True only when a request was actually sent to a provider (not for manual copy or a missing key). */
  attempted: boolean;
  /** Wall-clock time of the request as measured by ContextBridge; null when nothing was sent. */
  durationMs: number | null;
  /** Present ONLY when the provider's response carried usage counts. Never filled in by guessing. */
  usage: ProviderUsage | null;
}

type RawDispatch = Omit<HandoffDispatchResult, 'attempted' | 'durationMs' | 'usage'> & { attempted?: boolean; usage?: ProviderUsage | null };

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);

@Injectable()
export class HandoffProviderService {
  constructor(@Inject(APP_ENV) private readonly env: AppEnv) {}

  getAvailability(): HandoffProviderAvailabilityDto[] {
    return [
      {
        provider: 'manual_copy',
        configured: true,
        note: 'Always available: prepares context for manual copy/export without external API transmission.',
      },
      {
        provider: 'openai',
        configured: Boolean(this.env.OPENAI_API_KEY),
        note: this.env.OPENAI_API_KEY
          ? 'Configured via OPENAI_API_KEY.'
          : 'Unavailable: OPENAI_API_KEY is not configured.',
      },
      {
        provider: 'gemini',
        configured: Boolean(this.env.GEMINI_API_KEY),
        note: this.env.GEMINI_API_KEY
          ? 'Configured via GEMINI_API_KEY.'
          : 'Unavailable: GEMINI_API_KEY is not configured.',
      },
      {
        provider: 'ollama',
        configured: Boolean(this.env.OLLAMA_BASE_URL),
        note: `Local Ollama endpoint (${this.env.OLLAMA_BASE_URL}); requires local Ollama daemon + pulled chat model.`,
      },
    ];
  }

  async dispatch(
    provider: AiHandoffProvider,
    renderedPrompt: string,
  ): Promise<HandoffDispatchResult> {
    const started = Date.now();
    const raw = await this.dispatchRaw(provider, renderedPrompt);
    const attempted = raw.attempted ?? true;
    return { ...raw, attempted, durationMs: attempted ? Date.now() - started : null, usage: raw.usage ?? null };
  }

  private async dispatchRaw(provider: AiHandoffProvider, renderedPrompt: string): Promise<RawDispatch> {
    if (provider === 'manual_copy') {
      return {
        provider: 'manual_copy',
        model: null,
        deliveryStatus: 'prepared_for_copy',
        deliveryNote:
          'Prepared for manual copy/export. External AI delivery is not claimed until you paste and run it.',
        externalResponseSummary: null,
        attempted: false,
      };
    }

    if (provider === 'openai') {
      if (!this.env.OPENAI_API_KEY) {
        return {
          provider: 'openai',
          model: null,
          deliveryStatus: 'dispatch_failed',
          deliveryNote: 'OpenAI handoff unavailable: OPENAI_API_KEY is not configured.',
          externalResponseSummary: null,
          attempted: false,
        };
      }
      return this.dispatchOpenAi(this.env.OPENAI_API_KEY, renderedPrompt);
    }

    if (provider === 'ollama') {
      return this.dispatchOllama(renderedPrompt);
    }

    if (!this.env.GEMINI_API_KEY) {
      return {
        provider: 'gemini',
        model: null,
        deliveryStatus: 'dispatch_failed',
        deliveryNote: 'Gemini handoff unavailable: GEMINI_API_KEY is not configured.',
        externalResponseSummary: null,
        attempted: false,
      };
    }
    return this.dispatchGemini(this.env.GEMINI_API_KEY, renderedPrompt);
  }

  private async dispatchOpenAi(apiKey: string, prompt: string): Promise<RawDispatch> {
    const model = 'gpt-4o-mini';
    try {
      const response = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: prompt }],
          max_tokens: 600,
        }),
        signal: AbortSignal.timeout(15000),
      });

      if (!response.ok) {
        return {
          provider: 'openai',
          model,
          deliveryStatus: 'dispatch_failed',
          deliveryNote: `OpenAI API rejected handoff (HTTP ${response.status}).`,
          externalResponseSummary: null,
        };
      }

      const data = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          prompt_tokens_details?: { cached_tokens?: number };
          completion_tokens_details?: { reasoning_tokens?: number };
        };
      };
      const reply = data.choices?.[0]?.message?.content?.trim() ?? null;
      const u = data.usage;
      return {
        provider: 'openai',
        model,
        deliveryStatus: 'dispatched_confirmed',
        deliveryNote: 'Confirmed receipt and response from OpenAI API.',
        externalResponseSummary: reply ? reply.slice(0, 1500) : 'Empty response body',
        usage: u
          ? {
              inputTokens: num(u.prompt_tokens),
              outputTokens: num(u.completion_tokens),
              cachedTokens: num(u.prompt_tokens_details?.cached_tokens),
              reasoningTokens: num(u.completion_tokens_details?.reasoning_tokens), // a part of completion_tokens
            }
          : null,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error';
      return {
        provider: 'openai',
        model,
        deliveryStatus: 'dispatch_failed',
        deliveryNote: `OpenAI dispatch failed: ${sanitizeSecretFromText(msg, apiKey)}`,
        externalResponseSummary: null,
      };
    }
  }

  private async dispatchGemini(apiKey: string, prompt: string): Promise<RawDispatch> {
    const model = 'gemini-2.0-flash';
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
          }),
          signal: AbortSignal.timeout(15000),
        },
      );

      if (!response.ok) {
        return {
          provider: 'gemini',
          model,
          deliveryStatus: 'dispatch_failed',
          deliveryNote: `Gemini API rejected handoff (HTTP ${response.status}).`,
          externalResponseSummary: null,
        };
      }

      const data = (await response.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; cachedContentTokenCount?: number; thoughtsTokenCount?: number };
      };
      const reply = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? null;
      const m = data.usageMetadata;
      // Gemini reports thinking tokens separately from the visible answer; both are billed as output.
      const candidates = num(m?.candidatesTokenCount);
      const thoughts = num(m?.thoughtsTokenCount);
      return {
        provider: 'gemini',
        model,
        deliveryStatus: 'dispatched_confirmed',
        deliveryNote: 'Confirmed receipt and response from Gemini API.',
        externalResponseSummary: reply ? reply.slice(0, 1500) : 'Empty response body',
        usage: m
          ? {
              inputTokens: num(m.promptTokenCount),
              outputTokens: candidates === null && thoughts === null ? null : (candidates ?? 0) + (thoughts ?? 0),
              cachedTokens: num(m.cachedContentTokenCount),
              reasoningTokens: thoughts,
            }
          : null,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error';
      return {
        provider: 'gemini',
        model,
        deliveryStatus: 'dispatch_failed',
        deliveryNote: `Gemini dispatch failed: ${sanitizeSecretFromText(msg, apiKey)}`,
        externalResponseSummary: null,
      };
    }
  }

  private async dispatchOllama(prompt: string): Promise<RawDispatch> {
    const baseUrl = this.env.OLLAMA_BASE_URL.replace(/\/+$/, '');
    let model = this.env.OLLAMA_CHAT_MODEL ?? null;

    if (!model) {
      try {
        const tagsRes = await fetch(`${baseUrl}/api/tags`, {
          method: 'GET',
          signal: AbortSignal.timeout(3000),
        });
        if (tagsRes.ok) {
          const tags = (await tagsRes.json()) as { models?: Array<{ name?: string }> };
          const localChat = (tags.models ?? []).find(
            (m) => m.name && !/:cloud$/i.test(m.name) && !/embed/i.test(m.name),
          );
          model = localChat?.name ?? null;
        }
      } catch {
        // Handled below
      }
    }

    if (!model) {
      return {
        provider: 'ollama',
        model: null,
        deliveryStatus: 'dispatch_failed',
        deliveryNote: `Ollama dispatch unavailable: no local chat model found at ${baseUrl} (or set OLLAMA_CHAT_MODEL).`,
        externalResponseSummary: null,
        attempted: false,
      };
    }

    try {
      const response = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: prompt }],
          stream: false,
        }),
        signal: AbortSignal.timeout(this.env.OLLAMA_TIMEOUT_MS),
      });

      if (!response.ok) {
        return {
          provider: 'ollama',
          model,
          deliveryStatus: 'dispatch_failed',
          deliveryNote: `Ollama API rejected handoff (HTTP ${response.status}).`,
          externalResponseSummary: null,
        };
      }

      const data = (await response.json()) as {
        message?: { content?: string };
        prompt_eval_count?: number;
        eval_count?: number;
      };
      const reply = data.message?.content?.trim() ?? null;
      const hasCounts = typeof data.prompt_eval_count === 'number' || typeof data.eval_count === 'number';
      return {
        provider: 'ollama',
        model,
        deliveryStatus: 'dispatched_confirmed',
        deliveryNote: `Confirmed local Ollama response from model "${model}".`,
        externalResponseSummary: reply ? reply.slice(0, 1500) : 'Empty response body',
        usage: hasCounts ? { inputTokens: num(data.prompt_eval_count), outputTokens: num(data.eval_count), cachedTokens: null, reasoningTokens: null } : null,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Connection failed';
      return {
        provider: 'ollama',
        model,
        deliveryStatus: 'dispatch_failed',
        deliveryNote: `Ollama dispatch failed at ${baseUrl}: ${msg}`,
        externalResponseSummary: null,
      };
    }
  }
}
