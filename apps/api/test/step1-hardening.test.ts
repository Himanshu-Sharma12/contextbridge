import 'reflect-metadata';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ArgumentsHost, type INestApplication, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { desc, eq, inArray } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { AllExceptionsFilter } from '../src/common/filters/http-exception.filter';
import { createAppLogger } from '../src/common/logger/pino-logger';
import { RateLimiterService } from '../src/common/rate-limit/rate-limiter.service';
import { validateEnv } from '../src/config/env';
import { DrizzleService } from '../src/database/drizzle.service';
import {
  aiSessionSignals,
  aiSessions,
  auditLogs,
  memories,
  projects,
  taskHandoffs,
  users,
  workstyleObservations,
} from '../src/database/schema';
import { getRequiredTestDatabaseUrl } from './helpers/test-db';

const TEST_DB_URL = getRequiredTestDatabaseUrl();
const PASSWORD = 'StrongPassword123!';

interface TestApp {
  app: INestApplication;
  db: DrizzleService;
  limiter: RateLimiterService;
  userIds: string[];
  projectIds: string[];
  close: () => Promise<void>;
}

async function bootApp(overrides: Record<string, string> = {}): Promise<TestApp> {
  const env = validateEnv({
    NODE_ENV: 'test',
    PORT: '3001',
    DATABASE_URL: TEST_DB_URL,
    AUTH_MODE: 'dev',
    DEV_JWT_SECRET: 'step1-hardening-secret-at-least-32-characters',
    CORS_ORIGIN: 'http://localhost:5173',
    LOG_LEVEL: 'silent',
    DOCUMENT_STORAGE_DIR: join(tmpdir(), 'contextbridge-step1-storage'),
    ...overrides,
  });
  const logger = createAppLogger(env);
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule.register({ env, logger })],
  }).compile();
  const app = moduleRef.createNestApplication();
  configureApp(app, env, logger);
  await app.init();
  const db = moduleRef.get(DrizzleService);
  const limiter = moduleRef.get(RateLimiterService);
  const userIds: string[] = [];
  const projectIds: string[] = [];
  return {
    app,
    db,
    limiter,
    userIds,
    projectIds,
    close: async () => {
      if (projectIds.length > 0) await db.db.delete(projects).where(inArray(projects.id, projectIds));
      if (userIds.length > 0) {
        await db.db.delete(memories).where(inArray(memories.userId, userIds));
        await db.db.delete(users).where(inArray(users.id, userIds));
      }
      await app.close();
    },
  };
}

let counter = 0;
async function registerUser(t: TestApp, label: string): Promise<{ id: string; token: string; email: string }> {
  const email = `step1-${label}-${Date.now()}-${counter++}@contextbridge.local`;
  const res = await request(t.app.getHttpServer())
    .post('/api/v1/auth/register')
    .send({ email, password: PASSWORD })
    .expect(201);
  t.userIds.push(res.body.data.user.id);
  return { id: res.body.data.user.id, token: res.body.data.accessToken, email };
}

async function createProject(t: TestApp, token: string, name: string): Promise<string> {
  const res = await request(t.app.getHttpServer())
    .post('/api/v1/projects')
    .set('Authorization', `Bearer ${token}`)
    .send({ name })
    .expect(201);
  t.projectIds.push(res.body.data.id);
  return res.body.data.id as string;
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

// ---------------------------------------------------------------------------------------------
describe('Step 1: rate limiting', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootApp();
  });
  afterAll(async () => t.close());

  it('throttles repeated login attempts for one account with 429, Retry-After and a stable error envelope', async () => {
    const user = await registerUser(t, 'login');
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      const res = await request(t.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: `wrong-password-${i}` });
      statuses.push(res.status);
      if (res.status === 429) {
        expect(res.body.error.code).toBe('RATE_LIMITED');
        expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
        expect(res.body.error.requestId).toMatch(/^req_/);
      }
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
  });

  it('keeps the lockout scoped to the account: another account from the same IP can still log in', async () => {
    const other = await registerUser(t, 'login-other');
    await request(t.app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: other.email, password: PASSWORD })
      .expect(200);
  });

  it('does not let a throttled account be unlocked by changing the email casing', async () => {
    const user = await registerUser(t, 'casing');
    for (let i = 0; i < 10; i++) {
      await request(t.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: `bad-${i}-password` })
        .expect(401);
    }
    await request(t.app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: user.email.toUpperCase(), password: PASSWORD })
      .expect(429);
  });

  it('applies the global limiter window logic and resets after the window passes', () => {
    const limiter = t.limiter;
    const start = 1_000_000;
    const first = limiter.consume('unit:key', 2, 1000, start);
    const second = limiter.consume('unit:key', 2, 1000, start + 10);
    const third = limiter.consume('unit:key', 2, 1000, start + 20);
    expect([first.allowed, second.allowed, third.allowed]).toEqual([true, true, false]);
    expect(third.justExceeded).toBe(true);
    expect(limiter.consume('unit:key', 2, 1000, start + 30).justExceeded).toBe(false);
    expect(limiter.consume('unit:key', 2, 1000, start + 1500).allowed).toBe(true);
  });

  it('budgets calls that spend a server-side provider key, but never throttles manual copy', async () => {
    const user = await registerUser(t, 'dispatch');
    const projectId = await createProject(t, user.token, `Dispatch ${Date.now()}`);
    const body = (provider: string) => ({
      projectId,
      taskTitle: 'Dispatch budget check',
      objective: 'Verify the external dispatch budget is enforced',
      provider,
      renderedPrompt: 'A reasonably long prompt body for the handoff budget test.',
    });
    const post = (provider: string) =>
      request(t.app.getHttpServer()).post('/api/v1/handoffs').set(auth(user.token)).send(body(provider));

    for (let i = 0; i < 10; i++) {
      const res = await post('openai');
      expect(res.status).toBe(201); // provider is unconfigured: recorded as dispatch_failed, not blocked
    }
    const blocked = await post('openai');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    await post('manual_copy').expect(201);
  });

  it('still answers unauthenticated protected requests with 401 (authentication runs first)', async () => {
    const res = await request(t.app.getHttpServer()).get('/api/v1/memories').expect(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });
});

describe('Step 1: rate limiting can be disabled explicitly', () => {
  it('RATE_LIMIT_ENABLED=false turns the limiter off', async () => {
    const t = await bootApp({ RATE_LIMIT_ENABLED: 'false' });
    try {
      const user = await registerUser(t, 'norate');
      for (let i = 0; i < 15; i++) {
        await request(t.app.getHttpServer())
          .post('/api/v1/auth/login')
          .send({ email: user.email, password: `wrong-${i}-password` })
          .expect(401);
      }
    } finally {
      await t.close();
    }
  });
});

describe('Step 1: registration throttle', () => {
  it('limits registrations per client IP', async () => {
    const t = await bootApp();
    try {
      let lastStatus = 0;
      for (let i = 0; i < 21; i++) {
        const res = await request(t.app.getHttpServer())
          .post('/api/v1/auth/register')
          .send({ email: `step1-reg-${Date.now()}-${i}@contextbridge.local`, password: PASSWORD });
        lastStatus = res.status;
        if (res.status === 201) t.userIds.push(res.body.data.user.id);
      }
      expect(lastStatus).toBe(429);
    } finally {
      await t.close();
    }
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------
describe('Step 1: authorization of cross-references and package edits', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootApp({ RATE_LIMIT_ENABLED: 'false' });
  });
  afterAll(async () => t.close());

  it('rejects handoffs that reference another project’s context package', async () => {
    const alice = await registerUser(t, 'alice');
    const bob = await registerUser(t, 'bob');
    const aliceProject = await createProject(t, alice.token, `Alice ${Date.now()}`);
    const bobProject = await createProject(t, bob.token, `Bob ${Date.now()}`);

    const pkg = await request(t.app.getHttpServer())
      .post('/api/v1/context-studio/generate')
      .set(auth(alice.token))
      .send({
        projectId: aliceProject,
        taskTitle: 'Private package',
        queryText: 'Prepare context for a private task',
        targetPlatform: 'generic_prompt',
      })
      .expect(201);

    const res = await request(t.app.getHttpServer())
      .post('/api/v1/handoffs')
      .set(auth(bob.token))
      .send({
        projectId: bobProject,
        contextPackageId: pkg.body.data.id,
        taskTitle: 'Try to link a foreign package',
        objective: 'This must not be allowed to reference another project',
        provider: 'manual_copy',
        renderedPrompt: 'A reasonably long prompt body for the cross-reference test.',
      })
      .expect(404);
    expect(res.body.error.code).toBe('CONTEXT_PACKAGE_NOT_FOUND');
  });

  it('stops a creator who was downgraded to viewer from editing their own context package', async () => {
    const owner = await registerUser(t, 'owner');
    const member = await registerUser(t, 'member');
    const projectId = await createProject(t, owner.token, `Shared ${Date.now()}`);

    await request(t.app.getHttpServer())
      .post(`/api/v1/projects/${projectId}/members`)
      .set(auth(owner.token))
      .send({ userId: member.id, role: 'editor' })
      .expect(201);

    const pkg = await request(t.app.getHttpServer())
      .post('/api/v1/context-studio/generate')
      .set(auth(member.token))
      .send({
        projectId,
        taskTitle: 'Package by a member',
        queryText: 'Prepare context while still an editor',
        targetPlatform: 'generic_prompt',
      })
      .expect(201);

    await request(t.app.getHttpServer())
      .patch(`/api/v1/context-studio/packages/${pkg.body.data.id}`)
      .set(auth(member.token))
      .send({ compiledInstructions: 'Edited while still an editor: this is allowed.' })
      .expect(200);

    await request(t.app.getHttpServer())
      .patch(`/api/v1/projects/${projectId}/members/${member.id}`)
      .set(auth(owner.token))
      .send({ role: 'viewer' })
      .expect(200);

    const denied = await request(t.app.getHttpServer())
      .patch(`/api/v1/context-studio/packages/${pkg.body.data.id}`)
      .set(auth(member.token))
      .send({ compiledInstructions: 'Edited after being downgraded: must be refused.' })
      .expect(403);
    expect(denied.body.error.code).toBe('INSUFFICIENT_PROJECT_ROLE');
  });

  it('rejects usage events that reference another user’s session or handoff', async () => {
    const alice = await registerUser(t, 'usage-a');
    const bob = await registerUser(t, 'usage-b');
    const aliceProject = await createProject(t, alice.token, `Usage ${Date.now()}`);

    const session = await request(t.app.getHttpServer())
      .post('/api/v1/sessions/import')
      .set(auth(alice.token))
      .send({
        platformId: 'generic_markdown',
        title: 'Alice session',
        rawContent: 'User: Always write tests first.\nAssistant: Understood.',
      })
      .expect(201);
    const handoff = await request(t.app.getHttpServer())
      .post('/api/v1/handoffs')
      .set(auth(alice.token))
      .send({
        projectId: aliceProject,
        taskTitle: 'Alice handoff',
        objective: 'Alice only handoff objective',
        provider: 'manual_copy',
        renderedPrompt: 'A reasonably long prompt body for the usage cross-reference test.',
      })
      .expect(201);

    const base = { provider: 'ollama', model: 'llama3.2:1b', measurementSource: 'tokenizer_estimate' };
    const bobEvent = (extra: Record<string, string>) =>
      request(t.app.getHttpServer()).post('/api/v1/usage/events').set(auth(bob.token)).send({ ...base, ...extra });

    expect((await bobEvent({ sessionId: session.body.data.id })).status).toBe(404);
    expect((await bobEvent({ handoffId: handoff.body.data.handoff.id })).status).toBe(404);

    // The owner can still reference their own records.
    await request(t.app.getHttpServer())
      .post('/api/v1/usage/events')
      .set(auth(alice.token))
      .send({ ...base, sessionId: session.body.data.id, handoffId: handoff.body.data.handoff.id })
      .expect(201);
  });
});

// ---------------------------------------------------------------------------------------------
describe('Step 1: secrets are redacted before storage, dispatch and logging', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootApp({ RATE_LIMIT_ENABLED: 'false' });
  });
  afterAll(async () => t.close());

  const SECRET = 'sk_live_abcdefghijklmnopqrstuvwx';
  const DB_PASSWORD = 'Sup3rS3cretValue99';

  it('redacts secrets in manual memories on create and update', async () => {
    const user = await registerUser(t, 'memsecret');
    const created = await request(t.app.getHttpServer())
      .post('/api/v1/memories')
      .set(auth(user.token))
      .send({
        memoryType: 'semantic',
        title: `Payment setup ${SECRET}`,
        content: `Use key ${SECRET} and DB_PASSWORD=${DB_PASSWORD} for local development.`,
      })
      .expect(201);
    const id = created.body.data.id as string;
    const stored = JSON.stringify(created.body.data);
    expect(stored).not.toContain(SECRET);
    expect(stored).not.toContain(DB_PASSWORD);
    expect(created.body.data.content).toContain('[REDACTED');

    const updated = await request(t.app.getHttpServer())
      .patch(`/api/v1/memories/${id}`)
      .set(auth(user.token))
      .send({ content: `Rotated to key ${SECRET} yesterday, still use DB_PASSWORD=${DB_PASSWORD}.` })
      .expect(200);
    expect(JSON.stringify(updated.body.data)).not.toContain(SECRET);
    expect(JSON.stringify(updated.body.data)).not.toContain(DB_PASSWORD);

    const [row] = await t.db.db.select().from(memories).where(eq(memories.id, id));
    expect(`${row?.title} ${row?.content}`).not.toContain(SECRET);
  });

  it('redacts handoff prompts before they are stored and reports how many values were redacted', async () => {
    const user = await registerUser(t, 'handoffsecret');
    const projectId = await createProject(t, user.token, `Secrets ${Date.now()}`);
    const res = await request(t.app.getHttpServer())
      .post('/api/v1/handoffs')
      .set(auth(user.token))
      .send({
        projectId,
        taskTitle: 'Handoff with a pasted secret',
        objective: 'Make sure the secret never leaves the server unredacted',
        provider: 'manual_copy',
        renderedPrompt: `Please deploy. Token: ${SECRET}\nconnection: postgres://app:${DB_PASSWORD}@db.internal/app`,
      })
      .expect(201);

    const handoff = res.body.data.handoff;
    expect(handoff.renderedPrompt).not.toContain(SECRET);
    expect(handoff.renderedPrompt).not.toContain(DB_PASSWORD);
    expect(handoff.deliveryNote).toMatch(/2 secret-like value\(s\) were redacted/);

    const [row] = await t.db.db.select().from(taskHandoffs).where(eq(taskHandoffs.id, handoff.id));
    expect(row?.renderedPrompt).not.toContain(SECRET);

    const [audit] = await t.db.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.resourceId, handoff.id))
      .orderBy(desc(auditLogs.createdAt))
      .limit(1);
    expect(JSON.stringify(audit?.metadata)).toContain('"secretsRedacted":2');
    expect(JSON.stringify(audit?.metadata)).not.toContain(SECRET);
  });

  it('redacts outcome text and the memory suggestions generated from it', async () => {
    const user = await registerUser(t, 'outcomesecret');
    const projectId = await createProject(t, user.token, `Outcome ${Date.now()}`);
    const handoff = await request(t.app.getHttpServer())
      .post('/api/v1/handoffs')
      .set(auth(user.token))
      .send({
        projectId,
        taskTitle: 'Outcome secret task',
        objective: 'A task whose outcome contains secrets',
        provider: 'manual_copy',
        renderedPrompt: 'A reasonably long prompt body for the outcome redaction test.',
      })
      .expect(201);

    const outcome = await request(t.app.getHttpServer())
      .post('/api/v1/outcomes')
      .set(auth(user.token))
      .send({
        taskId: handoff.body.data.task.id,
        outcome: 'success',
        summary: `Fixed the deploy using ${SECRET}`,
        failedApproach: 'Hardcoding credentials',
        errorMessage: `401 Unauthorized for ${SECRET}`,
        workingSolution: `Set DB_PASSWORD=${DB_PASSWORD} through the secret manager`,
        lessonsLearned: `Never paste ${SECRET} into chat`,
        suggestMemories: true,
      })
      .expect(201);

    expect(JSON.stringify(outcome.body.data)).not.toContain(SECRET);
    expect(JSON.stringify(outcome.body.data)).not.toContain(DB_PASSWORD);
    const suggested = outcome.body.data.suggestedMemoryIds as string[];
    expect(suggested.length).toBe(2);
    const rows = await t.db.db.select().from(memories).where(inArray(memories.id, suggested));
    expect(rows.map((r) => `${r.title} ${r.content}`).join(' ')).not.toContain(SECRET);
    expect(rows.map((r) => `${r.title} ${r.content}`).join(' ')).not.toContain(DB_PASSWORD);
  });

  it('never writes secrets that appear in exception messages to the logs', () => {
    const logged: Array<Record<string, unknown>> = [];
    const logger = { error: (obj: Record<string, unknown>) => logged.push(obj) } as never;
    const filter = new AllExceptionsFilter(logger);
    const res = { status: () => ({ json: () => undefined }) };
    const host = {
      switchToHttp: () => ({
        getResponse: () => res,
        getRequest: () => ({ requestId: 'req_test', method: 'POST', url: '/x' }),
      }),
    } as unknown as ArgumentsHost;

    filter.catch(new Error(`connect failed: postgres://app:${DB_PASSWORD}@db.internal/app key=${SECRET}`), host);
    const text = JSON.stringify(logged);
    expect(text).not.toContain(DB_PASSWORD);
    expect(text).not.toContain(SECRET);
    expect(text).toContain('connect failed');
  });
});

// ---------------------------------------------------------------------------------------------
describe('Step 1: Personal DNA — duplicate sessions and repeated analysis', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootApp({ RATE_LIMIT_ENABLED: 'false' });
  });
  afterAll(async () => t.close());

  const importSession = (token: string, title: string, rawContent: string) =>
    request(t.app.getHttpServer())
      .post('/api/v1/sessions/import')
      .set(auth(token))
      .send({ platformId: 'generic_markdown', title, rawContent });
  const analyze = (token: string) =>
    request(t.app.getHttpServer()).post('/api/v1/learning/analyze').set(auth(token)).send({});
  const observations = async (userId: string) =>
    t.db.db.select().from(workstyleObservations).where(eq(workstyleObservations.userId, userId));

  const TRANSCRIPT = [
    'User: Always use strict TypeScript for new modules.',
    'Assistant: Understood.',
    'User: Never use any in public interfaces.',
    'Assistant: Understood.',
  ].join('\n');

  it('analysing the same session repeatedly does not inflate occurrence counts', async () => {
    const user = await registerUser(t, 'learn-idem');
    await importSession(user.token, 'First session', TRANSCRIPT).expect(201);

    const first = await analyze(user.token).expect(200);
    expect(first.body.data.observationsCreatedOrUpdated).toBe(2);
    const second = await analyze(user.token).expect(200);
    const third = await analyze(user.token).expect(200);
    expect(second.body.data.observationsCreatedOrUpdated).toBe(0);
    expect(third.body.data.observationsCreatedOrUpdated).toBe(0);

    const obs = await observations(user.id);
    expect(obs).toHaveLength(2);
    expect(obs.every((o) => o.occurrenceCount === 1)).toBe(true);
    expect(obs.every((o) => o.classification === 'ai_assumption')).toBe(true);
  });

  it('importing the exact same transcript twice returns the existing session and adds no signals', async () => {
    const user = await registerUser(t, 'learn-dup');
    const one = await importSession(user.token, 'Original title', TRANSCRIPT).expect(201);
    const again = await importSession(user.token, 'Re-imported later', TRANSCRIPT).expect(201);
    expect(again.body.data.id).toBe(one.body.data.id);

    const sessionRows = await t.db.db.select().from(aiSessions).where(eq(aiSessions.userId, user.id));
    expect(sessionRows).toHaveLength(1);
    const signalRows = await t.db.db.select().from(aiSessionSignals).where(eq(aiSessionSignals.userId, user.id));
    expect(signalRows).toHaveLength(2);

    await analyze(user.token).expect(200);
    await analyze(user.token).expect(200);
    const obs = await observations(user.id);
    expect(obs.every((o) => o.occurrenceCount === 1)).toBe(true);

    const dupAudit = await t.db.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.userId, user.id))
      .orderBy(desc(auditLogs.createdAt));
    expect(dupAudit.some((a) => a.action === 'session.import.duplicate')).toBe(true);
  });

  it('concurrent imports of the same transcript still create exactly one session', async () => {
    const user = await registerUser(t, 'learn-race');
    const results = await Promise.all(
      Array.from({ length: 4 }, (_, i) => importSession(user.token, `Race ${i}`, TRANSCRIPT)),
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect(new Set(results.map((r) => r.body.data.id)).size).toBe(1);
    const rows = await t.db.db.select().from(aiSessions).where(eq(aiSessions.userId, user.id));
    expect(rows).toHaveLength(1);
  });

  it('still recognises a genuinely repeated instruction across two different sessions', async () => {
    const user = await registerUser(t, 'learn-real');
    await importSession(user.token, 'Monday session', TRANSCRIPT).expect(201);
    await analyze(user.token).expect(200);

    await importSession(
      user.token,
      'Tuesday session',
      'User: Always use strict TypeScript for new modules.\nAssistant: Done.\nUser: Prefer small focused commits.',
    ).expect(201);
    const result = await analyze(user.token).expect(200);
    expect(result.body.data.observationsCreatedOrUpdated).toBe(2);
    await analyze(user.token).expect(200); // idempotent again

    const obs = await observations(user.id);
    const strict = obs.find((o) => o.observation.toLowerCase().includes('strict typescript'));
    expect(strict?.occurrenceCount).toBe(2);
    expect(strict?.classification).toBe('repeated_pattern');
    const never = obs.find((o) => o.observation.toLowerCase().includes('never use any'));
    expect(never?.occurrenceCount).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------
describe('Step 1: Project DNA local scan — API-level protection', () => {
  let sandbox = '';
  let allowed = '';
  let outside = '';

  beforeAll(() => {
    sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'cb-step1-scan-')));
    allowed = join(sandbox, 'allowed');
    outside = join(sandbox, 'outside');
    mkdirSync(join(allowed, 'shop'), { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(allowed, 'shop', 'package.json'), JSON.stringify({ dependencies: { vue: '^3.4.0' } }));
    writeFileSync(join(allowed, 'shop', 'README.md'), '# Shop\nThis is a Vue app. Not React, not NestJS.');
    writeFileSync(join(outside, 'package.json'), JSON.stringify({ dependencies: { react: '^18' } }));
  });
  afterAll(() => rmSync(sandbox, { recursive: true, force: true }));

  it('is disabled (403) when PROJECT_SCAN_ROOTS is not configured', async () => {
    const t = await bootApp({ RATE_LIMIT_ENABLED: 'false' });
    try {
      const user = await registerUser(t, 'scan-off');
      const projectId = await createProject(t, user.token, `Scan off ${Date.now()}`);
      const res = await request(t.app.getHttpServer())
        .post(`/api/v1/projects/${projectId}/dna/analyze`)
        .set(auth(user.token))
        .send({ mode: 'local_readonly', localPath: allowed })
        .expect(403);
      expect(res.body.error.code).toBe('LOCAL_SCAN_DISABLED');
    } finally {
      await t.close();
    }
  });

  it('allows only authorized roots, hides server paths, audits denials and never leaks the requested path', async () => {
    const t = await bootApp({ RATE_LIMIT_ENABLED: 'false', PROJECT_SCAN_ROOTS: allowed });
    try {
      const user = await registerUser(t, 'scan-on');
      const projectId = await createProject(t, user.token, `Scan on ${Date.now()}`);
      const analyze = (localPath: string) =>
        request(t.app.getHttpServer())
          .post(`/api/v1/projects/${projectId}/dna/analyze`)
          .set(auth(user.token))
          .send({ mode: 'local_readonly', localPath });

      for (const bad of [outside, '/', '/etc', '/Library', `${allowed}/../outside`, '/no/such/dir']) {
        const res = await analyze(bad).expect(403);
        expect(res.body.error.code).toBe('LOCAL_PATH_NOT_AUTHORIZED');
        expect(JSON.stringify(res.body)).not.toContain('outside');
      }

      const ok = await analyze(join(allowed, 'shop')).expect(200);
      const dna = ok.body.data;
      expect(dna.latestScan.sourceLabel).toBe('local:allowed/shop');
      expect(JSON.stringify(dna)).not.toContain(sandbox); // no absolute server path in the response
      expect(dna.technologyProfile.frameworks).toEqual(['Vue']);
      expect(dna.technologyProfile.frameworks).not.toContain('React');

      const audits = await t.db.db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.userId, user.id))
        .orderBy(desc(auditLogs.createdAt));
      const denied = audits.filter((a) => a.action === 'project_dna.analyze' && a.outcome === 'denied');
      expect(denied.length).toBe(6);
      expect(JSON.stringify(denied.map((a) => a.metadata))).not.toContain('outside');
    } finally {
      await t.close();
    }
  });
});

describe('Step 1: NotFound helper sanity', () => {
  it('uses a 404 error type for missing references', () => {
    expect(new NotFoundException().getStatus()).toBe(404);
  });
});
