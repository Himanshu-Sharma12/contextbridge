import 'reflect-metadata';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { eq, inArray } from 'drizzle-orm';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { createAppLogger } from '../src/common/logger/pino-logger';
import { validateEnv } from '../src/config/env';
import { DrizzleService } from '../src/database/drizzle.service';
import { memories, projects, users } from '../src/database/schema';
import { getRequiredTestDatabaseUrl } from './helpers/test-db';

const TEST_DB_URL = getRequiredTestDatabaseUrl();

describe('ContextBridge MVP End-to-End Backend Workflow (Real PostgreSQL + pgvector)', () => {
  let app: INestApplication;
  let drizzleService: DrizzleService;
  let tempStorageDir = '';
  let tempRepoDir = '';

  const createdUserIds: string[] = [];
  const createdProjectIds: string[] = [];

  let userToken = '';
  let userId = '';
  let outsiderToken = '';
  let outsiderId = '';

  beforeAll(async () => {
    tempStorageDir = mkdtempSync(join(tmpdir(), 'cb-mvp-docs-'));
    tempRepoDir = mkdtempSync(join(tmpdir(), 'cb-mvp-repo-'));

    writeFileSync(
      join(tempRepoDir, 'package.json'),
      JSON.stringify({
        name: 'demo-app',
        scripts: { typecheck: 'tsc --noEmit', test: 'vitest run' },
        dependencies: { '@nestjs/core': '^10.0.0', react: '^18.0.0', 'drizzle-orm': '^0.35.0', pg: '^8.0.0' },
      }),
    );
    writeFileSync(
      join(tempRepoDir, 'README.md'),
      '# Demo App\n\n## Architecture\nModular NestJS + React + PostgreSQL app.\n',
    );
    writeFileSync(
      join(tempRepoDir, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { strict: true } }),
    );

    const env = validateEnv({
      NODE_ENV: 'test',
      PORT: '3001',
      DATABASE_URL: TEST_DB_URL,
      AUTH_MODE: 'dev',
      DEV_JWT_SECRET: 'test-mvp-e2e-secret-at-least-32-characters-long',
      CORS_ORIGIN: 'http://localhost:5173',
      LOG_LEVEL: 'silent',
      DOCUMENT_STORAGE_DIR: tempStorageDir,
      EMBEDDING_PROVIDER: 'test',
      EMBEDDING_MODEL: 'test-deterministic-v1',
      EMBEDDING_DIMENSIONS: '16',
      // Local folder scanning is deny-by-default; authorize only this test's temporary repository.
      PROJECT_SCAN_ROOTS: tempRepoDir,
    });
    const logger = createAppLogger(env);

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.register({ env, logger })],
    }).compile();

    app = moduleRef.createNestApplication();
    configureApp(app, env, logger);
    await app.init();
    drizzleService = moduleRef.get(DrizzleService);

    const reg1 = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        email: `mvp-user-${Date.now()}@contextbridge.local`,
        password: 'StrongPassword123!',
        displayName: 'Senior Demo User',
      })
      .expect(201);
    userId = reg1.body.data.user.id;
    userToken = reg1.body.data.accessToken;
    createdUserIds.push(userId);

    const reg2 = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        email: `mvp-outsider-${Date.now()}@contextbridge.local`,
        password: 'StrongPassword123!',
        displayName: 'Outsider',
      })
      .expect(201);
    outsiderId = reg2.body.data.user.id;
    outsiderToken = reg2.body.data.accessToken;
    createdUserIds.push(outsiderId);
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
    if (tempStorageDir) rmSync(tempStorageDir, { recursive: true, force: true });
    if (tempRepoDir) rmSync(tempRepoDir, { recursive: true, force: true });
  });

  it('executes the complete 9-stage ContextBridge intelligence workflow end-to-end', async () => {
    // 1. Personal Intelligence Profile + inferred observation review
    await request(app.getHttpServer())
      .put('/api/v1/personal-intelligence/profile')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        roleTitle: 'Staff Engineer',
        summary: 'Builds reliable TypeScript and PostgreSQL systems.',
        primaryLanguages: ['TypeScript', 'SQL'],
        preferredStack: ['NestJS', 'React', 'Drizzle ORM'],
        tools: ['Vitest', 'Docker'],
        confirmedInstructions: ['Always preserve existing tests and verify with typecheck.'],
        codingStyle: 'Modular, strict TypeScript with early returns.',
        communicationStyle: 'Concise and evidence-backed.',
      })
      .expect(200);

    const obsRes = await request(app.getHttpServer())
      .post('/api/v1/personal-intelligence/observations/extract')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        text: '- Always prefer parameterized SQL queries over string interpolation.\n- Use Vitest for integration testing.',
        sourceRef: 'onboarding-notes.md',
      })
      .expect(201);
    expect(obsRes.body.data.length).toBeGreaterThanOrEqual(1);
    const firstObsId = obsRes.body.data[0].id as string;
    expect(obsRes.body.data[0].status).toBe('pending_review');

    const reviewedProfile = await request(app.getHttpServer())
      .post(`/api/v1/personal-intelligence/observations/${firstObsId}/review`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ action: 'approve', addAsInstruction: true })
      .expect(200);
    expect(reviewedProfile.body.data.identity.confirmedInstructions.length).toBeGreaterThanOrEqual(2);

    // 2. Create Project & run read-only Project DNA scan
    const projRes = await request(app.getHttpServer())
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ name: 'ContextBridge Demo Project', description: 'MVP showcase project' })
      .expect(201);
    const projectId = projRes.body.data.id as string;
    createdProjectIds.push(projectId);

    const readmeBefore = readFileSync(join(tempRepoDir, 'README.md'), 'utf8');
    const dnaRes = await request(app.getHttpServer())
      .post(`/api/v1/projects/${projectId}/dna/analyze`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ mode: 'local_readonly', localPath: tempRepoDir })
      .expect(200);

    expect(readFileSync(join(tempRepoDir, 'README.md'), 'utf8')).toBe(readmeBefore);
    expect(dnaRes.body.data.technologyProfile.languages).toContain('TypeScript');
    expect(dnaRes.body.data.technologyProfile.frameworks).toContain('NestJS');
    expect(dnaRes.body.data.architecture.conventions).toContain('TypeScript strict mode enabled');

    await request(app.getHttpServer())
      .post(`/api/v1/projects/${projectId}/dna/decisions`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        title: 'Use Drizzle ORM with versioned SQL migrations',
        context: 'Need reproducible PostgreSQL + pgvector schema changes.',
        decision: 'All schema changes must go through Drizzle migrations.',
        sourceRefs: [{ filePath: 'package.json', detail: 'drizzle-orm dependency' }],
      })
      .expect(201);

    // 3. Upload document, extract pending_review candidates, approve, and retrieve
    const docRes = await request(app.getHttpServer())
      .post('/api/v1/documents')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        projectId,
        docType: 'project_doc',
        filename: 'architecture-notes.md',
        mimeType: 'text/markdown',
        contentText:
          '- Always enforce ProjectAccessService RBAC on every project endpoint.\n- Store API keys in env vars only; secret sk-proj-1234567890abcdef1234567890 must never leak.',
      })
      .expect(201);
    const docId = docRes.body.data.document.id as string;

    const extractRes = await request(app.getHttpServer())
      .post(`/api/v1/documents/${docId}/extract`)
      .set('Authorization', `Bearer ${userToken}`)
      .expect(200);
    expect(extractRes.body.data.candidatesCreated).toBeGreaterThanOrEqual(1);
    const candidateId = extractRes.body.data.candidates[0].id as string;
    expect(extractRes.body.data.candidates[0].verificationStatus).toBe('pending_review');

    // Approve candidate memory
    await request(app.getHttpServer())
      .post(`/api/v1/memories/${candidateId}/feedback`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ action: 'approve', notes: 'Verified from architecture notes' })
      .expect(200);

    const retrieveRes = await request(app.getHttpServer())
      .post('/api/v1/memories/retrieve')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ projectId, query: 'ProjectAccessService RBAC', limit: 5 })
      .expect(200);
    expect(retrieveRes.body.data.items.length).toBeGreaterThanOrEqual(1);
    expect(retrieveRes.body.data.retrievalMode).toBe('hybrid');

    // 4. Context Studio: generate, score, and review/edit
    const pkgRes = await request(app.getHttpServer())
      .post('/api/v1/context-studio/generate')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        projectId,
        taskTitle: 'Add rate limiting to public endpoints',
        queryText: 'Implement RBAC-safe rate limiting with TypeScript and NestJS',
        targetPlatform: 'claude_md',
        tokenBudget: 3000,
      })
      .expect(201);
    const pkgId = pkgRes.body.data.id as string;
    expect(pkgRes.body.data.qualityScore).toBeGreaterThan(50);
    expect(pkgRes.body.data.items.length).toBeGreaterThanOrEqual(3);

    await request(app.getHttpServer())
      .patch(`/api/v1/context-studio/packages/${pkgId}`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ compiledInstructions: `${pkgRes.body.data.compiledInstructions}\n- Edited by user before handoff.` })
      .expect(200);

    // 5. AI Handoff: honest availability + manual_copy + unconfigured openai
    const availRes = await request(app.getHttpServer())
      .get('/api/v1/handoffs/providers')
      .set('Authorization', `Bearer ${userToken}`)
      .expect(200);
    expect(availRes.body.data.find((p: { provider: string }) => p.provider === 'manual_copy').configured).toBe(true);
    expect(availRes.body.data.find((p: { provider: string }) => p.provider === 'openai').configured).toBe(false);

    const handoffRes = await request(app.getHttpServer())
      .post('/api/v1/handoffs')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        projectId,
        contextPackageId: pkgId,
        taskTitle: 'Add rate limiting to public endpoints',
        objective: 'Implement RBAC-safe rate limiting',
        provider: 'manual_copy',
        renderedPrompt: pkgRes.body.data.compiledContext,
      })
      .expect(201);
    const taskId = handoffRes.body.data.task.id as string;
    const handoffId = handoffRes.body.data.handoff.id as string;
    expect(handoffRes.body.data.handoff.deliveryStatus).toBe('prepared_for_copy');

    // Unconfigured external provider never falsely claims delivery
    const failedDispatch = await request(app.getHttpServer())
      .post('/api/v1/handoffs')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        projectId,
        taskId,
        taskTitle: 'Add rate limiting to public endpoints',
        objective: 'Implement RBAC-safe rate limiting',
        provider: 'openai',
        renderedPrompt: pkgRes.body.data.compiledContext,
      })
      .expect(201);
    expect(failedDispatch.body.data.handoff.deliveryStatus).toBe('dispatch_failed');

    // 6. Record Outcome & generate pending_review memory suggestions
    const outcomeRes = await request(app.getHttpServer())
      .post('/api/v1/outcomes')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        taskId,
        handoffId,
        outcome: 'success',
        summary: 'Implemented throttler guard with per-user keys.',
        failedApproach: 'Global IP throttling broke shared office NAT.',
        errorMessage: '429 Too Many Requests on shared IP',
        workingSolution: 'Key rate limiter by authenticated userId with IP fallback.',
        lessonsLearned: 'Always key authenticated rate limits by userId.',
        suggestMemories: true,
      })
      .expect(201);
    expect(outcomeRes.body.data.suggestedMemoryIds.length).toBe(2);

    const suggestedId = outcomeRes.body.data.suggestedMemoryIds[0] as string;
    const suggestedMem = await request(app.getHttpServer())
      .get(`/api/v1/memories/${suggestedId}`)
      .set('Authorization', `Bearer ${userToken}`)
      .expect(200);
    expect(suggestedMem.body.data.verificationStatus).toBe('pending_review');

    // Cross-user isolation
    await request(app.getHttpServer())
      .get(`/api/v1/projects/${projectId}/dna`)
      .set('Authorization', `Bearer ${outsiderToken}`)
      .expect(403);

    // Overview dashboard reflects all recorded workflow progress
    const overviewRes = await request(app.getHttpServer())
      .get('/api/v1/overview')
      .set('Authorization', `Bearer ${userToken}`)
      .expect(200);
    expect(overviewRes.body.data.profileConfigured).toBe(true);
    expect(overviewRes.body.data.projectsCount).toBeGreaterThanOrEqual(1);
    expect(overviewRes.body.data.handoffsCount).toBeGreaterThanOrEqual(2);
    expect(overviewRes.body.data.outcomesCount).toBeGreaterThanOrEqual(1);

    // Memory soft-delete & permanent delete
    await request(app.getHttpServer())
      .delete(`/api/v1/memories/${suggestedId}`)
      .set('Authorization', `Bearer ${userToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .delete(`/api/v1/memories/${suggestedId}?permanent=true`)
      .set('Authorization', `Bearer ${userToken}`)
      .expect(200);
  });
});
