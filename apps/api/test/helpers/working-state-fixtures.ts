import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { inArray, sql } from 'drizzle-orm';
import request from 'supertest';
import { expect } from 'vitest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { createAppLogger } from '../../src/common/logger/pino-logger';
import { validateEnv } from '../../src/config/env';
import { DrizzleService } from '../../src/database/drizzle.service';
import { memories, projects, users } from '../../src/database/schema';
import { getRequiredTestDatabaseUrl } from './test-db';

export const TEST_DB_URL = getRequiredTestDatabaseUrl();
export const PASSWORD = 'StrongPassword123!';

export interface TestApp {
  app: INestApplication;
  db: DrizzleService;
  userIds: string[];
  projectIds: string[];
  tempDirs: string[];
  close: () => Promise<void>;
}

export async function expectConnectedToTestDatabase(t: TestApp): Promise<void> {
  const { rows } = await t.db.db.execute<{ name: string }>(sql`select current_database() as name`);
  const configuredName = decodeURIComponent(new URL(TEST_DB_URL).pathname.slice(1));
  expect(rows[0]?.name).toBe(configuredName);
}

/** Boots the whole API against the dedicated test database (never the development one). */
export async function bootApp(overrides: Record<string, string> = {}): Promise<TestApp> {
  const env = validateEnv({
    NODE_ENV: 'test',
    PORT: '3001',
    DATABASE_URL: TEST_DB_URL,
    AUTH_MODE: 'dev',
    DEV_JWT_SECRET: 'working-state-test-secret-at-least-32-characters',
    CORS_ORIGIN: 'http://localhost:5173',
    LOG_LEVEL: 'silent',
    DOCUMENT_STORAGE_DIR: join(tmpdir(), 'contextbridge-ws-test-storage'),
    RATE_LIMIT_ENABLED: 'false',
    // Point local-model dispatch at a closed port so tests never reach a real Ollama daemon.
    OLLAMA_BASE_URL: 'http://127.0.0.1:9',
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

  const userIds: string[] = [];
  const projectIds: string[] = [];
  const tempDirs: string[] = [];
  return {
    app,
    db,
    userIds,
    projectIds,
    tempDirs,
    close: async () => {
      if (projectIds.length > 0) await db.db.delete(projects).where(inArray(projects.id, projectIds));
      if (userIds.length > 0) {
        await db.db.delete(memories).where(inArray(memories.userId, userIds));
        await db.db.delete(users).where(inArray(users.id, userIds));
      }
      await app.close();
      for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
    },
  };
}

let counter = 0;
export async function registerUser(
  t: TestApp,
  label: string,
): Promise<{ id: string; token: string; email: string }> {
  const email = `ws-${label}-${Date.now()}-${counter++}@contextbridge.local`;
  const res = await request(t.app.getHttpServer())
    .post('/api/v1/auth/register')
    .send({ email, password: PASSWORD })
    .expect(201);
  t.userIds.push(res.body.data.user.id);
  return { id: res.body.data.user.id, token: res.body.data.accessToken, email };
}

export async function createProject(t: TestApp, token: string, name: string): Promise<string> {
  const res = await request(t.app.getHttpServer())
    .post('/api/v1/projects')
    .set('Authorization', `Bearer ${token}`)
    .send({ name: `${name} ${Date.now()}-${counter++}` })
    .expect(201);
  t.projectIds.push(res.body.data.id);
  return res.body.data.id as string;
}

export const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

/** Thin typed wrapper so tests read as `api.post(path, body)`. */
export function client(t: TestApp, token: string) {
  const srv = () => t.app.getHttpServer();
  return {
    get: (path: string) => request(srv()).get(`/api/v1${path}`).set(auth(token)),
    post: (path: string, body: unknown = {}) => request(srv()).post(`/api/v1${path}`).set(auth(token)).send(body as object),
    patch: (path: string, body: unknown = {}) => request(srv()).patch(`/api/v1${path}`).set(auth(token)).send(body as object),
    put: (path: string, body: unknown = {}) => request(srv()).put(`/api/v1${path}`).set(auth(token)).send(body as object),
    delete: (path: string) => request(srv()).delete(`/api/v1${path}`).set(auth(token)),
  };
}

export async function addMember(
  t: TestApp,
  ownerToken: string,
  projectId: string,
  userId: string,
  role: 'viewer' | 'editor',
): Promise<void> {
  await request(t.app.getHttpServer())
    .post(`/api/v1/projects/${projectId}/members`)
    .set(auth(ownerToken))
    .send({ userId, role })
    .expect(201);
}

// ---------------------------------------------------------------------------------------------
// Real git repositories for the repository-refresh tests
// ---------------------------------------------------------------------------------------------

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1' },
  }).trim();
}

export function writeFile(root: string, relative: string, content: string): void {
  const full = join(root, relative);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

/** Creates an empty scan root (a temp directory the API may be authorized to read). */
export function createScanRoot(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), 'cb-ws-root-')));
}

/** Creates a scan root containing one committed git repository. */
export function createGitRepo(t: TestApp, name = 'app'): { scanRoot: string; repo: string } {
  const scanRoot = createScanRoot();
  t.tempDirs.push(scanRoot);
  return { scanRoot, repo: initGitRepoIn(scanRoot, name) };
}

export function initGitRepoIn(scanRoot: string, name = 'app'): string {
  const repo = join(scanRoot, name);
  mkdirSync(repo, { recursive: true });
  git(repo, '-c', 'init.defaultBranch=main', 'init', '-q');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test User');
  git(repo, 'config', 'commit.gpgsign', 'false');
  writeFile(repo, 'package.json', JSON.stringify({ name, scripts: { test: 'vitest run' } }));
  writeFile(repo, 'src/index.ts', 'export const one = 1;\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'initial commit');
  return repo;
}
