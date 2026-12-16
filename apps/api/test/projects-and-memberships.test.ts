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
import { auditLogs, projectMembers, projects, users } from '../src/database/schema';
import { getRequiredTestDatabaseUrl } from './helpers/test-db';

const TEST_DB_URL = getRequiredTestDatabaseUrl();

interface TestAccount {
  id: string;
  email: string;
  token: string;
}

describe('Phase 1 Step 1: Projects & Project Memberships (Real PostgreSQL)', () => {
  let app: INestApplication;
  let drizzleService: DrizzleService;
  const createdUserIds: string[] = [];
  const createdProjectIds: string[] = [];

  let owner: TestAccount;
  let editor: TestAccount;
  let viewer: TestAccount;
  let outsider: TestAccount;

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
      DEV_JWT_SECRET: 'test-projects-secret-at-least-32-chars-long',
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

    owner = await registerUser('proj-owner', 'Owner User');
    editor = await registerUser('proj-editor', 'Editor User');
    viewer = await registerUser('proj-viewer', 'Viewer User');
    outsider = await registerUser('proj-outsider', 'Outsider User');
  });

  afterAll(async () => {
    if (drizzleService) {
      if (createdProjectIds.length > 0) {
        await drizzleService.db
          .delete(auditLogs)
          .where(inArray(auditLogs.projectId, createdProjectIds));
        await drizzleService.db
          .delete(projects)
          .where(inArray(projects.id, createdProjectIds));
      }
      if (createdUserIds.length > 0) {
        await drizzleService.db
          .delete(auditLogs)
          .where(inArray(auditLogs.userId, createdUserIds));
        await drizzleService.db
          .delete(users)
          .where(inArray(users.id, createdUserIds));
      }
    }
    if (app) {
      await app.close();
    }
  });

  it('rejects unauthenticated access to project endpoints', async () => {
    await request(app.getHttpServer()).get('/api/v1/projects').expect(401);
    await request(app.getHttpServer())
      .post('/api/v1/projects')
      .send({ name: 'Unauthorized' })
      .expect(401);
  });

  it('creates a project with consistent owner membership, rejects duplicate slugs, and enforces single-owner DB constraint', async () => {
    const createRes = await request(app.getHttpServer())
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        name: 'ContextBridge Core',
        description: 'Primary intelligence engine repo',
      })
      .expect(201);

    const projectId = createRes.body.data.id as string;
    createdProjectIds.push(projectId);

    expect(createRes.body.data).toMatchObject({
      ownerUserId: owner.id,
      name: 'ContextBridge Core',
      slug: 'contextbridge-core',
      description: 'Primary intelligence engine repo',
      status: 'active',
      myRole: 'owner',
    });

    // Verify DB consistency between projects.user_id and project_members.role='owner'
    const memberRows = await drizzleService.db
      .select()
      .from(projectMembers)
      .where(eq(projectMembers.projectId, projectId));
    expect(memberRows).toHaveLength(1);
    expect(memberRows[0]?.userId).toBe(owner.id);
    expect(memberRows[0]?.role).toBe('owner');

    // Duplicate slug for same owner is rejected
    const dupRes = await request(app.getHttpServer())
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'ContextBridge Core' })
      .expect(409);
    expect(dupRes.body.error.code).toBe('PROJECT_SLUG_EXISTS');

    // DB partial unique index prevents inserting a second owner row
    await expect(
      drizzleService.db.insert(projectMembers).values({
        projectId,
        userId: editor.id,
        role: 'owner',
      }),
    ).rejects.toThrow();

    // Audit log recorded
    const logs = await drizzleService.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.projectId, projectId));
    expect(logs.some((l) => l.action === 'project.create' && l.outcome === 'success')).toBe(true);
  });

  it('enforces owner, editor, viewer permissions, duplicate member checks, and cross-user isolation', async () => {
    const createRes = await request(app.getHttpServer())
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'RBAC Isolation Test', slug: `rbac-test-${Date.now()}` })
      .expect(201);

    const projectId = createRes.body.data.id as string;
    createdProjectIds.push(projectId);

    // Invalid role rejected by Zod
    await request(app.getHttpServer())
      .post(`/api/v1/projects/${projectId}/members`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ email: editor.email, role: 'owner' })
      .expect(400);

    await request(app.getHttpServer())
      .post(`/api/v1/projects/${projectId}/members`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ email: editor.email, role: 'superadmin' })
      .expect(400);

    // Owner adds editor by email and viewer by userId
    const addEditor = await request(app.getHttpServer())
      .post(`/api/v1/projects/${projectId}/members`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ email: editor.email, role: 'editor' })
      .expect(201);
    expect(addEditor.body.data).toMatchObject({ userId: editor.id, role: 'editor' });

    const addViewer = await request(app.getHttpServer())
      .post(`/api/v1/projects/${projectId}/members`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ userId: viewer.id, role: 'viewer' })
      .expect(201);
    expect(addViewer.body.data).toMatchObject({ userId: viewer.id, role: 'viewer' });

    // Duplicate membership rejected
    const dupMember = await request(app.getHttpServer())
      .post(`/api/v1/projects/${projectId}/members`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ userId: editor.id, role: 'viewer' })
      .expect(409);
    expect(dupMember.body.error.code).toBe('DUPLICATE_PROJECT_MEMBER');

    // Outsider cannot view, list members, update, or add members
    const outsiderList = await request(app.getHttpServer())
      .get('/api/v1/projects')
      .set('Authorization', `Bearer ${outsider.token}`)
      .expect(200);
    expect(outsiderList.body.data.items.some((p: { id: string }) => p.id === projectId)).toBe(false);

    await request(app.getHttpServer())
      .get(`/api/v1/projects/${projectId}`)
      .set('Authorization', `Bearer ${outsider.token}`)
      .expect(403);

    await request(app.getHttpServer())
      .patch(`/api/v1/projects/${projectId}`)
      .set('Authorization', `Bearer ${outsider.token}`)
      .send({ name: 'Hijacked' })
      .expect(403);

    await request(app.getHttpServer())
      .get(`/api/v1/projects/${projectId}/members`)
      .set('Authorization', `Bearer ${outsider.token}`)
      .expect(403);

    // Viewer: read-only access
    const viewerGet = await request(app.getHttpServer())
      .get(`/api/v1/projects/${projectId}`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .expect(200);
    expect(viewerGet.body.data.myRole).toBe('viewer');

    const viewerMembers = await request(app.getHttpServer())
      .get(`/api/v1/projects/${projectId}/members`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .expect(200);
    expect(viewerMembers.body.data).toHaveLength(3);

    await request(app.getHttpServer())
      .patch(`/api/v1/projects/${projectId}`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .send({ name: 'Viewer Edit Attempt' })
      .expect(403);

    await request(app.getHttpServer())
      .post(`/api/v1/projects/${projectId}/members`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .send({ email: outsider.email, role: 'viewer' })
      .expect(403);

    // Editor: can view and update project metadata, but cannot manage memberships
    const editorPatch = await request(app.getHttpServer())
      .patch(`/api/v1/projects/${projectId}`)
      .set('Authorization', `Bearer ${editor.token}`)
      .send({ name: 'RBAC Updated By Editor', status: 'archived' })
      .expect(200);
    expect(editorPatch.body.data).toMatchObject({
      name: 'RBAC Updated By Editor',
      status: 'archived',
      myRole: 'editor',
    });

    await request(app.getHttpServer())
      .post(`/api/v1/projects/${projectId}/members`)
      .set('Authorization', `Bearer ${editor.token}`)
      .send({ email: outsider.email, role: 'viewer' })
      .expect(403);

    await request(app.getHttpServer())
      .patch(`/api/v1/projects/${projectId}/members/${viewer.id}`)
      .set('Authorization', `Bearer ${editor.token}`)
      .send({ role: 'editor' })
      .expect(403);

    await request(app.getHttpServer())
      .delete(`/api/v1/projects/${projectId}/members/${viewer.id}`)
      .set('Authorization', `Bearer ${editor.token}`)
      .expect(403);

    // Owner: can update roles, cannot demote/remove self, can remove non-owner
    await request(app.getHttpServer())
      .patch(`/api/v1/projects/${projectId}/members/${owner.id}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ role: 'editor' })
      .expect(400);

    await request(app.getHttpServer())
      .delete(`/api/v1/projects/${projectId}/members/${owner.id}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(400);

    const roleUpdate = await request(app.getHttpServer())
      .patch(`/api/v1/projects/${projectId}/members/${viewer.id}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ role: 'editor' })
      .expect(200);
    expect(roleUpdate.body.data.role).toBe('editor');

    await request(app.getHttpServer())
      .delete(`/api/v1/projects/${projectId}/members/${viewer.id}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);

    // Global user preferences remain strictly isolated per user regardless of project membership
    await request(app.getHttpServer())
      .patch('/api/v1/users/me/preferences')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ theme: 'dark' })
      .expect(200);

    const editorPrefs = await request(app.getHttpServer())
      .get('/api/v1/users/me/preferences')
      .set('Authorization', `Bearer ${editor.token}`)
      .expect(200);
    expect(editorPrefs.body.data.theme).toBe('system');
  });

  it('transfers project ownership atomically and updates permissions accordingly', async () => {
    const createRes = await request(app.getHttpServer())
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'Ownership Transfer Project', slug: `transfer-${Date.now()}` })
      .expect(201);

    const projectId = createRes.body.data.id as string;
    createdProjectIds.push(projectId);

    // Editor cannot transfer ownership
    await request(app.getHttpServer())
      .post(`/api/v1/projects/${projectId}/transfer-ownership`)
      .set('Authorization', `Bearer ${editor.token}`)
      .send({ newOwnerUserId: editor.id })
      .expect(403);

    // Owner transfers to editor (who was not yet a member—also tests upsert)
    const transferRes = await request(app.getHttpServer())
      .post(`/api/v1/projects/${projectId}/transfer-ownership`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ newOwnerUserId: editor.id })
      .expect(200);

    expect(transferRes.body.data).toMatchObject({
      ownerUserId: editor.id,
      myRole: 'editor',
    });

    // Previous owner can no longer manage members
    await request(app.getHttpServer())
      .post(`/api/v1/projects/${projectId}/members`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ email: viewer.email, role: 'viewer' })
      .expect(403);

    // New owner CAN manage members
    const addRes = await request(app.getHttpServer())
      .post(`/api/v1/projects/${projectId}/members`)
      .set('Authorization', `Bearer ${editor.token}`)
      .send({ email: viewer.email, role: 'viewer' })
      .expect(201);
    expect(addRes.body.data.role).toBe('viewer');

    // Audit log contains full lifecycle of actions
    const auditRows = await drizzleService.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.projectId, projectId));
    expect(auditRows.map((a) => a.action)).toEqual(
      expect.arrayContaining(['project.create', 'project.ownership.transfer', 'project.member.add']),
    );
  });

  it('rolls back failed ownership transfer on slug conflict, handles concurrent duplicate member adds, enforces archived/deleted rules, and validates pagination', async () => {
    const sharedSlug = `shared-slug-${Date.now()}`;

    // Owner creates project A with sharedSlug; Editor creates project B with the same sharedSlug
    const projARes = await request(app.getHttpServer())
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'Project A', slug: sharedSlug })
      .expect(201);
    const projAId = projARes.body.data.id as string;
    createdProjectIds.push(projAId);

    const projBRes = await request(app.getHttpServer())
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${editor.token}`)
      .send({ name: 'Project B', slug: sharedSlug })
      .expect(201);
    const projBId = projBRes.body.data.id as string;
    createdProjectIds.push(projBId);

    // Ownership transfer of Project A -> Editor must fail with 409 PROJECT_SLUG_CONFLICT and roll back cleanly
    const conflictTransfer = await request(app.getHttpServer())
      .post(`/api/v1/projects/${projAId}/transfer-ownership`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ newOwnerUserId: editor.id })
      .expect(409);
    expect(conflictTransfer.body.error.code).toBe('PROJECT_SLUG_CONFLICT');

    // Verify Project A still belongs to owner and only owner has role='owner'
    const [projAAfter] = await drizzleService.db
      .select()
      .from(projects)
      .where(eq(projects.id, projAId));
    expect(projAAfter?.userId).toBe(owner.id);

    const projAMembers = await drizzleService.db
      .select()
      .from(projectMembers)
      .where(eq(projectMembers.projectId, projAId));
    expect(projAMembers).toHaveLength(1);
    expect(projAMembers[0]?.userId).toBe(owner.id);
    expect(projAMembers[0]?.role).toBe('owner');

    // Concurrent duplicate member add: one 201, one 409 (never 500)
    const [r1, r2] = await Promise.all([
      request(app.getHttpServer())
        .post(`/api/v1/projects/${projAId}/members`)
        .set('Authorization', `Bearer ${owner.token}`)
        .send({ userId: viewer.id, role: 'viewer' }),
      request(app.getHttpServer())
        .post(`/api/v1/projects/${projAId}/members`)
        .set('Authorization', `Bearer ${owner.token}`)
        .send({ userId: viewer.id, role: 'viewer' }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);

    // Archived project blocks name/description edits until restored to active
    await request(app.getHttpServer())
      .patch(`/api/v1/projects/${projAId}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ status: 'archived' })
      .expect(200);

    const archivedEdit = await request(app.getHttpServer())
      .patch(`/api/v1/projects/${projAId}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'Should Fail While Archived' })
      .expect(409);
    expect(archivedEdit.body.error.code).toBe('PROJECT_ARCHIVED');

    await request(app.getHttpServer())
      .patch(`/api/v1/projects/${projAId}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ status: 'active', name: 'Restored Project A' })
      .expect(200);

    // Pagination validation & filtering
    await request(app.getHttpServer())
      .get('/api/v1/projects?page=0')
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(400);

    await request(app.getHttpServer())
      .get('/api/v1/projects?pageSize=101')
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(400);

    const paged = await request(app.getHttpServer())
      .get('/api/v1/projects?page=1&pageSize=1&status=active')
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    expect(paged.body.data.items).toHaveLength(1);
    expect(paged.body.data.pagination.pageSize).toBe(1);

    // Soft-deleted project is hidden from listing & access, and frees slug for reuse
    await drizzleService.db
      .update(projects)
      .set({ deletedAt: new Date() })
      .where(eq(projects.id, projAId));

    await request(app.getHttpServer())
      .get(`/api/v1/projects/${projAId}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(404);

    const reusedSlugRes = await request(app.getHttpServer())
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'Recreated Project A', slug: sharedSlug })
      .expect(201);
    createdProjectIds.push(reusedSlugRes.body.data.id as string);
  });
});
