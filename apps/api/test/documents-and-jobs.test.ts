import 'reflect-metadata';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { eq, inArray, sql } from 'drizzle-orm';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MAX_DOCUMENT_SIZE_BYTES } from '@contextbridge/shared-types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { createAppLogger } from '../src/common/logger/pino-logger';
import { validateEnv } from '../src/config/env';
import { DrizzleService } from '../src/database/drizzle.service';
import {
  auditLogs,
  documentProcessingJobs,
  documentVersions,
  documents,
  memories,
  pendingFileDeletions,
  projects,
  users,
} from '../src/database/schema';
import { DocumentJobsService } from '../src/modules/documents/document-jobs.service';
import { DocumentsService } from '../src/modules/documents/documents.service';
import { LocalDocumentStorageAdapter } from '../src/modules/documents/storage/local-storage.adapter';
import { getRequiredTestDatabaseUrl } from './helpers/test-db';

const TEST_DB_URL = getRequiredTestDatabaseUrl();

interface TestAccount {
  id: string;
  email: string;
  token: string;
}

describe('Phase 1 Step 3: Document Management, Storage Security & Processing Jobs (Real PostgreSQL)', () => {
  let app: INestApplication;
  let drizzleService: DrizzleService;
  let jobsService: DocumentJobsService;
  let documentsService: DocumentsService;
  let storageAdapter: LocalDocumentStorageAdapter;
  let tempStorageDir = '';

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
    tempStorageDir = mkdtempSync(join(tmpdir(), 'cb-doc-storage-'));

    const env = validateEnv({
      NODE_ENV: 'test',
      PORT: '3001',
      DATABASE_URL: TEST_DB_URL,
      AUTH_MODE: 'dev',
      DEV_JWT_SECRET: 'test-documents-secret-at-least-32-chars-long',
      CORS_ORIGIN: 'http://localhost:5173',
      LOG_LEVEL: 'silent',
      DOCUMENT_STORAGE_DIR: tempStorageDir,
    });
    const logger = createAppLogger(env);

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.register({ env, logger })],
    }).compile();

    app = moduleRef.createNestApplication();
    configureApp(app, env, logger);
    await app.init();

    drizzleService = moduleRef.get(DrizzleService);
    jobsService = moduleRef.get(DocumentJobsService);
    documentsService = moduleRef.get(DocumentsService);
    storageAdapter = moduleRef.get(LocalDocumentStorageAdapter);

    owner = await registerUser('doc-owner', 'Doc Owner');
    editor = await registerUser('doc-editor', 'Doc Editor');
    viewer = await registerUser('doc-viewer', 'Doc Viewer');
    outsider = await registerUser('doc-outsider', 'Doc Outsider');

    const projARes = await request(app.getHttpServer())
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'Doc Project A', slug: `doc-proj-a-${Date.now()}` })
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
      .send({ name: 'Doc Project B', slug: `doc-proj-b-${Date.now()}` })
      .expect(201);
    projectBId = projBRes.body.data.id as string;
    createdProjectIds.push(projectBId);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    if (drizzleService) {
      await drizzleService.db.delete(pendingFileDeletions);
      if (createdUserIds.length > 0) {
        await drizzleService.db
          .delete(auditLogs)
          .where(inArray(auditLogs.userId, createdUserIds));
        await drizzleService.db
          .delete(memories)
          .where(inArray(memories.userId, createdUserIds));
        await drizzleService.db
          .delete(documents)
          .where(inArray(documents.userId, createdUserIds));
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
    if (tempStorageDir) {
      rmSync(tempStorageDir, { recursive: true, force: true });
    }
  });

  it('rejects unauthenticated requests, oversized files, MIME/extension mismatches, binary payloads, invalid JSON, and path traversal', async () => {
    await request(app.getHttpServer()).get('/api/v1/documents').expect(401);

    // Extension mismatch
    await request(app.getHttpServer())
      .post('/api/v1/documents')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        docType: 'project_doc',
        filename: 'notes.exe',
        mimeType: 'text/plain',
        contentText: 'hello',
      })
      .expect(400);

    // Oversized (> 2 MB)
    const oversized = 'a'.repeat(MAX_DOCUMENT_SIZE_BYTES + 1);
    await request(app.getHttpServer())
      .post('/api/v1/documents')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        docType: 'project_doc',
        filename: 'big.txt',
        mimeType: 'text/plain',
        contentText: oversized,
      })
      .expect(413);

    // Binary ELF header disguised as .txt
    const elfBase64 = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01]).toString('base64');
    await request(app.getHttpServer())
      .post('/api/v1/documents')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        docType: 'project_doc',
        filename: 'fake.txt',
        mimeType: 'text/plain',
        contentBase64: elfBase64,
      })
      .expect(400);

    // Invalid JSON with application/json
    await request(app.getHttpServer())
      .post('/api/v1/documents')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        docType: 'conversation_import',
        filename: 'chat.json',
        mimeType: 'application/json',
        contentText: '{not-valid-json',
      })
      .expect(400);

    // Storage adapter directly blocks path traversal
    expect(() => storageAdapter.resolveSafePath('../../etc/passwd')).toThrow();
    expect(() => storageAdapter.resolveSafePath('/abs/path.txt')).toThrow();
  });

  it('scans and redacts secrets before persisting, supports versioning with SHA-256, and enforces global privacy', async () => {
    const rawChat = JSON.stringify({
      messages: [
        {
          role: 'user',
          content:
            'Use key sk-proj-abcdefghijklmnopqrstuvwxyz123456 and token ghp_abcdefghijklmnopqrstuvwxyz123456 and postgres://admin:SecretPass123@db.local:5432/app',
        },
      ],
    });

    const uploadRes = await request(app.getHttpServer())
      .post('/api/v1/documents')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        docType: 'conversation_import',
        filename: '../../unsafe/chat-export.json',
        mimeType: 'application/json',
        contentText: rawChat,
      })
      .expect(201);

    const doc = uploadRes.body.data.document;
    const scan = uploadRes.body.data.secretScan;
    expect(doc.filename).toBe('chat-export.json');
    expect(doc.scope).toBe('global');
    expect(scan.redactedCount).toBeGreaterThanOrEqual(3);
    expect(doc.versions).toHaveLength(1);

    // Stored bytes must NOT contain raw secrets
    const downloadV1 = await request(app.getHttpServer())
      .get(`/api/v1/documents/${doc.id}/download`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(downloadV1.headers['x-content-type-options']).toBe('nosniff');
    expect(downloadV1.text).not.toContain('sk-proj-abcdefghijklmnopqrstuvwxyz123456');
    expect(downloadV1.text).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz123456');
    expect(downloadV1.text).not.toContain('SecretPass123');
    expect(downloadV1.text).toContain('[REDACTED:API_KEY]');

    // Add version 2 and verify distinct hashes & versioned download
    const v2Res = await request(app.getHttpServer())
      .post(`/api/v1/documents/${doc.id}/versions`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        contentText: JSON.stringify({ messages: [{ role: 'user', content: 'Clean v2' }] }),
      })
      .expect(201);

    expect(v2Res.body.data.versions).toHaveLength(2);
    expect(v2Res.body.data.versions[0].sha256).not.toBe(v2Res.body.data.versions[1].sha256);

    const dlV1 = await request(app.getHttpServer())
      .get(`/api/v1/documents/${doc.id}/download?version=1`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(dlV1.text).toContain('[REDACTED:API_KEY]');

    const dlV2 = await request(app.getHttpServer())
      .get(`/api/v1/documents/${doc.id}/download?version=2`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(dlV2.text).toContain('Clean v2');

    // Global document privacy: teammate (editor) cannot list, read, download, or modify
    const editorList = await request(app.getHttpServer())
      .get('/api/v1/documents?scope=global')
      .set('Authorization', `Bearer ${editor.token}`)
      .expect(200);
    expect(editorList.body.data.items.some((d: { id: string }) => d.id === doc.id)).toBe(false);

    await request(app.getHttpServer())
      .get(`/api/v1/documents/${doc.id}`)
      .set('Authorization', `Bearer ${editor.token}`)
      .expect(403);

    await request(app.getHttpServer())
      .get(`/api/v1/documents/${doc.id}/download`)
      .set('Authorization', `Bearer ${editor.token}`)
      .expect(403);
  });

  it('enforces project RBAC (owner/editor/viewer/outsider), archive rules, and links memory provenance across permanent deletion', async () => {
    // Editor uploads project document with job queued
    const upRes = await request(app.getHttpServer())
      .post('/api/v1/documents')
      .set('Authorization', `Bearer ${editor.token}`)
      .send({
        projectId: projectAId,
        docType: 'project_doc',
        filename: 'architecture.md',
        mimeType: 'text/markdown',
        contentText: '# Architecture\nUses NestJS and PostgreSQL.',
        enqueueProcessingJob: true,
      })
      .expect(201);

    const docId = upRes.body.data.document.id as string;
    const versionId = upRes.body.data.document.versions[0].id as string;
    expect(upRes.body.data.document.jobs).toHaveLength(1);
    expect(upRes.body.data.document.jobs[0].status).toBe('queued');

    // Viewer can list, view, and download, but cannot mutate or enqueue jobs
    const viewerList = await request(app.getHttpServer())
      .get(`/api/v1/documents?projectId=${projectAId}`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .expect(200);
    expect(viewerList.body.data.items.some((d: { id: string }) => d.id === docId)).toBe(true);

    await request(app.getHttpServer())
      .get(`/api/v1/documents/${docId}/download`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .expect(200);

    await request(app.getHttpServer())
      .patch(`/api/v1/documents/${docId}`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .send({ filename: 'renamed.md' })
      .expect(403);

    await request(app.getHttpServer())
      .post(`/api/v1/documents/${docId}/jobs`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .send({ jobType: 'extract_memories', documentVersionId: versionId })
      .expect(403);

    await request(app.getHttpServer())
      .delete(`/api/v1/documents/${docId}`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .expect(403);

    // Outsider blocked
    await request(app.getHttpServer())
      .get(`/api/v1/documents/${docId}`)
      .set('Authorization', `Bearer ${outsider.token}`)
      .expect(403);

    // Link a project memory to this document via memory_sources.documentId
    const memRes = await request(app.getHttpServer())
      .post('/api/v1/memories')
      .set('Authorization', `Bearer ${editor.token}`)
      .send({
        projectId: projectAId,
        memoryType: 'project',
        title: 'Database choice from architecture doc',
        content: 'ContextBridge uses PostgreSQL with Drizzle ORM.',
        source: {
          sourceType: 'document',
          documentId: docId,
        },
        evidence: [
          {
            evidenceType: 'quote',
            excerpt: 'Uses NestJS and PostgreSQL.',
          },
        ],
      })
      .expect(201);

    const memId = memRes.body.data.id as string;
    expect(memRes.body.data.sources[0].documentId).toBe(docId);
    expect(memRes.body.data.sources[0].sourceUri).toBe('architecture.md');

    // Cross-project document link rejected (Project B memory referencing Project A doc)
    await request(app.getHttpServer())
      .post('/api/v1/memories')
      .set('Authorization', `Bearer ${outsider.token}`)
      .send({
        projectId: projectBId,
        memoryType: 'project',
        title: 'Cross project steal',
        content: 'Should fail',
        source: {
          sourceType: 'document',
          documentId: docId,
        },
      })
      .expect(400);

    // Archive & restore rules
    await request(app.getHttpServer())
      .patch(`/api/v1/documents/${docId}`)
      .set('Authorization', `Bearer ${editor.token}`)
      .send({ status: 'archived' })
      .expect(200);

    await request(app.getHttpServer())
      .post(`/api/v1/documents/${docId}/versions`)
      .set('Authorization', `Bearer ${editor.token}`)
      .send({ contentText: 'Should fail while archived' })
      .expect(409);

    await request(app.getHttpServer())
      .patch(`/api/v1/documents/${docId}`)
      .set('Authorization', `Bearer ${editor.token}`)
      .send({ status: 'active' })
      .expect(200);

    // Editor cannot permanently delete (?permanent=true), only owner can
    await request(app.getHttpServer())
      .delete(`/api/v1/documents/${docId}?permanent=true`)
      .set('Authorization', `Bearer ${editor.token}`)
      .expect(403);

    // Owner permanently deletes document -> memory & source/evidence MUST remain intact with documentId=null
    const permDel = await request(app.getHttpServer())
      .delete(`/api/v1/documents/${docId}?permanent=true`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(permDel.body.data).toEqual({
      deleted: true,
      permanent: true,
      pendingCleanupKeys: 0,
    });

    const memAfter = await request(app.getHttpServer())
      .get(`/api/v1/memories/${memId}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(memAfter.body.data.sources).toHaveLength(1);
    expect(memAfter.body.data.sources[0].documentId).toBeNull();
    expect(memAfter.body.data.sources[0].sourceUri).toBe('architecture.md');
    expect(memAfter.body.data.evidence).toHaveLength(1);
  });

  it('handles atomic job claiming, duplicate job prevention, secret-redacted failures, retries, and stale recovery', async () => {
    const upRes = await request(app.getHttpServer())
      .post('/api/v1/documents')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        docType: 'conversation_import',
        filename: 'jobs-test.txt',
        mimeType: 'text/plain',
        contentText: 'Sample conversation content for job lifecycle.',
        enqueueProcessingJob: true,
      })
      .expect(201);

    const docId = upRes.body.data.document.id as string;
    const versionId = upRes.body.data.document.versions[0].id as string;
    const jobId = upRes.body.data.document.jobs[0].id as string;

    // Duplicate active job for same version + jobType is blocked
    await request(app.getHttpServer())
      .post(`/api/v1/documents/${docId}/jobs`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ jobType: 'extract_memories', documentVersionId: versionId })
      .expect(409);

    // Concurrent atomic claim: only one worker claims the job
    const [claim1, claim2] = await Promise.all([
      jobsService.claimJobById(jobId, 'worker-1'),
      jobsService.claimJobById(jobId, 'worker-2'),
    ]);
    const claimed = [claim1, claim2].filter((c) => c !== null);
    expect(claimed).toHaveLength(1);
    const activeWorker = claim1 ? 'worker-1' : 'worker-2';

    // Failing job redacts any secret present in the error string
    const failedJob = await jobsService.failJob(
      jobId,
      'Upstream error with sk-proj-abcdefghijklmnopqrstuvwxyz123456',
      activeWorker,
    );
    expect(failedJob.status).toBe('failed');
    expect(failedJob.errorMessage).not.toContain('sk-proj-abcdefghijklmnopqrstuvwxyz123456');
    expect(failedJob.errorMessage).toContain('[REDACTED:API_KEY]');

    // Retry failed job via API
    const retriedRes = await request(app.getHttpServer())
      .post(`/api/v1/documents/${docId}/jobs/${jobId}/retry`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(retriedRes.body.data.status).toBe('queued');

    // Simulate dead worker with stale heartbeat -> recoverStaleJobs re-queues it
    const claimed2 = await jobsService.claimJobById(jobId, 'dead-worker-99');
    expect(claimed2?.attempts).toBe(2);

    await drizzleService.db
      .update(documentProcessingJobs)
      .set({ heartbeatAt: new Date(Date.now() - 10 * 60 * 1000) })
      .where(eq(documentProcessingJobs.id, jobId));

    const recovered = await jobsService.recoverStaleJobs(
      new Date(Date.now() - 5 * 60 * 1000),
      'current-worker-1',
    );
    expect(recovered.requeued).toBe(1);

    // Claim attempt 3 (maxAttempts=3) and complete cleanly
    const claimed3 = await jobsService.claimJobById(jobId, 'current-worker-1');
    expect(claimed3?.attempts).toBe(3);
    const completed = await jobsService.completeJob(jobId, 'current-worker-1');
    expect(completed.status).toBe('completed');
  });

  it('queues failed filesystem deletions for retry and cleans up orphaned files if DB transaction fails', async () => {
    const upRes = await request(app.getHttpServer())
      .post('/api/v1/documents')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        docType: 'project_doc',
        filename: 'cleanup-retry.txt',
        mimeType: 'text/plain',
        contentText: 'Retryable deletion test content',
      })
      .expect(201);

    const docId = upRes.body.data.document.id as string;
    const [dbDoc] = await drizzleService.db
      .select()
      .from(documents)
      .where(eq(documents.id, docId));
    const storageKey = dbDoc!.storageKey;

    // Simulate transient unlink failure during permanent delete
    const deleteSpy = vi
      .spyOn(storageAdapter, 'deleteObject')
      .mockRejectedValueOnce(new Error('EACCES simulated disk lock'));

    const delRes = await request(app.getHttpServer())
      .delete(`/api/v1/documents/${docId}?permanent=true`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);

    expect(delRes.body.data.pendingCleanupKeys).toBe(1);
    expect(await storageAdapter.exists(storageKey)).toBe(true);

    // Retry cleanup flush succeeds once disk error resolves
    deleteSpy.mockRestore();
    const flushed = await documentsService.flushPendingFileDeletions();
    expect(flushed.deleted).toBe(1);
    expect(flushed.remaining).toBe(0);
    expect(await storageAdapter.exists(storageKey)).toBe(false);

    // Audit log recorded permanent delete
    const logs = await drizzleService.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.resourceId, docId));
    expect(logs.some((l) => l.action === 'document.delete.permanent')).toBe(true);
  });

  it('validates base64 upload limits, malformed/UTF-8 payloads, secret redaction, and zero secret leaks in audit logs', async () => {
    // > 2 MB decoded via contentBase64
    const oversizedBase64 = Buffer.alloc(MAX_DOCUMENT_SIZE_BYTES + 1, 'a').toString('base64');
    await request(app.getHttpServer())
      .post('/api/v1/documents')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        docType: 'conversation_import',
        filename: 'oversized-b64.txt',
        mimeType: 'text/plain',
        contentBase64: oversizedBase64,
      })
      .expect(413);

    // Malformed base64 string
    await request(app.getHttpServer())
      .post('/api/v1/documents')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        docType: 'conversation_import',
        filename: 'bad-b64.txt',
        mimeType: 'text/plain',
        contentBase64: '!!!not-valid-base64!!!',
      })
      .expect(400);

    // Invalid UTF-8 byte sequence via base64
    await request(app.getHttpServer())
      .post('/api/v1/documents')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        docType: 'conversation_import',
        filename: 'bad-utf8.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from([0xff, 0xfe, 0xfd]).toString('base64'),
      })
      .expect(400);

    // Null byte via base64
    await request(app.getHttpServer())
      .post('/api/v1/documents')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        docType: 'conversation_import',
        filename: 'null-byte.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from('hello\u0000world', 'utf8').toString('base64'),
      })
      .expect(400);

    // Secret redaction via contentBase64 + verify audit logs never contain raw secret
    const rawSecret = 'ghp_1234567890abcdef1234567890abcdef1234';
    const b64Res = await request(app.getHttpServer())
      .post('/api/v1/documents')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        docType: 'conversation_import',
        filename: 'b64-secret.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from(`token=${rawSecret}`, 'utf8').toString('base64'),
      })
      .expect(201);

    const b64DocId = b64Res.body.data.document.id as string;
    const dl = await request(app.getHttpServer())
      .get(`/api/v1/documents/${b64DocId}/download`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(dl.text).not.toContain(rawSecret);
    expect(dl.text).toContain('[REDACTED:GITHUB_TOKEN]');

    const docAuditRows = await drizzleService.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.resourceId, b64DocId));
    expect(docAuditRows.length).toBeGreaterThan(0);
    expect(JSON.stringify(docAuditRows)).not.toContain(rawSecret);
  });

  it('enforces archived read/download vs write/job blocks, viewer retry block, editor soft-delete, and multi-version permanent file cleanup', async () => {
    const upRes = await request(app.getHttpServer())
      .post('/api/v1/documents')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        projectId: projectAId,
        docType: 'project_doc',
        filename: 'multi-ver.md',
        mimeType: 'text/markdown',
        contentText: '# Version 1',
      })
      .expect(201);
    const docId = upRes.body.data.document.id as string;

    // Add v2
    await request(app.getHttpServer())
      .post(`/api/v1/documents/${docId}/versions`)
      .set('Authorization', `Bearer ${editor.token}`)
      .send({ contentText: '# Version 2' })
      .expect(201);

    // Enqueue a job and fail it to test viewer retry 403 and archived retry 409
    const jobRes = await request(app.getHttpServer())
      .post(`/api/v1/documents/${docId}/jobs`)
      .set('Authorization', `Bearer ${editor.token}`)
      .send({ jobType: 'parse_project_doc' })
      .expect(201);
    const jobId = jobRes.body.data.id as string;

    const claimed = await jobsService.claimJobById(jobId, 'rbac-worker');
    expect(claimed).not.toBeNull();
    await jobsService.failJob(jobId, 'Transient parse failure', 'rbac-worker');

    // Viewer cannot retry failed job (403)
    await request(app.getHttpServer())
      .post(`/api/v1/documents/${docId}/jobs/${jobId}/retry`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .expect(403);

    // Archive document -> GET & download still work, while PATCH rename, POST versions, POST jobs, POST retry are 409
    await request(app.getHttpServer())
      .patch(`/api/v1/documents/${docId}`)
      .set('Authorization', `Bearer ${editor.token}`)
      .send({ status: 'archived' })
      .expect(200);

    await request(app.getHttpServer())
      .get(`/api/v1/documents/${docId}`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .expect(200);

    const archivedDl = await request(app.getHttpServer())
      .get(`/api/v1/documents/${docId}/download?version=1`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .expect(200);
    expect(archivedDl.text).toBe('# Version 1');

    await request(app.getHttpServer())
      .patch(`/api/v1/documents/${docId}`)
      .set('Authorization', `Bearer ${editor.token}`)
      .send({ filename: 'renamed-while-archived.md' })
      .expect(409);

    await request(app.getHttpServer())
      .post(`/api/v1/documents/${docId}/jobs`)
      .set('Authorization', `Bearer ${editor.token}`)
      .send({ jobType: 'extract_memories' })
      .expect(409);

    await request(app.getHttpServer())
      .post(`/api/v1/documents/${docId}/jobs/${jobId}/retry`)
      .set('Authorization', `Bearer ${editor.token}`)
      .expect(409);

    // Grab all version storageKeys before permanent delete
    const versionRows = await drizzleService.db
      .select()
      .from(documentVersions)
      .where(eq(documentVersions.documentId, docId));
    const allKeys = versionRows.map((v) => v.storageKey);
    expect(allKeys).toHaveLength(2);
    for (const key of allKeys) {
      expect(await storageAdapter.exists(key)).toBe(true);
    }

    // Editor can soft-delete
    await request(app.getHttpServer())
      .delete(`/api/v1/documents/${docId}`)
      .set('Authorization', `Bearer ${editor.token}`)
      .expect(200);

    await request(app.getHttpServer())
      .get(`/api/v1/documents/${docId}`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .expect(404);

    // Owner permanently deletes soft-deleted document -> both v1 and v2 files removed
    const perm = await request(app.getHttpServer())
      .delete(`/api/v1/documents/${docId}?permanent=true`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(perm.body.data.pendingCleanupKeys).toBe(0);

    for (const key of allKeys) {
      expect(await storageAdapter.exists(key)).toBe(false);
    }
  });

  it('covers claimNextJob, heartbeatJob, stale exhausted recovery, max-attempts retry block, and failed-upload orphan cleanup', async () => {
    const upRes = await request(app.getHttpServer())
      .post('/api/v1/documents')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        docType: 'conversation_import',
        filename: 'worker-edge.txt',
        mimeType: 'text/plain',
        contentText: 'Worker edge case test',
        enqueueProcessingJob: true,
      })
      .expect(201);
    const docId = upRes.body.data.document.id as string;
    const jobId = upRes.body.data.document.jobs[0].id as string;

    // Put this fixture at the front of the shared queue without changing other jobs.
    await drizzleService.db
      .update(documentProcessingJobs)
      .set({
        createdAt: sql`(
          SELECT min(created_at) - interval '1 second'
          FROM document_processing_jobs
          WHERE status = 'queued'
        )`,
      })
      .where(eq(documentProcessingJobs.id, jobId));

    // Claim via claimNextJob (FOR UPDATE SKIP LOCKED)
    const claimed = await jobsService.claimNextJob('worker-next-1');
    expect(claimed).toMatchObject({ id: jobId, documentId: docId, status: 'running' });

    // Heartbeat succeeds for owning worker and fails for another worker
    expect(await jobsService.heartbeatJob(jobId, 'worker-next-1')).toBe(true);
    expect(await jobsService.heartbeatJob(jobId, 'wrong-worker')).toBe(false);

    // Active job with currentWorkerId is NOT touched by recoverStaleJobs even if heartbeat is old
    await drizzleService.db
      .update(documentProcessingJobs)
      .set({ heartbeatAt: new Date(Date.now() - 10 * 60 * 1000) })
      .where(eq(documentProcessingJobs.id, jobId));
    const skippedActive = await jobsService.recoverStaleJobs(
      new Date(Date.now() - 5 * 60 * 1000),
      'worker-next-1',
    );
    expect(skippedActive.requeued).toBe(0);
    expect(skippedActive.failed).toBe(0);

    // Exhaust attempts (set attempts = maxAttempts) and make stale for another worker -> marks failed
    await drizzleService.db
      .update(documentProcessingJobs)
      .set({ attempts: 3, maxAttempts: 3, workerId: 'crashed-worker' })
      .where(eq(documentProcessingJobs.id, jobId));
    const exhaustedRecovery = await jobsService.recoverStaleJobs(
      new Date(Date.now() - 5 * 60 * 1000),
      'worker-next-1',
    );
    expect(exhaustedRecovery.failed).toBe(1);

    const [exhaustedRow] = await drizzleService.db
      .select()
      .from(documentProcessingJobs)
      .where(eq(documentProcessingJobs.id, jobId));
    expect(exhaustedRow!.status).toBe('failed');
    expect(exhaustedRow!.errorMessage).toBeTruthy();

    // Retry when attempts >= maxAttempts is rejected with 409 JOB_MAX_ATTEMPTS_REACHED
    const maxRetryRes = await request(app.getHttpServer())
      .post(`/api/v1/documents/${docId}/jobs/${jobId}/retry`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(409);
    expect(maxRetryRes.body.error.code).toBe('JOB_MAX_ATTEMPTS_REACHED');

    // Failed DB transaction after putObject removes orphaned file from disk
    const putSpy = vi.spyOn(storageAdapter, 'putObject');
    const txSpy = vi
      .spyOn(drizzleService.db, 'transaction')
      .mockRejectedValueOnce(new Error('Simulated DB insert failure'));

    await request(app.getHttpServer())
      .post('/api/v1/documents')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        docType: 'conversation_import',
        filename: 'tx-fail.txt',
        mimeType: 'text/plain',
        contentText: 'Should be cleaned up from disk',
      })
      .expect(500);

    const writtenKey = putSpy.mock.calls[0]?.[0];
    expect(writtenKey).toBeDefined();
    expect(await storageAdapter.exists(writtenKey!)).toBe(false);

    txSpy.mockRestore();
    putSpy.mockRestore();
  });
});
