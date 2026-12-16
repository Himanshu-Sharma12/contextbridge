import {
  type EmbeddingProvider,
  EmbeddingProviderError,
  type EmbeddingProviderRequest,
  validateVectorDimensions,
} from './embedding-provider.interface';
import type { FetchFn } from './openai-embedding.adapter';

/**
 * Local Ollama embedding adapter.
 * Uses POST /api/embed (Ollama >= 0.3) with automatic fallback to POST /api/embeddings
 * for older local Ollama daemons. Requires no API keys or paid services.
 */
export class OllamaEmbeddingAdapter implements EmbeddingProvider {
  readonly providerName = 'ollama' as const;
  private readonly normalizedBaseUrl: string;

  constructor(
    baseUrl = 'http://127.0.0.1:11434',
    private readonly fetchImpl: FetchFn = fetch,
  ) {
    this.normalizedBaseUrl = baseUrl.replace(/\/+$/, '');
  }

  async embed(request: EmbeddingProviderRequest): Promise<number[]> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.normalizedBaseUrl}/api/embed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: request.model,
          input: request.text,
        }),
        signal: AbortSignal.timeout(request.timeoutMs),
      });

      // Fallback for older Ollama versions supporting /api/embeddings
      if (response.status === 404) {
        response = await this.fetchImpl(`${this.normalizedBaseUrl}/api/embeddings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: request.model,
            prompt: request.text,
          }),
          signal: AbortSignal.timeout(request.timeoutMs),
        });
      }
    } catch (err) {
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        throw new EmbeddingProviderError(
          'EMBEDDING_TIMEOUT',
          `Ollama embedding request timed out after ${request.timeoutMs}ms`,
          true,
        );
      }
      const msg = err instanceof Error ? err.message : 'Connection failed';
      throw new EmbeddingProviderError(
        'EMBEDDING_PROVIDER_UNAVAILABLE',
        `Ollama local server unreachable at ${this.normalizedBaseUrl}: ${msg}`,
        true,
      );
    }

    if (!response.ok) {
      if (response.status >= 500) {
        throw new EmbeddingProviderError(
          'EMBEDDING_PROVIDER_UNAVAILABLE',
          `Ollama embedding server error (HTTP ${response.status})`,
          true,
          response.status,
        );
      }
      throw new EmbeddingProviderError(
        'EMBEDDING_PROVIDER_ERROR',
        `Ollama embedding request rejected (HTTP ${response.status}) — verify model "${request.model}" is pulled locally`,
        false,
        response.status,
      );
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new EmbeddingProviderError(
        'EMBEDDING_MALFORMED_RESPONSE',
        'Ollama embedding response was not valid JSON',
        false,
      );
    }

    const body = payload as { embeddings?: unknown[]; embedding?: unknown };
    const vector = Array.isArray(body.embeddings) ? body.embeddings[0] : body.embedding;
    return validateVectorDimensions(vector, request.dimensions, 'Ollama');
  }
}
