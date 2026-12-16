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

const TEST_DB_URL = getRequiredTestDatabaseUrl();

describe('Backend Foundation & Health Endpoints (Real PostgreSQL)', () => {
  let app: INestApplication;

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
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('GET /api/v1/health/live returns standard envelope and requestId', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/health/live')
      .set('x-request-id', 'req_custom_123456')
      .expect(200);

    expect(res.headers['x-request-id']).toBe('req_custom_123456');
    expect(res.body.data).toMatchObject({
      status: 'ok',
      service: 'contextbridge-api',
    });
    expect(typeof res.body.data.uptimeSeconds).toBe('number');
    expect(res.body.meta.requestId).toBe('req_custom_123456');
    expect(typeof res.body.meta.timestamp).toBe('string');
  });

  it('GET /api/v1/health/ready verifies live PostgreSQL and pgvector extension', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health/ready').expect(200);

    expect(res.body.data).toEqual({
      status: 'ready',
      database: 'up',
      pgvector: 'installed',
    });
    expect(res.body.meta.requestId).toMatch(/^req_/);
  });

  it('returns standardized error envelope for unknown routes', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/nonexistent').expect(404);

    expect(res.body.error).toMatchObject({
      code: 'NOT_FOUND',
      requestId: expect.stringMatching(/^req_/),
    });
    expect(typeof res.body.error.message).toBe('string');
  });

  it('disables Swagger /api/docs when NODE_ENV is not development', async () => {
    await request(app.getHttpServer()).get('/api/docs').expect(404);
  });

  it('enables Swagger /api/docs when NODE_ENV is development', async () => {
    const devEnv = validateEnv({
      NODE_ENV: 'development',
      PORT: '3001',
      DATABASE_URL: TEST_DB_URL,
      AUTH_MODE: 'dev',
      DEV_JWT_SECRET: 'dev-secret-at-least-32-characters-long',
      CORS_ORIGIN: 'http://localhost:5173',
      LOG_LEVEL: 'silent',
    });
    const logger = createAppLogger(devEnv);

    const devModule = await Test.createTestingModule({
      imports: [AppModule.register({ env: devEnv, logger })],
    }).compile();

    const devApp = devModule.createNestApplication();
    configureApp(devApp, devEnv, logger);
    await devApp.init();

    try {
      const res = await request(devApp.getHttpServer()).get('/api/docs-json').expect(200);
      expect(res.body.openapi).toBeDefined();
      expect(res.body.paths['/api/v1/health/live']).toBeDefined();
      expect(res.body.paths['/api/v1/health/ready']).toBeDefined();
    } finally {
      await devApp.close();
    }
  });

  it('GET /api/v1/health/ready returns 503 when database is down', async () => {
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

    const degradedModule = await Test.createTestingModule({
      imports: [AppModule.register({ env, logger })],
    })
      .overrideProvider(DrizzleService)
      .useValue({
        checkReadiness: async () => ({ database: 'down', pgvector: 'unknown' }),
      })
      .compile();

    const degradedApp = degradedModule.createNestApplication();
    configureApp(degradedApp, env, logger);
    await degradedApp.init();

    try {
      const res = await request(degradedApp.getHttpServer())
        .get('/api/v1/health/ready')
        .expect(503);
      expect(res.body.error).toMatchObject({
        code: 'SERVICE_UNAVAILABLE',
        message: 'Database or pgvector extension is not ready',
        details: [
          { field: 'database', reason: 'down' },
          { field: 'pgvector', reason: 'unknown' },
        ],
      });
    } finally {
      await degradedApp.close();
    }
  });
});
