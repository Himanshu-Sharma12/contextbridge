import 'reflect-metadata';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { createAppLogger } from '../src/common/logger/pino-logger';
import { validateEnv } from '../src/config/env';
import { DrizzleService } from '../src/database/drizzle.service';
import { getRequiredTestDatabaseUrl } from './helpers/test-db';
import * as schema from '../src/database/schema';

const TEST_DB_URL = getRequiredTestDatabaseUrl();

describe('Global Search (Real PostgreSQL)', () => {
  let app: INestApplication;
  let drizzleService: DrizzleService;
  let accessToken: string;
  let userId: string;

  beforeAll(async () => {
    const env = validateEnv({
      NODE_ENV: 'test',
      PORT: '3001',
      DATABASE_URL: TEST_DB_URL,
      AUTH_MODE: 'dev',
      DEV_JWT_SECRET: 'test-secret-at-least-32-characters-long',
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

    // Register a user
    const registerRes = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        email: `search-test-${Date.now()}@contextbridge.local`,
        password: 'SearchTestPass123!',
        displayName: 'Search Test User',
      })
      .expect(201);

    userId = registerRes.body.data.user.id;

    // Login to get access token
    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({
        email: registerRes.body.data.user.email,
        password: 'SearchTestPass123!',
      })
      .expect(200);

    accessToken = loginRes.body.data.accessToken;

    // Seed test data directly via DB for deterministic results
    await drizzleService.db.insert(schema.memories).values([
      {
        userId,
        scope: 'global',
        memoryType: 'semantic',
        title: 'TypeScript coding style',
        content: 'Always use strict mode and explicit return types in TypeScript files.',
        origin: 'user_provided',
        status: 'active',
        verificationStatus: 'approved',
        confidence: 1,
        freshnessScore: 1,
      },
      {
        userId,
        scope: 'global',
        memoryType: 'procedural',
        title: 'Database migration workflow',
        content: 'Run drizzle-kit generate then drizzle-kit migrate against the test database.',
        origin: 'user_provided',
        status: 'active',
        verificationStatus: 'approved',
        confidence: 1,
        freshnessScore: 1,
      },
    ]);

    const [ecommProject, mobileProject] = await drizzleService.db
      .insert(schema.projects)
      .values([
        {
          userId,
          name: 'E-commerce Platform',
          slug: 'ecommerce-platform',
          description: 'A full-stack TypeScript e-commerce application with PostgreSQL.',
          status: 'active',
        },
        {
          userId,
          name: 'Mobile App',
          slug: 'mobile-app',
          description: 'React Native mobile application for iOS and Android.',
          status: 'active',
        },
      ])
      .returning();

    await drizzleService.db.insert(schema.projectMembers).values([
      {
        projectId: ecommProject.id,
        userId,
        role: 'owner',
      },
      {
        projectId: mobileProject.id,
        userId,
        role: 'owner',
      },
    ]);

    await drizzleService.db.insert(schema.documents).values([
      {
        userId,
        scope: 'global',
        docType: 'project_doc',
        filename: 'API-Design.md',
        mimeType: 'text/markdown',
        sizeBytes: 1024,
        storageKey: 'test/api-design.md',
        sha256: '0'.repeat(64),
        status: 'active',
      },
    ]);
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('GET /api/v1/search requires authentication', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/search?q=test')
      .expect(401);
  });

  it('GET /api/v1/search returns empty results for no matches', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/search?q=zzzznothingmatches')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);

    expect(res.body.data.query).toBe('zzzznothingmatches');
    expect(res.body.data.items).toEqual([]);
    expect(res.body.data.total).toBe(0);
  });

  it('GET /api/v1/search finds memories by title and content', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/search?q=TypeScript')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);

    expect(res.body.data.total).toBeGreaterThan(0);
    const memoryItem = res.body.data.items.find((i: any) => i.type === 'memory');
    expect(memoryItem).toBeDefined();
    expect(memoryItem.title).toContain('TypeScript');
    expect(memoryItem.url).toMatch(/\/memories\//);
  });

  it('GET /api/v1/search finds projects by name and description', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/search?q=platform')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);

    expect(res.body.data.total).toBeGreaterThan(0);
    const projectItem = res.body.data.items.find((i: any) => i.type === 'project');
    expect(projectItem).toBeDefined();
    expect(projectItem.title).toBe('E-commerce Platform');
    expect(projectItem.url).toMatch(/\/projects\//);
  });

  it('GET /api/v1/search finds documents by filename', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/search?q=API-Design')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);

    expect(res.body.data.total).toBeGreaterThan(0);
    const docItem = res.body.data.items.find((i: any) => i.type === 'document');
    expect(docItem).toBeDefined();
    expect(docItem.title).toBe('API-Design.md');
    expect(docItem.url).toMatch(/\/documents\//);
  });

  it('GET /api/v1/search returns results with correct shape', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/search?q=database')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);

    expect(res.body.data.query).toBe('database');
    expect(Array.isArray(res.body.data.items)).toBe(true);
    expect(typeof res.body.data.total).toBe('number');

    for (const item of res.body.data.items) {
      expect(item).toMatchObject({
        id: expect.any(String),
        type: expect.stringMatching(/^(memory|project|document)$/),
        title: expect.any(String),
        url: expect.any(String),
        updatedAt: expect.any(String),
      });
      expect(['global', 'project', null]).toContain(item.scope);
    }
  });

  it('GET /api/v1/search respects limit parameter', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/search?q=TypeScript&limit=1')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);

    expect(res.body.data.items.length).toBeLessThanOrEqual(1);
  });
});
