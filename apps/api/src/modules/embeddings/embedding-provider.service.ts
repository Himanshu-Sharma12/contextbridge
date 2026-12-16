import { Inject, Injectable } from '@nestjs/common';
import type { Logger } from 'pino';
import type { ActiveEmbeddingProvider, EmbeddingConfigDto } from '@contextbridge/shared-types';
import { type AppEnv } from '../../config/env';
import { APP_ENV, APP_LOGGER } from '../../config/tokens';
import {
  type EmbeddingProvider,
  EmbeddingProviderError,
  validateVectorDimensions,
} from './providers/embedding-provider.interface';
import { GeminiEmbeddingAdapter } from './providers/gemini-embedding.adapter';
import { OllamaEmbeddingAdapter } from './providers/ollama-embedding.adapter';
import { OpenAiEmbeddingAdapter } from './providers/openai-embedding.adapter';
import { TestDeterministicEmbeddingAdapter } from './providers/test-deterministic-embedding.adapter';

export interface ActiveEmbeddingTarget {
  provider: ActiveEmbeddingProvider;
  model: string;
  dimensions: number;
}

@Injectable()
export class EmbeddingProviderService {
  private readonly adapter: EmbeddingProvider | null;
  private readonly activeTarget: ActiveEmbeddingTarget | null;

  constructor(
    @Inject(APP_ENV) private readonly env: AppEnv,
    @Inject(APP_LOGGER) private readonly logger: Logger,
  ) {
    if (env.EMBEDDING_PROVIDER === 'disabled') {
      this.adapter = null;
      this.activeTarget = null;
      return;
    }

    if (env.EMBEDDING_PROVIDER === 'test') {
      this.adapter = new TestDeterministicEmbeddingAdapter(env.NODE_ENV);
      this.activeTarget = {
        provider: 'test',
        model: env.EMBEDDING_MODEL ?? 'test-deterministic-v1',
        dimensions: env.EMBEDDING_DIMENSIONS ?? 32,
      };
      return;
    }

    if (!env.EMBEDDING_MODEL || !env.EMBEDDING_DIMENSIONS) {
      throw new Error(
        `EMBEDDING_MODEL and EMBEDDING_DIMENSIONS must be configured for ${env.EMBEDDING_PROVIDER}`,
      );
    }

    if (env.EMBEDDING_PROVIDER === 'openai') {
      if (!env.OPENAI_API_KEY) {
        throw new Error('OPENAI_API_KEY is required when EMBEDDING_PROVIDER=openai');
      }
      this.adapter = new OpenAiEmbeddingAdapter(env.OPENAI_API_KEY);
      this.activeTarget = {
        provider: 'openai',
        model: env.EMBEDDING_MODEL,
        dimensions: env.EMBEDDING_DIMENSIONS,
      };
      return;
    }

    if (env.EMBEDDING_PROVIDER === 'ollama') {
      this.adapter = new OllamaEmbeddingAdapter(env.OLLAMA_BASE_URL);
      this.activeTarget = {
        provider: 'ollama',
        model: env.EMBEDDING_MODEL,
        dimensions: env.EMBEDDING_DIMENSIONS,
      };
      return;
    }

    if (!env.GEMINI_API_KEY) {
      throw new Error('GEMINI_API_KEY is required when EMBEDDING_PROVIDER=gemini');
    }
    this.adapter = new GeminiEmbeddingAdapter(env.GEMINI_API_KEY);
    this.activeTarget = {
      provider: 'gemini',
      model: env.EMBEDDING_MODEL,
      dimensions: env.EMBEDDING_DIMENSIONS,
    };
  }

  isEnabled(): boolean {
    return this.adapter !== null && this.activeTarget !== null;
  }

  getActiveConfig(): EmbeddingConfigDto {
    if (!this.activeTarget) {
      return {
        enabled: false,
        provider: 'disabled',
        model: null,
        dimensions: null,
      };
    }

    return {
      enabled: true,
      provider: this.activeTarget.provider,
      model: this.activeTarget.model,
      dimensions: this.activeTarget.dimensions,
    };
  }

  getActiveTarget(): ActiveEmbeddingTarget | null {
    return this.activeTarget;
  }

  async embedText(text: string): Promise<{
    provider: ActiveEmbeddingProvider;
    model: string;
    dimensions: number;
    vector: number[];
  }> {
    if (!this.adapter || !this.activeTarget) {
      throw new EmbeddingProviderError(
        'EMBEDDING_PROVIDER_ERROR',
        'Embedding generation is disabled (EMBEDDING_PROVIDER=disabled)',
        false,
      );
    }

    const { provider, model, dimensions } = this.activeTarget;
    const maxAttempts = 1 + this.env.EMBEDDING_MAX_RETRIES;

    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const vector = await this.adapter.embed({
          text,
          model,
          dimensions,
          timeoutMs: this.env.EMBEDDING_TIMEOUT_MS,
        });
        const validated = validateVectorDimensions(vector, dimensions, provider);
        return { provider, model, dimensions, vector: validated };
      } catch (err) {
        lastError = err;
        const isRetryable = err instanceof EmbeddingProviderError && err.retryable;

        this.logger.warn(
          {
            provider,
            model,
            dimensions,
            attempt,
            maxAttempts,
            retryable: isRetryable,
            errorCode: err instanceof EmbeddingProviderError ? err.code : 'UNKNOWN',
          },
          'Embedding provider call failed',
        );

        if (!isRetryable || attempt >= maxAttempts) {
          throw err;
        }

        const backoffMs = Math.min(250 * attempt, 1000);
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
      }
    }

    throw lastError;
  }
}
