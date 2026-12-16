import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { inArray } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { createAppLogger } from '../src/common/logger/pino-logger';
import { validateEnv } from '../src/config/env';
import { DrizzleService } from '../src/database/drizzle.service';
import { projects, users } from '../src/database/schema';
import { getRequiredTestDatabaseUrl } from './helpers/test-db';

const TEST_DB_URL = getRequiredTestDatabaseUrl();

describe('Step 3: Repository Intelligence (Real PostgreSQL contextbridge_test)', () => {
  let app: INestApplication;
  let drizzleService: DrizzleService;
  let scanRoot = '';
  let repoDir = '';
  let vueRepoDir = '';

  const createdUserIds: string[] = [];
  const createdProjectIds: string[] = [];
  let userToken = '';

  beforeAll(async () => {
    scanRoot = realpathSync(mkdtempSync(join(tmpdir(), 'cb-repo-intel-')));
    repoDir = join(scanRoot, 'fullstack-app');
    vueRepoDir = join(scanRoot, 'vue-ignored-secrets');

    // 1. Create a real Git repo with NestJS + React + Drizzle + CI + Security + Tests
    mkdirSync(join(repoDir, 'apps/api/src/modules/orders'), { recursive: true });
    mkdirSync(join(repoDir, 'apps/api/src/database/migrations'), { recursive: true });
    mkdirSync(join(repoDir, 'apps/api/test'), { recursive: true });
    mkdirSync(join(repoDir, 'apps/web/src/features'), { recursive: true });
    mkdirSync(join(repoDir, 'packages/shared'), { recursive: true });
    mkdirSync(join(repoDir, '.github/workflows'), { recursive: true });
    mkdirSync(join(repoDir, 'secrets-ignored'), { recursive: true });

    writeFileSync(join(repoDir, '.gitignore'), 'secrets-ignored/\n.env\n');
    writeFileSync(join(repoDir, '.env'), 'SECRET_KEY=super-secret-never-read\n');
    writeFileSync(join(repoDir, 'secrets-ignored/token.txt'), 'ghp_1234567890abcdef1234567890abcdef1234\n');
    writeFileSync(
      join(repoDir, 'package.json'),
      JSON.stringify({
        name: 'fullstack-saas',
        scripts: { build: 'tsc', test: 'vitest run', typecheck: 'tsc --noEmit' },
        dependencies: {
          '@nestjs/core': '^10.0.0',
          react: '^18.0.0',
          'drizzle-orm': '^0.35.0',
          pg: '^8.0.0',
          helmet: '^8.0.0',
          zod: '^3.23.0',
        },
      }),
    );
    writeFileSync(join(repoDir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true } }));
    writeFileSync(join(repoDir, 'vite.config.ts'), 'export default {};');
    writeFileSync(
      join(repoDir, '.github/workflows/ci.yml'),
      'name: Fullstack CI\non: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n',
    );
    writeFileSync(
      join(repoDir, 'apps/api/src/modules/orders/orders.controller.ts'),
      `import { Controller, Get, Post } from '@nestjs/common';\n@Controller('orders')\nexport class OrdersController {\n  @Get()\n  list() {}\n  @Post('checkout')\n  checkout() {}\n}\n`,
    );
    writeFileSync(
      join(repoDir, 'apps/api/src/database/schema.ts'),
      `import { pgTable, uuid } from 'drizzle-orm/pg-core';\nexport const users = pgTable('users', { id: uuid('id').primaryKey() });\nexport const orders = pgTable('orders', { id: uuid('id').primaryKey() });\n`,
    );
    writeFileSync(join(repoDir, 'apps/api/src/database/migrations/0001_init.sql'), 'CREATE TABLE users (id uuid);');
    writeFileSync(join(repoDir, 'apps/api/test/orders.test.ts'), 'export {};');
    writeFileSync(
      join(repoDir, 'apps/web/src/features/App.tsx'),
      'export function App() { return null; }',
    );
    writeFileSync(join(repoDir, 'packages/shared/index.ts'), 'export const VERSION = 1;');

    execFileSync('git', ['init'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@contextbridge.local'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repoDir });
    execFileSync('git', ['remote', 'add', 'origin', 'https://user:secret-token@github.com/example/repo.git'], {
      cwd: repoDir,
    });
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'feat: initial fullstack repository'], { cwd: repoDir });

    // 2. Regression fixture: Vue repo mentioning React/NestJS in README + ignored secret dir
    mkdirSync(join(vueRepoDir, 'src'), { recursive: true });
    mkdirSync(join(vueRepoDir, 'private-keys'), { recursive: true });
    writeFileSync(join(vueRepoDir, '.gitignore'), 'private-keys/\n');
    writeFileSync(join(vueRepoDir, 'private-keys/id_rsa'), '-----BEGIN RSA PRIVATE KEY-----\nSECRET\n');
    writeFileSync(
      join(vueRepoDir, 'package.json'),
      JSON.stringify({ dependencies: { vue: '^3.4.0' } }),
    );
    writeFileSync(
      join(vueRepoDir, 'README.md'),
      '# Vue App\nWe migrated away from React and NestJS.\n',
    );
    writeFileSync(join(vueRepoDir, 'src/main.ts'), 'console.log("vue");');

    const env = validateEnv({
      NODE_ENV: 'test',
      PORT: '3001',
      DATABASE_URL: TEST_DB_URL,
      AUTH_MODE: 'dev',
      DEV_JWT_SECRET: 'test-repo-intel-secret-at-least-32-characters-long',
      CORS_ORIGIN: 'http://localhost:5173',
      LOG_LEVEL: 'silent',
      PROJECT_SCAN_ROOTS: scanRoot,
    });
    const logger = createAppLogger(env);

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.register({ env, logger })],
    }).compile();

    app = moduleRef.createNestApplication();
    configureApp(app, env, logger);
    await app.init();
    drizzleService = moduleRef.get(DrizzleService);

    const reg = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        email: `repo-intel-${Date.now()}@contextbridge.local`,
        password: 'StrongPassword123!',
        displayName: 'Repo Intel User',
      })
      .expect(201);
    createdUserIds.push(reg.body.data.user.id);
    userToken = reg.body.data.accessToken;
  });

  afterAll(async () => {
    if (createdProjectIds.length > 0) {
      await drizzleService.db.delete(projects).where(inArray(projects.id, createdProjectIds));
    }
    if (createdUserIds.length > 0) {
      await drizzleService.db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await app?.close();
    if (scanRoot) rmSync(scanRoot, { recursive: true, force: true });
  });

  it('discovers Git metadata (credential-scrubbed), API routes, Drizzle schema/migrations, CI/tests, security controls, classification, and incremental hashes', async () => {
    const projRes = await request(app.getHttpServer())
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ name: 'Fullstack Repo Intel' })
      .expect(201);
    const projectId = projRes.body.data.id as string;
    createdProjectIds.push(projectId);

    const res1 = await request(app.getHttpServer())
      .post(`/api/v1/projects/${projectId}/dna/analyze`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ mode: 'local_readonly', localPath: repoDir })
      .expect(200);

    const intel = res1.body.data.repositoryIntelligence;
    expect(intel).toBeDefined();

    // 1. Git discovery + credential scrubbing
    expect(intel.gitInfo.isGitRepo).toBe(true);
    expect(intel.gitInfo.recentCommits[0].subject).toContain('initial fullstack repository');
    expect(JSON.stringify(intel.gitInfo.remotes)).not.toContain('secret-token');
    expect(JSON.stringify(intel.gitInfo.remotes)).toContain('[REDACTED]@github.com');

    // 2. API routes
    expect(intel.apiRoutes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ method: 'GET', path: '/orders', framework: 'NestJS' }),
        expect.objectContaining({ method: 'POST', path: '/orders/checkout', framework: 'NestJS' }),
      ]),
    );

    // 3. Database & migrations
    expect(intel.databaseInfo.orms).toContain('Drizzle ORM');
    expect(intel.databaseInfo.tablesOrModels).toEqual(expect.arrayContaining(['users', 'orders']));
    expect(intel.databaseInfo.migrationFilesCount).toBe(1);

    // 4. Tooling, tests, CI
    expect(intel.toolingAndCi.testFiles).toContain('apps/api/test/orders.test.ts');
    expect(intel.toolingAndCi.scripts).toEqual(expect.arrayContaining(['build', 'test', 'typecheck']));
    expect(intel.toolingAndCi.buildTools).toContain('Vite');
    expect(intel.toolingAndCi.ciWorkflows).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'Fullstack CI' })]),
    );

    // 5. Security controls (without exposing secrets)
    expect(
      intel.securityFindings.some((f: { title: string }) => f.title.includes('Helmet')),
    ).toBe(true);
    expect(JSON.stringify(res1.body.data)).not.toContain('super-secret-never-read');
    expect(JSON.stringify(res1.body.data)).not.toContain('ghp_1234567890abcdef');

    // 6. Architecture layers & classification
    expect(intel.architectureLayers.frontendModules.length).toBeGreaterThanOrEqual(1);
    expect(intel.architectureLayers.backendModules.length).toBeGreaterThanOrEqual(1);
    expect(intel.architectureLayers.sharedModules.length).toBeGreaterThanOrEqual(1);
    expect(intel.classification.primaryType).toBe('full-stack');
    expect(intel.classification.tags).toContain('saas');

    // 7. Second scan reuses unchanged files via content hashes
    const res2 = await request(app.getHttpServer())
      .post(`/api/v1/projects/${projectId}/dna/analyze`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ mode: 'local_readonly', localPath: repoDir })
      .expect(200);
    const intel2 = res2.body.data.repositoryIntelligence;
    expect(intel2.incrementalStats.reusedUnchangedFiles).toBe(intel2.incrementalStats.totalFiles);
    expect(intel2.incrementalStats.newlyAnalyzedFiles).toBe(0);
  });

  it('regression: avoids Vue-vs-React README false positives and ignores secret directories', async () => {
    const projRes = await request(app.getHttpServer())
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ name: 'Vue Regression Check' })
      .expect(201);
    const projectId = projRes.body.data.id as string;
    createdProjectIds.push(projectId);

    const res = await request(app.getHttpServer())
      .post(`/api/v1/projects/${projectId}/dna/analyze`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ mode: 'local_readonly', localPath: vueRepoDir })
      .expect(200);

    expect(res.body.data.technologyProfile.frameworks).toContain('Vue');
    expect(res.body.data.technologyProfile.frameworks).not.toContain('React');
    expect(res.body.data.technologyProfile.frameworks).not.toContain('NestJS');
    expect(res.body.data.repositoryIntelligence.classification.primaryType).toBe('frontend');
    expect(JSON.stringify(res.body.data)).not.toContain('BEGIN RSA PRIVATE KEY');
  });
});
