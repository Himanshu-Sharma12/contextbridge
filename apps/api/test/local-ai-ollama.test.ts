import { describe, expect, it } from 'vitest';
import { validateEnv } from '../src/config/env';
import { OllamaEmbeddingAdapter } from '../src/modules/embeddings/providers/ollama-embedding.adapter';
import { HandoffProviderService } from '../src/modules/handoffs/handoff-provider.service';
import { LocalAiService } from '../src/modules/local-ai/local-ai.service';

const BASE_TEST_ENV = {
  NODE_ENV: 'test',
  PORT: '3001',
  DATABASE_URL: 'postgresql://contextbridge:contextbridge_dev_password@127.0.0.1:5432/contextbridge_test',
  AUTH_MODE: 'dev',
  DEV_JWT_SECRET: 'test-ollama-secret-at-least-32-characters-long',
  CORS_ORIGIN: 'http://localhost:5173',
  LOG_LEVEL: 'silent',
  OLLAMA_BASE_URL: 'http://127.0.0.1:11434',
  OLLAMA_TIMEOUT_MS: '5000',
};

describe('Step 2: Local AI (Ollama Discovery, Embeddings, Hardware Recs & Handoff)', () => {
  it('allows EMBEDDING_PROVIDER=ollama without OpenAI or Gemini keys', () => {
    const env = validateEnv({
      ...BASE_TEST_ENV,
      EMBEDDING_PROVIDER: 'ollama',
      EMBEDDING_MODEL: 'nomic-embed-text',
      EMBEDDING_DIMENSIONS: '768',
    });
    expect(env.EMBEDDING_PROVIDER).toBe('ollama');
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.GEMINI_API_KEY).toBeUndefined();
  });

  it('OllamaEmbeddingAdapter embeds via /api/embed, falls back to /api/embeddings, validates dims, and handles offline errors', async () => {
    const adapter = new OllamaEmbeddingAdapter('http://127.0.0.1:11434', async (input) => {
      expect(String(input)).toBe('http://127.0.0.1:11434/api/embed');
      return new Response(JSON.stringify({ embeddings: [[0.1, 0.2, 0.3, 0.4]] }), { status: 200 });
    });

    const vec = await adapter.embed({
      text: 'hello local ai',
      model: 'nomic-embed-text',
      dimensions: 4,
      timeoutMs: 2000,
    });
    expect(vec).toEqual([0.1, 0.2, 0.3, 0.4]);

    // 404 fallback to legacy /api/embeddings
    const fallbackAdapter = new OllamaEmbeddingAdapter('http://127.0.0.1:11434', async (input) => {
      if (String(input).endsWith('/api/embed')) {
        return new Response('not found', { status: 404 });
      }
      return new Response(JSON.stringify({ embedding: [0.5, 0.6, 0.7, 0.8] }), { status: 200 });
    });
    const fallbackVec = await fallbackAdapter.embed({
      text: 'legacy',
      model: 'nomic-embed-text',
      dimensions: 4,
      timeoutMs: 2000,
    });
    expect(fallbackVec).toEqual([0.5, 0.6, 0.7, 0.8]);

    // Dimension mismatch fails closed
    const badDimAdapter = new OllamaEmbeddingAdapter('http://127.0.0.1:11434', async () =>
      new Response(JSON.stringify({ embeddings: [[0.1, 0.2]] }), { status: 200 }),
    );
    await expect(
      badDimAdapter.embed({ text: 'x', model: 'nomic-embed-text', dimensions: 4, timeoutMs: 2000 }),
    ).rejects.toMatchObject({ code: 'EMBEDDING_DIMENSION_MISMATCH', retryable: false });

    // Unreachable daemon is marked retryable unavailable
    const offlineAdapter = new OllamaEmbeddingAdapter('http://127.0.0.1:11434', async () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:11434');
    });
    await expect(
      offlineAdapter.embed({ text: 'x', model: 'nomic-embed-text', dimensions: 4, timeoutMs: 2000 }),
    ).rejects.toMatchObject({ code: 'EMBEDDING_PROVIDER_UNAVAILABLE', retryable: true });
  });

  it('LocalAiService distinguishes local vs remote Ollama cloud models and recommends without auto-downloading', async () => {
    const env = validateEnv(BASE_TEST_ENV);
    const service = LocalAiService.createForTest(env, async (input) => {
      const url = String(input);
      if (url.endsWith('/api/version')) {
        return new Response(JSON.stringify({ version: '0.5.7' }), { status: 200 });
      }
      if (url.endsWith('/api/tags')) {
        return new Response(
          JSON.stringify({
            models: [
              {
                name: 'qwen2.5-coder:7b',
                size: 4_700_000_000,
                details: { parameter_size: '7.6B', quantization_level: 'Q4_K_M', family: 'qwen2' },
              },
              {
                name: 'nomic-embed-text:latest',
                size: 274_000_000,
                details: { parameter_size: '137M', family: 'nomic-bert' },
              },
              {
                name: 'deepseek-v3.1:671b-cloud',
                size: 0,
                remote_host: 'https://ollama.com',
                details: { family: 'deepseek' },
              },
            ],
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected URL ${url}`);
    });

    const status = await service.getStatus();
    expect(status.health.reachable).toBe(true);
    expect(status.health.version).toBe('0.5.7');
    expect(status.health.localModelsCount).toBe(2);
    expect(status.health.remoteCloudModelsCount).toBe(1);

    const cloudModel = status.models.find((m) => m.name === 'deepseek-v3.1:671b-cloud');
    expect(cloudModel?.isRemoteCloud).toBe(true);
    expect(cloudModel?.executionLocation).toBe('ollama_cloud');

    const embedModel = status.models.find((m) => m.name === 'nomic-embed-text:latest');
    expect(embedModel?.isRemoteCloud).toBe(false);
    expect(embedModel?.executionLocation).toBe('local');
    expect(embedModel?.capability).toBe('embedding');

    // Recommendations never auto-pull; unpulled models expose suggestedPullCommand
    expect(status.recommendations.length).toBeGreaterThanOrEqual(2);
    for (const rec of status.recommendations) {
      expect(rec.executionLocation).toBe('local');
      if (rec.pullRequired) {
        expect(rec.suggestedPullCommand).toMatch(/^ollama pull /);
      }
    }
  });

  it('LocalAiService reports unreachable Ollama cleanly and HandoffProviderService lists Ollama alongside optional cloud providers', async () => {
    const env = validateEnv(BASE_TEST_ENV);
    const offlineService = LocalAiService.createForTest(env, async () => {
      throw new Error('ECONNREFUSED');
    });
    const health = await offlineService.getHealth();
    expect(health.reachable).toBe(false);
    expect(health.error).toContain('unreachable');

    const handoffProviders = new HandoffProviderService(env);
    const availability = handoffProviders.getAvailability();
    expect(availability.find((p) => p.provider === 'ollama')?.configured).toBe(true);
    expect(availability.find((p) => p.provider === 'openai')?.configured).toBe(false);
    expect(availability.find((p) => p.provider === 'gemini')?.configured).toBe(false);
  });
});
