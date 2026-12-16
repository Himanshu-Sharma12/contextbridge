import {
  type EmbeddingProvider,
  EmbeddingProviderError,
  type EmbeddingProviderRequest,
  sanitizeSecretFromText,
  validateVectorDimensions,
} from './embedding-provider.interface';

export type FetchFn = typeof fetch;

export class OpenAiEmbeddingAdapter implements EmbeddingProvider {
  readonly providerName = 'openai' as const;

  constructor(
    private readonly apiKey: string,
    private readonly baseUrl = 'https://api.openai.com/v1',
    private readonly fetchImpl: FetchFn = fetch,
  ) {}

  async embed(request: EmbeddingProviderRequest): Promise<number[]> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/embeddings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: request.model,
          input: request.text,
          dimensions: request.dimensions,
        }),
        signal: AbortSignal.timeout(request.timeoutMs),
      });
    } catch (err) {
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        throw new EmbeddingProviderError(
          'EMBEDDING_TIMEOUT',
          `OpenAI embedding request timed out after ${request.timeoutMs}ms`,
          true,
        );
      }
      const msg = err instanceof Error ? err.message : 'Network error';
      throw new EmbeddingProviderError(
        'EMBEDDING_PROVIDER_UNAVAILABLE',
        `OpenAI embedding request failed: ${sanitizeSecretFromText(msg, this.apiKey)}`,
        true,
      );
    }

    if (!response.ok) {
      if (response.status === 429) {
        throw new EmbeddingProviderError(
          'EMBEDDING_RATE_LIMITED',
          'OpenAI embedding rate limit exceeded (HTTP 429)',
          true,
          429,
        );
      }
      if (response.status >= 500) {
        throw new EmbeddingProviderError(
          'EMBEDDING_PROVIDER_UNAVAILABLE',
          `OpenAI embedding service unavailable (HTTP ${response.status})`,
          true,
          response.status,
        );
      }
      throw new EmbeddingProviderError(
        'EMBEDDING_PROVIDER_ERROR',
        `OpenAI embedding request rejected (HTTP ${response.status})`,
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
        'OpenAI embedding response was not valid JSON',
        false,
      );
    }

    const vector = (payload as { data?: Array<{ embedding?: unknown }> })?.data?.[0]?.embedding;
    return validateVectorDimensions(vector, request.dimensions, 'OpenAI');
  }
}
