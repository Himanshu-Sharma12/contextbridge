import {
  type EmbeddingProvider,
  EmbeddingProviderError,
  type EmbeddingProviderRequest,
  sanitizeSecretFromText,
  validateVectorDimensions,
} from './embedding-provider.interface';
import type { FetchFn } from './openai-embedding.adapter';

export class GeminiEmbeddingAdapter implements EmbeddingProvider {
  readonly providerName = 'gemini' as const;

  constructor(
    private readonly apiKey: string,
    private readonly baseUrl = 'https://generativelanguage.googleapis.com/v1beta',
    private readonly fetchImpl: FetchFn = fetch,
  ) {}

  async embed(request: EmbeddingProviderRequest): Promise<number[]> {
    const modelPath = request.model.startsWith('models/')
      ? request.model
      : `models/${request.model}`;
    const url = `${this.baseUrl}/${modelPath}:embedContent`;

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.apiKey,
        },
        body: JSON.stringify({
          model: modelPath,
          content: {
            parts: [{ text: request.text }],
          },
          outputDimensionality: request.dimensions,
        }),
        signal: AbortSignal.timeout(request.timeoutMs),
      });
    } catch (err) {
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        throw new EmbeddingProviderError(
          'EMBEDDING_TIMEOUT',
          `Gemini embedding request timed out after ${request.timeoutMs}ms`,
          true,
        );
      }
      const msg = err instanceof Error ? err.message : 'Network error';
      throw new EmbeddingProviderError(
        'EMBEDDING_PROVIDER_UNAVAILABLE',
        `Gemini embedding request failed: ${sanitizeSecretFromText(msg, this.apiKey)}`,
        true,
      );
    }

    if (!response.ok) {
      if (response.status === 429) {
        throw new EmbeddingProviderError(
          'EMBEDDING_RATE_LIMITED',
          'Gemini embedding rate limit exceeded (HTTP 429)',
          true,
          429,
        );
      }
      if (response.status >= 500) {
        throw new EmbeddingProviderError(
          'EMBEDDING_PROVIDER_UNAVAILABLE',
          `Gemini embedding service unavailable (HTTP ${response.status})`,
          true,
          response.status,
        );
      }
      throw new EmbeddingProviderError(
        'EMBEDDING_PROVIDER_ERROR',
        `Gemini embedding request rejected (HTTP ${response.status})`,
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
        'Gemini embedding response was not valid JSON',
        false,
      );
    }

    const vector = (payload as { embedding?: { values?: unknown } })?.embedding?.values;
    return validateVectorDimensions(vector, request.dimensions, 'Gemini');
  }
}
