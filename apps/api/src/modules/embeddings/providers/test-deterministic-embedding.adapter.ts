import { createHash } from 'node:crypto';
import {
  type EmbeddingProvider,
  type EmbeddingProviderRequest,
  validateVectorDimensions,
} from './embedding-provider.interface';

/**
 * Deterministic embedding adapter strictly restricted to NODE_ENV=test.
 * Never used in development or production, and never presented as semantic search.
 */
export class TestDeterministicEmbeddingAdapter implements EmbeddingProvider {
  readonly providerName = 'test' as const;

  constructor(nodeEnv: string) {
    if (nodeEnv !== 'test') {
      throw new Error(
        'TestDeterministicEmbeddingAdapter is strictly prohibited outside NODE_ENV=test',
      );
    }
  }

  async embed(request: EmbeddingProviderRequest): Promise<number[]> {
    const raw: number[] = new Array(request.dimensions);
    let seed = createHash('sha256')
      .update(`${request.model}:${request.dimensions}:${request.text}`)
      .digest();

    let offset = 0;
    for (let i = 0; i < request.dimensions; i++) {
      if (offset + 4 > seed.length) {
        seed = createHash('sha256').update(seed).digest();
        offset = 0;
      }
      const intVal = seed.readInt32BE(offset);
      offset += 4;
      raw[i] = intVal / 0x80000000;
    }

    // L2 normalize so cosine operations are well-defined
    const norm = Math.sqrt(raw.reduce((acc, v) => acc + v * v, 0)) || 1;
    const normalized = raw.map((v) => Number((v / norm).toFixed(6)));
    return validateVectorDimensions(normalized, request.dimensions, 'TestDeterministic');
  }
}
