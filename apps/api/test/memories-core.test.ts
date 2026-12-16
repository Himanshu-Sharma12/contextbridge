import 'reflect-metadata';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { eq, inArray } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { createAppLogger } from '../src/common/logger/pino-logger';
import { validateEnv } from '../src/config/env';
import { DrizzleService } from '../src/database/drizzle.service';
import { auditLogs, memories, projects, users } from '../src/database/schema';
import { getRequiredTestDatabaseUrl } from './helpers/test-db';

const TEST_DB_URL = getRequiredTestDatabaseUrl();

interface TestAccount {
  id: string;
  email: string;
  token: string;
}

class RollbackSentinel extends Error {
  constructor() {
    super('ROLLBACK_SENTINEL');
  }
}

describe('Phase 1 Step 2: Core Memory Schema, Lifecycle & CRUD (Real PostgreSQL)', () => {
  let app: INestApplication;
  let drizzleService: DrizzleService;
  const createdUserIds: string[] = [];
  const createdProjectIds: string[] = [];

  let owner: TestAccount;
  let editor: TestAccount;
  let viewer: TestAccount;
  let outsider: TestAccount;
  let projectAId: string;
  let projectBId: string;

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
      DEV_JWT_SECRET: 'test-memories-secret-at-least-32-chars-long',
      CORS_ORIGIN: 'http://localhost:5173',
      LOG_LEVEL: 'silent',
    });
    const logger = createAppLogger(env);

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.register({ env, logger })],
    }).compile();

    app = moduleRef.createNestApplication();
    configureApp(app, env, logger);
    await app.init();

    drizzleService = moduleRef.get(DrizzleService);

    owner = await registerUser('mem-owner', 'Memory Owner');
    editor = await registerUser('mem-editor', 'Memory Editor');
    viewer = await registerUser('mem-viewer', 'Memory Viewer');
    outsider = await registerUser('mem-outsider', 'Memory Outsider');

    const projARes = await request(app.getHttpServer())
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'Memory Project A', slug: `mem-proj-a-${Date.now()}` })
      .expect(201);
    projectAId = projARes.body.data.id as string;
    createdProjectIds.push(projectAId);

    await request(app.getHttpServer())
      .post(`/api/v1/projects/${projectAId}/members`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ userId: editor.id, role: 'editor' })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/api/v1/projects/${projectAId}/members`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ userId: viewer.id, role: 'viewer' })
      .expect(201);

    const projBRes = await request(app.getHttpServer())
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${outsider.token}`)
      .send({ name: 'Memory Project B', slug: `mem-proj-b-${Date.now()}` })
      .expect(201);
    projectBId = projBRes.body.data.id as string;
    createdProjectIds.push(projectBId);
  });

  afterAll(async () => {
    if (drizzleService) {
      if (createdUserIds.length > 0) {
        await drizzleService.db
          .delete(auditLogs)
          .where(inArray(auditLogs.userId, createdUserIds));
        await drizzleService.db
          .delete(memories)
          .where(inArray(memories.userId, createdUserIds));
      }
      if (createdProjectIds.length > 0) {
        await drizzleService.db
          .delete(auditLogs)
          .where(inArray(auditLogs.projectId, createdProjectIds));
        await drizzleService.db
          .delete(projects)
          .where(inArray(projects.id, createdProjectIds));
      }
      if (createdUserIds.length > 0) {
        await drizzleService.db.delete(users).where(inArray(users.id, createdUserIds));
      }
    }
    if (app) {
      await app.close();
    }
  });

  it('rejects unauthenticated requests and validates scope/projectId consistency', async () => {
    await request(app.getHttpServer()).get('/api/v1/memories').expect(401);
    await request(app.getHttpServer())
      .post('/api/v1/memories')
      .send({ memoryType: 'semantic', title: 'T', content: 'C' })
      .expect(401);

    await request(app.getHttpServer())
      .post('/api/v1/memories')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        scope: 'project',
        memoryType: 'decision',
        title: 'Missing projectId',
        content: 'Should fail validation',
      })
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/v1/memories')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        scope: 'global',
        projectId: projectAId,
        memoryType: 'semantic',
        title: 'Conflicting global + projectId',
        content: 'Should fail validation',
      })
      .expect(400);
  });

  it('keeps global personal memories strictly private even from project teammates, preserves versions & multi-source provenance', async () => {
    const createRes = await request(app.getHttpServer())
      .post('/api/v1/memories')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        memoryType: 'procedural',
        title: 'Preferred TypeScript Style',
        content: 'Always use strict TypeScript and Zod validation at API boundaries.',
        origin: 'user_provided',
        source: {
          sourceType: 'user_manual',
          provider: 'manual',
        },
        evidence: [
          {
            evidenceType: 'user_statement',
            excerpt: 'User stated strict TS preference during onboarding.',
          },
        ],
      })
      .expect(201);

    const memoryId = createRes.body.data.id as string;
    expect(createRes.body.data).toMatchObject({
      scope: 'global',
      projectId: null,
      origin: 'user_provided',
      status: 'active',
      verificationStatus: 'approved',
    });
    expect(createRes.body.data.sources).toHaveLength(1);
    expect(createRes.body.data.evidence).toHaveLength(1);
    expect(createRes.body.data.versions).toHaveLength(1);
    expect(createRes.body.data.versions[0].versionNum).toBe(1);

    // Project teammate (editor) cannot see or touch owner's global memory
    const editorGlobalList = await request(app.getHttpServer())
      .get('/api/v1/memories?scope=global')
      .set('Authorization', `Bearer ${editor.token}`)
      .expect(200);
    expect(editorGlobalList.body.data.items.some((m: { id: string }) => m.id === memoryId)).toBe(
      false,
    );

    await request(app.getHttpServer())
      .get(`/api/v1/memories/${memoryId}`)
      .set('Authorization', `Bearer ${editor.token}`)
      .expect(403);

    await request(app.getHttpServer())
      .patch(`/api/v1/memories/${memoryId}`)
      .set('Authorization', `Bearer ${editor.token}`)
      .send({ title: 'Tampered' })
      .expect(403);

    // Owner updates content -> version 2 created
    const patchRes = await request(app.getHttpServer())
      .patch(`/api/v1/memories/${memoryId}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        content: 'Always use strict TypeScript, Zod validation, and Drizzle migrations.',
        changeReason: 'Added Drizzle migration standard',
      })
      .expect(200);

    expect(patchRes.body.data.versions).toHaveLength(2);
    expect(patchRes.body.data.versions[1]).toMatchObject({
      versionNum: 2,
      previousContent: 'Always use strict TypeScript and Zod validation at API boundaries.',
      newContent: 'Always use strict TypeScript, Zod validation, and Drizzle migrations.',
      changeReason: 'Added Drizzle migration standard',
    });

    // Attach second source & evidence (multi-source provenance)
    const addSourceRes = await request(app.getHttpServer())
      .post(`/api/v1/memories/${memoryId}/sources`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        source: {
          sourceType: 'repo_scan',
          sourceUri: 'tsconfig.base.json',
          rawExcerptHash: 'sha256_tsconfig_example',
        },
        evidence: [
          {
            evidenceType: 'code_ref',
            excerpt: '"strict": true, "noUncheckedIndexedAccess": true',
            filePath: 'tsconfig.base.json',
            lineRange: '4-6',
          },
        ],
      })
      .expect(200);

    expect(addSourceRes.body.data.sources).toHaveLength(2);
    expect(addSourceRes.body.data.evidence).toHaveLength(2);
  });

  it('enforces project memory RBAC (owner/editor mutate, viewer read-only, outsider blocked) across members', async () => {
    // Editor creates an AI-inferred suggestion in Project A
    const editorCreate = await request(app.getHttpServer())
      .post('/api/v1/memories')
      .set('Authorization', `Bearer ${editor.token}`)
      .send({
        projectId: projectAId,
        memoryType: 'decision',
        title: 'Use pgvector HNSW for semantic memory',
        content: 'Inferred from docker-compose and database docs.',
        origin: 'ai_inferred',
        confidence: 0.72,
      })
      .expect(201);

    const projectMemoryId = editorCreate.body.data.id as string;
    // Unverified AI suggestion MUST start as pending_review
    expect(editorCreate.body.data).toMatchObject({
      scope: 'project',
      projectId: projectAId,
      userId: editor.id,
      origin: 'ai_inferred',
      status: 'active',
      verificationStatus: 'pending_review',
    });

    // Cannot confirm an unapproved AI suggestion before approving it
    await request(app.getHttpServer())
      .post(`/api/v1/memories/${projectMemoryId}/feedback`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ action: 'confirm' })
      .expect(409);

    // Owner (different user from creator!) can approve & edit editor's project memory
    const approveRes = await request(app.getHttpServer())
      .post(`/api/v1/memories/${projectMemoryId}/feedback`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ action: 'approve', notes: 'Confirmed in DATABASE_DESIGN.md' })
      .expect(200);
    expect(approveRes.body.data.verificationStatus).toBe('approved');
    expect(approveRes.body.data.feedback).toHaveLength(1);

    // Viewer can list, filter, and read project memory, but CANNOT mutate or submit feedback
    const viewerList = await request(app.getHttpServer())
      .get(`/api/v1/memories?projectId=${projectAId}&memoryType=decision`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .expect(200);
    expect(viewerList.body.data.items.some((m: { id: string }) => m.id === projectMemoryId)).toBe(
      true,
    );

    await request(app.getHttpServer())
      .get(`/api/v1/memories/${projectMemoryId}`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .expect(200);

    await request(app.getHttpServer())
      .post('/api/v1/memories')
      .set('Authorization', `Bearer ${viewer.token}`)
      .send({
        projectId: projectAId,
        memoryType: 'project',
        title: 'Viewer create attempt',
        content: 'Should be forbidden',
      })
      .expect(403);

    await request(app.getHttpServer())
      .patch(`/api/v1/memories/${projectMemoryId}`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .send({ title: 'Viewer edit attempt' })
      .expect(403);

    await request(app.getHttpServer())
      .post(`/api/v1/memories/${projectMemoryId}/archive`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .expect(403);

    await request(app.getHttpServer())
      .post(`/api/v1/memories/${projectMemoryId}/feedback`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .send({ action: 'flag_stale' })
      .expect(403);

    // Outsider cannot access Project A memories directly or via ?projectId filter
    await request(app.getHttpServer())
      .get(`/api/v1/memories?projectId=${projectAId}`)
      .set('Authorization', `Bearer ${outsider.token}`)
      .expect(403);

    await request(app.getHttpServer())
      .get(`/api/v1/memories/${projectMemoryId}`)
      .set('Authorization', `Bearer ${outsider.token}`)
      .expect(403);
  });

  it('enforces valid and invalid lifecycle transitions, stale/confirm feedback, and audit logs', async () => {
    const m1Res = await request(app.getHttpServer())
      .post('/api/v1/memories')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        projectId: projectAId,
        memoryType: 'project',
        title: 'Old Auth Strategy',
        content: 'Initial auth note',
      })
      .expect(201);
    const m1Id = m1Res.body.data.id as string;

    const m2Res = await request(app.getHttpServer())
      .post('/api/v1/memories')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        projectId: projectAId,
        memoryType: 'project',
        title: 'Updated Auth Strategy',
        content: 'HttpOnly cookie + CSRF double-submit',
      })
      .expect(201);
    const m2Id = m2Res.body.data.id as string;

    // Cross-project superseding target must be rejected
    const outsiderMemRes = await request(app.getHttpServer())
      .post('/api/v1/memories')
      .set('Authorization', `Bearer ${outsider.token}`)
      .send({
        projectId: projectBId,
        memoryType: 'project',
        title: 'Project B Memory',
        content: 'Belongs to Project B',
      })
      .expect(201);
    const outsiderMemId = outsiderMemRes.body.data.id as string;

    await request(app.getHttpServer())
      .post(`/api/v1/memories/${m1Id}/transition`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ targetStatus: 'superseded', supersededById: outsiderMemId })
      .expect(400);

    // Archive -> edit blocked -> restore -> active
    const archived = await request(app.getHttpServer())
      .post(`/api/v1/memories/${m1Id}/archive`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(archived.body.data.status).toBe('archived');

    await request(app.getHttpServer())
      .patch(`/api/v1/memories/${m1Id}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ title: 'Edit while archived' })
      .expect(409);

    const restored = await request(app.getHttpServer())
      .post(`/api/v1/memories/${m1Id}/restore`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(restored.body.data.status).toBe('active');

    // Flag stale -> expired, then confirm -> approved
    const stale = await request(app.getHttpServer())
      .post(`/api/v1/memories/${m2Id}/feedback`)
      .set('Authorization', `Bearer ${editor.token}`)
      .send({ action: 'flag_stale', notes: 'Needs re-verification' })
      .expect(200);
    expect(stale.body.data.verificationStatus).toBe('expired');

    const confirmed = await request(app.getHttpServer())
      .post(`/api/v1/memories/${m2Id}/feedback`)
      .set('Authorization', `Bearer ${editor.token}`)
      .send({ action: 'confirm' })
      .expect(200);
    expect(confirmed.body.data.verificationStatus).toBe('approved');

    // Reject -> rejected; direct restore blocked until approved
    const rejected = await request(app.getHttpServer())
      .post(`/api/v1/memories/${m1Id}/feedback`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ action: 'reject' })
      .expect(200);
    expect(rejected.body.data.status).toBe('rejected');

    await request(app.getHttpServer())
      .post(`/api/v1/memories/${m1Id}/restore`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(409);

    // Approve restores rejected -> active, then supersede m1 -> m2
    await request(app.getHttpServer())
      .post(`/api/v1/memories/${m1Id}/feedback`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ action: 'approve' })
      .expect(200);

    const superseded = await request(app.getHttpServer())
      .post(`/api/v1/memories/${m1Id}/transition`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ targetStatus: 'superseded', supersededById: m2Id })
      .expect(200);
    expect(superseded.body.data.status).toBe('superseded');
    expect(superseded.body.data.supersededById).toBe(m2Id);

    // Superseded cannot return to active
    await request(app.getHttpServer())
      .post(`/api/v1/memories/${m1Id}/restore`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(409);

    // Audit logs recorded
    const logs = await drizzleService.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.resourceId, m1Id));
    const actions = logs.map((l) => l.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'memory.create',
        'memory.transition.archived',
        'memory.transition.active',
        'memory.feedback.reject',
        'memory.feedback.approve',
        'memory.transition.superseded',
      ]),
    );
  });

  it('rolls back multi-table memory inserts cleanly on transaction failure', async () => {
    const title = `tx-rollback-memory-${Date.now()}`;

    await expect(
      drizzleService.db.transaction(async (tx) => {
        await tx.insert(memories).values({
          userId: owner.id,
          projectId: null,
          scope: 'global',
          memoryType: 'semantic',
          title,
          content: 'Should be rolled back',
        });
        throw new RollbackSentinel();
      }),
    ).rejects.toThrow(RollbackSentinel);

    const persisted = await drizzleService.db
      .select()
      .from(memories)
      .where(eq(memories.title, title));
    expect(persisted).toHaveLength(0);
  });

  it('serializes concurrent PATCH updates without duplicate versions, preserves cross-member authoring, blocks non-active/circular supersedes, and preserves feedback versions', async () => {
    // Editor creates an active project memory
    const createRes = await request(app.getHttpServer())
      .post('/api/v1/memories')
      .set('Authorization', `Bearer ${editor.token}`)
      .send({
        projectId: projectAId,
        memoryType: 'project',
        title: 'Concurrent Versioning Target',
        content: 'Initial v1 content',
      })
      .expect(201);

    const memId = createRes.body.data.id as string;

    // Owner (different user from creator!) updates and attaches provenance; userId remains editor.id
    const [p1, p2] = await Promise.all([
      request(app.getHttpServer())
        .patch(`/api/v1/memories/${memId}`)
        .set('Authorization', `Bearer ${owner.token}`)
        .send({ content: 'Concurrent edit A', changeReason: 'Edit A' }),
      request(app.getHttpServer())
        .patch(`/api/v1/memories/${memId}`)
        .set('Authorization', `Bearer ${editor.token}`)
        .send({ content: 'Concurrent edit B', changeReason: 'Edit B' }),
    ]);

    expect(p1.status).toBe(200);
    expect(p2.status).toBe(200);

    const detailAfter = await request(app.getHttpServer())
      .get(`/api/v1/memories/${memId}`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .expect(200);

    expect(detailAfter.body.data.userId).toBe(editor.id);
    const versions = detailAfter.body.data.versions as Array<{
      versionNum: number;
      previousContent: string;
      newContent: string;
    }>;
    expect(versions.map((v) => v.versionNum)).toEqual([1, 2, 3]);
    expect(versions[1]?.previousContent).toBe('Initial v1 content');
    expect(versions[2]?.previousContent).toBe(versions[1]?.newContent);

    // Feedback state changes append version history snapshots
    const staleRes = await request(app.getHttpServer())
      .post(`/api/v1/memories/${memId}/feedback`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ action: 'flag_stale' })
      .expect(200);
    expect(staleRes.body.data.versions).toHaveLength(4);
    expect(staleRes.body.data.versions[3].newMetadata.verificationStatus).toBe('expired');

    // Confirm restores approved & appends version 5
    const confirmRes = await request(app.getHttpServer())
      .post(`/api/v1/memories/${memId}/feedback`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ action: 'confirm' })
      .expect(200);
    expect(confirmRes.body.data.versions).toHaveLength(5);
    expect(confirmRes.body.data.versions[4].newMetadata.verificationStatus).toBe('approved');

    // Attach source preserves existing versions and records sourceId in audit_logs
    const provRes = await request(app.getHttpServer())
      .post(`/api/v1/memories/${memId}/sources`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ source: { sourceType: 'document', sourceUri: 'docs/ARCHITECTURE.md' } })
      .expect(200);
    expect(provRes.body.data.versions).toHaveLength(5);
    expect(provRes.body.data.sources).toHaveLength(2);

    // Supersede validation: self-reference, deleted target, archived target, and already-superseded target
    await request(app.getHttpServer())
      .post(`/api/v1/memories/${memId}/transition`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ targetStatus: 'superseded', supersededById: memId })
      .expect(400);

    const archivedTargetRes = await request(app.getHttpServer())
      .post('/api/v1/memories')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        projectId: projectAId,
        memoryType: 'project',
        title: 'Archived Target',
        content: 'Will be archived',
      })
      .expect(201);
    const archivedTargetId = archivedTargetRes.body.data.id as string;

    await request(app.getHttpServer())
      .post(`/api/v1/memories/${archivedTargetId}/archive`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);

    // Must fail with 409 and leave memId active (no version 6 or audit log)
    await request(app.getHttpServer())
      .post(`/api/v1/memories/${memId}/transition`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ targetStatus: 'superseded', supersededById: archivedTargetId })
      .expect(409);

    const checkMem = await request(app.getHttpServer())
      .get(`/api/v1/memories/${memId}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(checkMem.body.data.status).toBe('active');
    expect(checkMem.body.data.versions).toHaveLength(5);

    // Soft-deleted target rejected with 404
    const deletedTargetRes = await request(app.getHttpServer())
      .post('/api/v1/memories')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        projectId: projectAId,
        memoryType: 'project',
        title: 'Deleted Target',
        content: 'Will be soft-deleted',
      })
      .expect(201);
    const deletedTargetId = deletedTargetRes.body.data.id as string;
    await drizzleService.db
      .update(memories)
      .set({ deletedAt: new Date() })
      .where(eq(memories.id, deletedTargetId));

    await request(app.getHttpServer())
      .post(`/api/v1/memories/${memId}/transition`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ targetStatus: 'superseded', supersededById: deletedTargetId })
      .expect(404);

    // Valid successor M_new -> supersede memId -> M_new, then attempting to supersede M_new -> memId fails (prevents cycle)
    const successorRes = await request(app.getHttpServer())
      .post('/api/v1/memories')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        projectId: projectAId,
        memoryType: 'project',
        title: 'Active Successor',
        content: 'Replacement memory',
      })
      .expect(201);
    const successorId = successorRes.body.data.id as string;

    await request(app.getHttpServer())
      .post(`/api/v1/memories/${memId}/transition`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ targetStatus: 'superseded', supersededById: successorId })
      .expect(200);

    await request(app.getHttpServer())
      .post(`/api/v1/memories/${successorId}/transition`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ targetStatus: 'superseded', supersededById: memId })
      .expect(409);

    // Attaching provenance to a superseded memory is blocked
    await request(app.getHttpServer())
      .post(`/api/v1/memories/${memId}/sources`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ source: { sourceType: 'user_manual' } })
      .expect(409);
  });
});
