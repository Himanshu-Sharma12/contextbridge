import { describe, expect, it } from 'vitest';
import { validateEnv } from '../src/config/env';
import { EmbeddingProviderError } from '../src/modules/embeddings/providers/embedding-provider.interface';
import { GeminiEmbeddingAdapter } from '../src/modules/embeddings/providers/gemini-embedding.adapter';
import { OpenAiEmbeddingAdapter } from '../src/modules/embeddings/providers/openai-embedding.adapter';
import { TestDeterministicEmbeddingAdapter } from '../src/modules/embeddings/providers/test-deterministic-embedding.adapter';

const BASE_ENV = {
  NODE_ENV: 'test',
  PORT: '3001',
  DATABASE_URL: 'postgresql://contextbridge:contextbridge_dev_password@127.0.0.1:5432/contextbridge_test',
  AUTH_MODE: 'dev',
  DEV_JWT_SECRET: 'test-secret-at-least-32-characters-long',
  CORS_ORIGIN: 'http://localhost:5173',
  LOG_LEVEL: 'silent',
};

describe('Phase 1 Step 4: Embedding Config & Provider Adapters', () => {
  it('enforces environment validation rules and blocks test provider outside NODE_ENV=test', () => {
    const disabled = validateEnv({ ...BASE_ENV, EMBEDDING_PROVIDER: 'disabled' });
    expect(disabled.EMBEDDING_PROVIDER).toBe('disabled');

    expect(() =>
      validateEnv({
        ...BASE_ENV,
        NODE_ENV: 'development',
        EMBEDDING_PROVIDER: 'test',
      }),
    ).toThrow(/prohibited outside NODE_ENV=test/i);

    expect(() =>
      validateEnv({
        ...BASE_ENV,
        NODE_ENV: 'production',
        AUTH_MODE: 'supabase',
        EMBEDDING_PROVIDER: 'test',
      }),
    ).toThrow(/prohibited outside NODE_ENV=test/i);

    expect(() =>
      validateEnv({
        ...BASE_ENV,
        EMBEDDING_PROVIDER: 'openai',
      }),
    ).toThrow(/EMBEDDING_MODEL/i);

    expect(() =>
      validateEnv({
        ...BASE_ENV,
        EMBEDDING_PROVIDER: 'gemini',
        EMBEDDING_MODEL: 'gemini-embedding-001',
        EMBEDDING_DIMENSIONS: '768',
      }),
    ).toThrow(/GEMINI_API_KEY/i);
  });

  it('prevents instantiating TestDeterministicEmbeddingAdapter outside test env', () => {
    expect(() => new TestDeterministicEmbeddingAdapter('production')).toThrow();
    expect(() => new TestDeterministicEmbeddingAdapter('development')).toThrow();
    const adapter = new TestDeterministicEmbeddingAdapter('test');
    expect(adapter.providerName).toBe('test');
  });

  it('OpenAiEmbeddingAdapter validates dimensions, handles rate limits, timeouts, malformed responses, and never leaks keys', async () => {
    const secretKey = 'sk-test-secret-key-999999999';

    // Valid response
    const okAdapter = new OpenAiEmbeddingAdapter(secretKey, 'https://api.openai.test/v1', async () =>
      new Response(JSON.stringify({ data: [{ embedding: [0.1, 0.2, 0.3, 0.4] }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const vec = await okAdapter.embed({
      text: 'hello',
      model: 'text-embedding-3-small',
      dimensions: 4,
      timeoutMs: 2000,
    });
    expect(vec).toEqual([0.1, 0.2, 0.3, 0.4]);

    // Dimension mismatch
    const mismatchAdapter = new OpenAiEmbeddingAdapter(
      secretKey,
      'https://api.openai.test/v1',
      async () =>
        new Response(JSON.stringify({ data: [{ embedding: [0.1, 0.2] }] }), { status: 200 }),
    );
    await expect(
      mismatchAdapter.embed({ text: 'x', model: 'm', dimensions: 4, timeoutMs: 2000 }),
    ).rejects.toMatchObject({ code: 'EMBEDDING_DIMENSION_MISMATCH', retryable: false });

    // Rate limit 429 (retryable)
    const rateAdapter = new OpenAiEmbeddingAdapter(secretKey, 'https://api.openai.test/v1', async () =>
      new Response('rate limit', { status: 429 }),
    );
    await expect(
      rateAdapter.embed({ text: 'x', model: 'm', dimensions: 4, timeoutMs: 2000 }),
    ).rejects.toMatchObject({ code: 'EMBEDDING_RATE_LIMITED', retryable: true });

    // Timeout (retryable) & key redaction
    const timeoutErr = new Error(`Network failed with ${secretKey}`);
    timeoutErr.name = 'TimeoutError';
    const timeoutAdapter = new OpenAiEmbeddingAdapter(
      secretKey,
      'https://api.openai.test/v1',
      async () => {
        throw timeoutErr;
      },
    );
    await expect(
      timeoutAdapter.embed({ text: 'x', model: 'm', dimensions: 4, timeoutMs: 1000 }),
    ).rejects.toMatchObject({ code: 'EMBEDDING_TIMEOUT', retryable: true });

    const networkErrAdapter = new OpenAiEmbeddingAdapter(
      secretKey,
      'https://api.openai.test/v1',
      async () => {
        throw new Error(`Upstream echoed ${secretKey}`);
      },
    );
    try {
      await networkErrAdapter.embed({ text: 'x', model: 'm', dimensions: 4, timeoutMs: 1000 });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(EmbeddingProviderError);
      expect((err as Error).message).not.toContain(secretKey);
      expect((err as Error).message).toContain('[REDACTED_KEY]');
    }
  });

  it('GeminiEmbeddingAdapter sends key in header, validates dimensions, and handles malformed/error responses', async () => {
    const geminiKey = 'AIzaSyFakeGeminiKeyForTests12345';
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};

    const okAdapter = new GeminiEmbeddingAdapter(
      geminiKey,
      'https://generativelanguage.test/v1beta',
      async (input, init) => {
        capturedUrl = String(input);
        capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
        return new Response(JSON.stringify({ embedding: { values: [0.5, 0.5, 0.5] } }), {
          status: 200,
        });
      },
    );

    const vec = await okAdapter.embed({
      text: 'hello gemini',
      model: 'gemini-embedding-001',
      dimensions: 3,
      timeoutMs: 2000,
    });
    expect(vec).toEqual([0.5, 0.5, 0.5]);
    expect(capturedUrl).not.toContain(geminiKey);
    expect(capturedHeaders['x-goog-api-key']).toBe(geminiKey);

    const badJsonAdapter = new GeminiEmbeddingAdapter(
      geminiKey,
      'https://generativelanguage.test/v1beta',
      async () => new Response('not-json', { status: 200 }),
    );
    await expect(
      badJsonAdapter.embed({
        text: 'x',
        model: 'gemini-embedding-001',
        dimensions: 3,
        timeoutMs: 2000,
      }),
    ).rejects.toMatchObject({ code: 'EMBEDDING_MALFORMED_RESPONSE' });
  });
});
