import type { ActiveEmbeddingProvider } from '@contextbridge/shared-types';

export interface EmbeddingProviderRequest {
  text: string;
  model: string;
  dimensions: number;
  timeoutMs: number;
}

export interface EmbeddingProvider {
  readonly providerName: ActiveEmbeddingProvider;
  embed(request: EmbeddingProviderRequest): Promise<number[]>;
}

export type EmbeddingErrorCode =
  | 'EMBEDDING_TIMEOUT'
  | 'EMBEDDING_RATE_LIMITED'
  | 'EMBEDDING_PROVIDER_UNAVAILABLE'
  | 'EMBEDDING_PROVIDER_ERROR'
  | 'EMBEDDING_MALFORMED_RESPONSE'
  | 'EMBEDDING_DIMENSION_MISMATCH';

export class EmbeddingProviderError extends Error {
  constructor(
    public readonly code: EmbeddingErrorCode,
    message: string,
    public readonly retryable: boolean,
    public readonly statusCode?: number,
  ) {
    super(message);
    this.name = 'EmbeddingProviderError';
  }
}

export function sanitizeSecretFromText(raw: string, apiKey?: string): string {
  let clean = raw;
  if (apiKey && apiKey.length > 0) {
    clean = clean.split(apiKey).join('[REDACTED_KEY]');
  }
  return clean.slice(0, 400);
}

export function validateVectorDimensions(
  vector: unknown,
  expectedDimensions: number,
  providerLabel: string,
): number[] {
  if (!Array.isArray(vector) || vector.length === 0) {
    throw new EmbeddingProviderError(
      'EMBEDDING_MALFORMED_RESPONSE',
      `${providerLabel} returned an empty or non-array embedding vector`,
      false,
    );
  }

  if (vector.length !== expectedDimensions) {
    throw new EmbeddingProviderError(
      'EMBEDDING_DIMENSION_MISMATCH',
      `${providerLabel} returned ${vector.length} dimensions, expected ${expectedDimensions}`,
      false,
    );
  }

  const parsed: number[] = new Array(vector.length);
  for (let i = 0; i < vector.length; i++) {
    const val = vector[i];
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new EmbeddingProviderError(
        'EMBEDDING_MALFORMED_RESPONSE',
        `${providerLabel} returned non-numeric or non-finite vector element at index ${i}`,
        false,
      );
    }
    parsed[i] = val;
  }

  return parsed;
}
