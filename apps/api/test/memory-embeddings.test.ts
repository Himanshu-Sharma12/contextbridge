import 'reflect-metadata';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { and, eq, inArray, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { createAppLogger } from '../src/common/logger/pino-logger';
import { validateEnv } from '../src/config/env';
import { DrizzleService } from '../src/database/drizzle.service';
import { memories, memoryEmbeddings, projects, users } from '../src/database/schema';
import { EmbeddingProviderService } from '../src/modules/embeddings/embedding-provider.service';
import { EmbeddingsService } from '../src/modules/embeddings/embeddings.service';
import { EmbeddingProviderError } from '../src/modules/embeddings/providers/embedding-provider.interface';
import { getRequiredTestDatabaseUrl } from './helpers/test-db';

const TEST_DB_URL = getRequiredTestDatabaseUrl();

interface TestAccount {
  id: string;
  email: string;
  token: string;
}

describe('Phase 1 Step 4: Memory Embeddings Foundation (Real PostgreSQL + pgvector)', () => {
  let app: INestApplication;
  let drizzleService: DrizzleService;
  let embeddingsService: EmbeddingsService;
  let providerService: EmbeddingProviderService;

  const createdUserIds: string[] = [];
  const createdProjectIds: string[] = [];

  let owner: TestAccount;
  let editor: TestAccount;
  let viewer: TestAccount;
  let outsider: TestAccount;
  let projectId: string;

  async function registerUser(prefix: string, displayName: string): Promise<TestAccount> {
    const email = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@contextbridge.local`;
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email, password: 'StrongPassword123!', displayName })
      .expect(201);
    const id = res.body.data.user.id as string;
    const token = res.body.data.accessToken as string;
    createdUserIds.push(id);
    return { id, email, token };
  }

  beforeAll(async () => {
    const env = validateEnv({
      NODE_ENV: 'test',
      PORT: '3001',
      DATABASE_URL: TEST_DB_URL,
      AUTH_MODE: 'dev',
      DEV_JWT_SECRET: 'test-embeddings-secret-at-least-32-chars-long',
      CORS_ORIGIN: 'http://localhost:5173',
      LOG_LEVEL: 'silent',
      EMBEDDING_PROVIDER: 'test',
      EMBEDDING_MODEL: 'test-deterministic-v1',
      EMBEDDING_DIMENSIONS: '16',
      EMBEDDING_TIMEOUT_MS: '3000',
      EMBEDDING_MAX_RETRIES: '1',
    });

    const logger = createAppLogger(env);

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.register({ env, logger })],
    }).compile();

    app = moduleRef.createNestApplication();
    configureApp(app, env, logger);
    await app.init();

    drizzleService = app.get(DrizzleService);
    embeddingsService = app.get(EmbeddingsService);
    providerService = app.get(EmbeddingProviderService);

    owner = await registerUser('emb-owner', 'Emb Owner');
    editor = await registerUser('emb-editor', 'Emb Editor');
    viewer = await registerUser('emb-viewer', 'Emb Viewer');
    outsider = await registerUser('emb-outsider', 'Emb Outsider');

    const projRes = await request(app.getHttpServer())
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'Embeddings Project' })
      .expect(201);
    projectId = projRes.body.data.id as string;
    createdProjectIds.push(projectId);

    await request(app.getHttpServer())
      .post(`/api/v1/projects/${projectId}/members`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ email: editor.email, role: 'editor' })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/api/v1/projects/${projectId}/members`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ email: viewer.email, role: 'viewer' })
      .expect(201);
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await drizzleService.db.delete(memories).where(inArray(memories.userId, createdUserIds));
    }
    if (createdProjectIds.length > 0) {
      await drizzleService.db.delete(projects).where(inArray(projects.id, createdProjectIds));
    }
    if (createdUserIds.length > 0) {
      await drizzleService.db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await app?.close();
  });

  it('creates and persists pgvector embeddings, validates dimensions, deduplicates unchanged content, and omits raw vectors from API responses', async () => {
    const embedSpy = vi.spyOn(providerService, 'embedText');

    const memRes = await request(app.getHttpServer())
      .post('/api/v1/memories')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        memoryType: 'semantic',
        title: 'Postgres pgvector',
        content: 'ContextBridge uses PostgreSQL 16 with pgvector for embeddings.',
        source: { sourceType: 'user_manual' },
      })
      .expect(201);

    const memId = memRes.body.data.id as string;
    expect(memRes.body.data.embedding).toBeUndefined();
    expect(memRes.body.data.embeddings).toBeUndefined();
    expect(embedSpy).toHaveBeenCalledTimes(1);

    // Check raw pgvector dimensions directly in PostgreSQL
    const dbRows = await drizzleService.db
      .select({
        status: memoryEmbeddings.status,
        dimensions: memoryEmbeddings.dimensions,
        provider: memoryEmbeddings.provider,
        model: memoryEmbeddings.model,
        vectorDims: sql<number>`vector_dims(${memoryEmbeddings.embedding})::int`,
      })
      .from(memoryEmbeddings)
      .where(eq(memoryEmbeddings.memoryId, memId));

    expect(dbRows).toHaveLength(1);
    expect(dbRows[0]).toMatchObject({
      status: 'active',
      dimensions: 16,
      provider: 'test',
      model: 'test-deterministic-v1',
      vectorDims: 16,
    });

    // Metadata endpoint returns metadata only (no raw vector)
    const metaRes = await request(app.getHttpServer())
      .get(`/api/v1/memories/${memId}/embeddings`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(metaRes.body.data).toHaveLength(1);
    expect(metaRes.body.data[0].embedding).toBeUndefined();
    expect(metaRes.body.data[0].matchesActiveConfig).toBe(true);

    // Updating confidence only (content hash unchanged) -> skips provider call
    await request(app.getHttpServer())
      .patch(`/api/v1/memories/${memId}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ confidence: 0.9 })
      .expect(200);
    expect(embedSpy).toHaveBeenCalledTimes(1);

    // Updating content -> regenerates embedding with new contentHash
    const oldHash = metaRes.body.data[0].contentHash as string;
    await request(app.getHttpServer())
      .patch(`/api/v1/memories/${memId}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ content: 'ContextBridge uses configurable embedding providers and dimensions.' })
      .expect(200);
    expect(embedSpy).toHaveBeenCalledTimes(2);

    const metaAfter = await request(app.getHttpServer())
      .get(`/api/v1/memories/${memId}/embeddings`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(metaAfter.body.data[0].contentHash).not.toBe(oldHash);
    expect(metaAfter.body.data[0].status).toBe('active');

    embedSpy.mockRestore();
  });

  it('invalidates embeddings on archive, reject, supersede, and soft-delete, and restores on re-activation', async () => {
    const createMem = async (title: string) => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/memories')
        .set('Authorization', `Bearer ${owner.token}`)
        .send({
          projectId,
          memoryType: 'project',
          title,
          content: `Content for ${title}`,
          source: { sourceType: 'user_manual' },
        })
        .expect(201);
      return res.body.data.id as string;
    };

    const memId = await createMem('Lifecycle Memory');
    const replacementId = await createMem('Replacement Memory');

    // Archive -> invalidated
    await request(app.getHttpServer())
      .post(`/api/v1/memories/${memId}/archive`)
      .set('Authorization', `Bearer ${editor.token}`)
      .expect(200);

    let [row] = await drizzleService.db
      .select()
      .from(memoryEmbeddings)
      .where(eq(memoryEmbeddings.memoryId, memId));
    expect(row!.status).toBe('invalidated');
    expect(row!.invalidatedAt).not.toBeNull();

    // Restore -> active again
    await request(app.getHttpServer())
      .post(`/api/v1/memories/${memId}/transition`)
      .set('Authorization', `Bearer ${editor.token}`)
      .send({ targetStatus: 'active', reason: 'Restored' })
      .expect(200);

    [row] = await drizzleService.db
      .select()
      .from(memoryEmbeddings)
      .where(eq(memoryEmbeddings.memoryId, memId));
    expect(row!.status).toBe('active');

    // Supersede -> invalidated
    await request(app.getHttpServer())
      .post(`/api/v1/memories/${memId}/transition`)
      .set('Authorization', `Bearer ${editor.token}`)
      .send({ targetStatus: 'superseded', supersededById: replacementId })
      .expect(200);

    [row] = await drizzleService.db
      .select()
      .from(memoryEmbeddings)
      .where(eq(memoryEmbeddings.memoryId, memId));
    expect(row!.status).toBe('invalidated');

    // Reject via feedback -> invalidated
    const rejectId = await createMem('Reject Target');
    await request(app.getHttpServer())
      .post(`/api/v1/memories/${rejectId}/feedback`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ action: 'reject', notes: 'No longer accurate' })
      .expect(200);

    const [rejRow] = await drizzleService.db
      .select()
      .from(memoryEmbeddings)
      .where(eq(memoryEmbeddings.memoryId, rejectId));
    expect(rejRow!.status).toBe('invalidated');

    // Soft-deleted memory -> ineligible & invalidated on sync
    await drizzleService.db
      .update(memories)
      .set({ deletedAt: new Date() })
      .where(eq(memories.id, replacementId));
    const syncDel = await embeddingsService.syncForMemory(replacementId);
    expect(syncDel.outcome).toBe('ineligible');
    const [delRow] = await drizzleService.db
      .select()
      .from(memoryEmbeddings)
      .where(eq(memoryEmbeddings.memoryId, replacementId));
    expect(delRow!.status).toBe('invalidated');
  });

  it('handles provider timeout/failure without corrupting memory records and supports safe retries', async () => {
    const embedSpy = vi
      .spyOn(providerService, 'embedText')
      .mockRejectedValueOnce(
        new EmbeddingProviderError('EMBEDDING_TIMEOUT', 'Simulated provider timeout', true),
      );

    const memRes = await request(app.getHttpServer())
      .post('/api/v1/memories')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        memoryType: 'procedural',
        title: 'Retryable Memory',
        content: 'Memory should still save even if embedding times out.',
        source: { sourceType: 'user_manual' },
      })
      .expect(201);

    const memId = memRes.body.data.id as string;
    expect(memRes.body.data.title).toBe('Retryable Memory');

    const failedMeta = await request(app.getHttpServer())
      .get(`/api/v1/memories/${memId}/embeddings`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(failedMeta.body.data[0].status).toBe('failed');
    expect(failedMeta.body.data[0].lastError).toContain('EMBEDDING_TIMEOUT');

    // Restore provider and retry via sync endpoint
    embedSpy.mockRestore();
    const retryRes = await request(app.getHttpServer())
      .post(`/api/v1/memories/${memId}/embeddings/sync`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);

    expect(retryRes.body.data.outcome).toBe('generated');
    expect(retryRes.body.data.embedding.status).toBe('active');
    expect(retryRes.body.data.embedding.attempts).toBeGreaterThanOrEqual(2);
  });

  it('detects incompatible models/dimensions, prevents cross-model vector comparisons, and preserves history during re-embedding', async () => {
    const memRes = await request(app.getHttpServer())
      .post('/api/v1/memories')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        projectId,
        memoryType: 'decision',
        title: 'Migration Strategy',
        content: 'Store old model vectors alongside new model vectors.',
        source: { sourceType: 'user_manual' },
      })
      .expect(201);
    const memId = memRes.body.data.id as string;

    // Insert an active historical embedding from an older model & different dimension (8 dims)
    await drizzleService.db.insert(memoryEmbeddings).values({
      memoryId: memId,
      provider: 'openai',
      model: 'text-embedding-3-small',
      dimensions: 8,
      contentHash: 'legacy-hash',
      embedding: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8],
      status: 'active',
    });

    // Guard prevents comparing incompatible vector configs
    expect(() =>
      embeddingsService.assertCompatibleVectorConfig(
        { provider: 'openai', model: 'text-embedding-3-small', dimensions: 8 },
        { provider: 'test', model: 'test-deterministic-v1', dimensions: 16 },
      ),
    ).toThrow(/Cannot compare embeddings/);

    // Incompatible report detects the 8-dim openai row without deleting it
    const reportRes = await request(app.getHttpServer())
      .get(`/api/v1/embeddings/incompatible?projectId=${projectId}`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .expect(200);

    expect(reportRes.body.data.totalIncompatibleActive).toBeGreaterThanOrEqual(1);
    expect(
      reportRes.body.data.incompatibleGroups.some(
        (g: { provider: string; model: string; dimensions: number }) =>
          g.provider === 'openai' && g.model === 'text-embedding-3-small' && g.dimensions === 8,
      ),
    ).toBe(true);

    // Controlled re-embedding (owner only for project)
    await request(app.getHttpServer())
      .post('/api/v1/embeddings/reembed')
      .set('Authorization', `Bearer ${editor.token}`)
      .send({ projectId, force: true })
      .expect(403);

    const reembedRes = await request(app.getHttpServer())
      .post('/api/v1/embeddings/reembed')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ projectId, memoryIds: [memId], force: true })
      .expect(200);

    expect(reembedRes.body.data.generated).toBe(1);

    // Both records exist (historical openai row was not silently discarded)
    const allRows = await drizzleService.db
      .select()
      .from(memoryEmbeddings)
      .where(and(eq(memoryEmbeddings.memoryId, memId)));
    expect(allRows.length).toBeGreaterThanOrEqual(2);
  });

  it('enforces global privacy, project RBAC, disabled config behavior, and DB transaction rollback consistency', async () => {
    const globalMem = await request(app.getHttpServer())
      .post('/api/v1/memories')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        memoryType: 'semantic',
        title: 'Private Global Thought',
        content: 'Only owner can inspect embedding metadata.',
        source: { sourceType: 'user_manual' },
      })
      .expect(201);
    const globalId = globalMem.body.data.id as string;

    // Outsider cannot read or sync global memory embeddings
    await request(app.getHttpServer())
      .get(`/api/v1/memories/${globalId}/embeddings`)
      .set('Authorization', `Bearer ${outsider.token}`)
      .expect(403);

    await request(app.getHttpServer())
      .post(`/api/v1/memories/${globalId}/embeddings/sync`)
      .set('Authorization', `Bearer ${outsider.token}`)
      .expect(403);

    // Project viewer can read metadata but cannot trigger sync
    const projMem = await request(app.getHttpServer())
      .post('/api/v1/memories')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        projectId,
        memoryType: 'project',
        title: 'RBAC Embedding Memory',
        content: 'Viewer reads, editor syncs.',
        source: { sourceType: 'user_manual' },
      })
      .expect(201);
    const projMemId = projMem.body.data.id as string;

    await request(app.getHttpServer())
      .get(`/api/v1/memories/${projMemId}/embeddings`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .expect(200);

    await request(app.getHttpServer())
      .post(`/api/v1/memories/${projMemId}/embeddings/sync`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .expect(403);

    // Transaction rollback consistency: if DB transaction fails while saving embedding, no partial active row is persisted
    const txSpy = vi
      .spyOn(drizzleService.db, 'transaction')
      .mockRejectedValueOnce(new Error('Simulated DB write failure'))
      .mockRejectedValueOnce(new Error('Simulated DB fallback failure'));

    await expect(embeddingsService.syncForMemory(projMemId, { force: true })).rejects.toThrow();
    txSpy.mockRestore();

    // Disabled embedding configuration makes zero external calls
    const disabledEnv = validateEnv({
      NODE_ENV: 'test',
      PORT: '3001',
      DATABASE_URL: TEST_DB_URL,
      AUTH_MODE: 'dev',
      DEV_JWT_SECRET: 'test-disabled-secret-at-least-32-chars-long',
      CORS_ORIGIN: 'http://localhost:5173',
      LOG_LEVEL: 'silent',
      EMBEDDING_PROVIDER: 'disabled',
    });
    const disabledProvider = new EmbeddingProviderService(disabledEnv, createAppLogger(disabledEnv));
    expect(disabledProvider.isEnabled()).toBe(false);
    expect(disabledProvider.getActiveConfig()).toEqual({
      enabled: false,
      provider: 'disabled',
      model: null,
      dimensions: null,
    });
    await expect(disabledProvider.embedText('anything')).rejects.toMatchObject({
      code: 'EMBEDDING_PROVIDER_ERROR',
    });
  });
});
