import 'reflect-metadata';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { eq, inArray } from 'drizzle-orm';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { createAppLogger } from '../src/common/logger/pino-logger';
import { validateEnv } from '../src/config/env';
import { DrizzleService } from '../src/database/drizzle.service';
import { auditLogs, userPreferences, users } from '../src/database/schema';
import { DevLocalAuthAdapter } from '../src/modules/auth/dev-local-auth.adapter';
import { getRequiredTestDatabaseUrl } from './helpers/test-db';

const TEST_DB_URL = getRequiredTestDatabaseUrl();

const TEST_JWT_SECRET = 'test-auth-secret-at-least-32-characters-long';

describe('Dev-Only Local Authentication & User Preferences (Real PostgreSQL)', () => {
  let app: INestApplication;
  let drizzleService: DrizzleService;
  const createdUserIds: string[] = [];
  const runSuffix = Date.now();
  const emailA = `auth-test-a-${runSuffix}@contextbridge.local`;
  const emailB = `auth-test-b-${runSuffix}@contextbridge.local`;

  beforeAll(async () => {
    const env = validateEnv({
      NODE_ENV: 'test',
      PORT: '3001',
      DATABASE_URL: TEST_DB_URL,
      AUTH_MODE: 'dev',
      DEV_JWT_SECRET: TEST_JWT_SECRET,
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
  });

  afterAll(async () => {
    if (drizzleService && createdUserIds.length > 0) {
      await drizzleService.db.delete(auditLogs).where(inArray(auditLogs.userId, createdUserIds));
      await drizzleService.db.delete(users).where(inArray(users.id, createdUserIds));
    }
    if (app) {
      await app.close();
    }
  });

  it('refuses to instantiate DevLocalAuthAdapter when NODE_ENV=production', () => {
    const prodLikeEnv = {
      NODE_ENV: 'production' as const,
      PORT: 3001,
      DATABASE_URL: TEST_DB_URL,
      AUTH_MODE: 'supabase' as const,
      DEV_JWT_SECRET: TEST_JWT_SECRET,
      CORS_ORIGIN: 'https://app.contextbridge.local',
      LOG_LEVEL: 'info' as const,
      DOCUMENT_STORAGE_DIR: '/tmp/contextbridge-storage',
      EMBEDDING_PROVIDER: 'disabled' as const,
      EMBEDDING_TIMEOUT_MS: 10000,
      EMBEDDING_MAX_RETRIES: 2,
      PROJECT_SCAN_ROOTS: [] as string[],
      RATE_LIMIT_ENABLED: true,
      PROJECT_EXPORT_WRITE_ENABLED: false,
      OLLAMA_BASE_URL: 'http://127.0.0.1:11434',
      OLLAMA_TIMEOUT_MS: 15000,
    };

    expect(() => new DevLocalAuthAdapter(prodLikeEnv, drizzleService)).toThrow(
      /cannot be instantiated in production/,
    );
  });

  it('registers a user, prevents duplicate email, and enforces payload validation', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email: 'not-an-email', password: 'short' })
      .expect(400);

    const registerRes = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        email: emailA,
        password: 'StrongPassword123!',
        displayName: 'Alice Architect',
      })
      .expect(201);

    expect(registerRes.body.data.tokenType).toBe('Bearer');
    expect(typeof registerRes.body.data.accessToken).toBe('string');
    expect(registerRes.body.data.user).toMatchObject({
      email: emailA,
      displayName: 'Alice Architect',
      status: 'active',
      roles: ['user'],
    });
    expect(registerRes.body.data.user.passwordHash).toBeUndefined();

    createdUserIds.push(registerRes.body.data.user.id);

    const dupRes = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        email: emailA.toUpperCase(),
        password: 'StrongPassword123!',
      })
      .expect(409);

    expect(dupRes.body.error.code).toBe('EMAIL_ALREADY_EXISTS');
  });

  it('logs in with valid credentials and returns identical generic error for invalid password or unknown email', async () => {
    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: emailA, password: 'StrongPassword123!' })
      .expect(200);

    expect(loginRes.body.data.accessToken).toBeTruthy();

    const wrongPassRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: emailA, password: 'WrongPassword999!' })
      .expect(401);

    const unknownEmailRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: `unknown-${runSuffix}@contextbridge.local`, password: 'WrongPassword999!' })
      .expect(401);

    expect(wrongPassRes.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(wrongPassRes.body.error.message).toBe('Invalid email or password');
    expect(unknownEmailRes.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(unknownEmailRes.body.error.message).toBe('Invalid email or password');
  });

  it('protects /auth/me, rejects missing/tampered/expired tokens, and accepts valid Bearer token', async () => {
    await request(app.getHttpServer()).get('/api/v1/auth/me').expect(401);

    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', 'Bearer malformed.token')
      .expect(401);

    // Expired JWT signed with TEST_JWT_SECRET
    const now = Math.floor(Date.now() / 1000);
    const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const p = Buffer.from(
      JSON.stringify({
        sub: createdUserIds[0],
        email: emailA,
        roles: ['user'],
        iss: 'contextbridge-dev-auth',
        iat: now - 7200,
        exp: now - 3600,
      }),
    ).toString('base64url');
    const sig = createHmac('sha256', TEST_JWT_SECRET).update(`${h}.${p}`).digest('base64url');

    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${h}.${p}.${sig}`)
      .expect(401);

    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: emailA, password: 'StrongPassword123!' })
      .expect(200);

    const meRes = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${loginRes.body.data.accessToken}`)
      .expect(200);

    expect(meRes.body.data).toMatchObject({
      id: createdUserIds[0],
      email: emailA,
      displayName: 'Alice Architect',
    });
  });

  it('enforces user isolation on PATCH /api/v1/users/me/preferences and records audit logs cleanly', async () => {
    const regB = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email: emailB, password: 'AnotherStrongPassword1!' })
      .expect(201);

    const userBId = regB.body.data.user.id as string;
    createdUserIds.push(userBId);

    const loginA = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: emailA, password: 'StrongPassword123!' })
      .expect(200);

    const tokenA = loginA.body.data.accessToken as string;

    // Unauthenticated preferences update must fail
    await request(app.getHttpServer())
      .patch('/api/v1/users/me/preferences')
      .send({ theme: 'dark' })
      .expect(401);

    // User A updates preferences
    const prefRes = await request(app.getHttpServer())
      .patch('/api/v1/users/me/preferences')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        theme: 'dark',
        defaultExplanationDepth: 'advanced',
        privacySettings: { allowWorkstyleObservation: false },
      })
      .expect(200);

    expect(prefRes.body.data).toEqual({
      theme: 'dark',
      defaultExplanationDepth: 'advanced',
      privacySettings: {
        allowWorkstyleObservation: false,
        requireApprovalForMemoryPromotion: true,
        redactDetectedSecretsOnImport: true,
      },
    });

    // User B preferences must remain untouched at defaults
    const [prefsB] = await drizzleService.db
      .select()
      .from(userPreferences)
      .where(eq(userPreferences.userId, userBId));

    expect(prefsB?.theme).toBe('system');
    expect(prefsB?.defaultExplanationDepth).toBe('intermediate');
    expect(prefsB?.privacySettings.allowWorkstyleObservation).toBe(true);

    // Logout
    const logoutRes = await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);

    expect(logoutRes.body.data).toMatchObject({
      loggedOut: true,
      mode: 'stateless_client_discard',
    });

    // Verify audit logs for User A exist and contain no secrets/passwords/tokens
    const logs = await drizzleService.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.userId, createdUserIds[0]!));

    const actions = logs.map((l) => l.action);
    expect(actions).toContain('auth.register');
    expect(actions).toContain('auth.login');
    expect(actions).toContain('user.preferences.update');
    expect(actions).toContain('auth.logout');

    const serializedLogs = JSON.stringify(logs);
    expect(serializedLogs).not.toContain('StrongPassword123!');
    expect(serializedLogs).not.toContain(tokenA);
    expect(serializedLogs).not.toContain(TEST_JWT_SECRET);
  });

  it('supports HttpOnly cookie sessions, enforces double-submit CSRF on mutations, and clears cookies on logout', async () => {
    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: emailA, password: 'StrongPassword123!' })
      .expect(200);

    const setCookies = loginRes.headers['set-cookie'] as unknown as string[] | undefined;
    expect(setCookies).toBeDefined();
    const accessCookie = setCookies!.find((c) => c.startsWith('cb_access_token='));
    const csrfCookie = setCookies!.find((c) => c.startsWith('cb_csrf_token='));
    expect(accessCookie).toContain('HttpOnly');
    expect(accessCookie).toContain('SameSite=Lax');
    expect(csrfCookie).toBeDefined();

    const accessPair = accessCookie!.split(';')[0]!;
    const csrfPair = csrfCookie!.split(';')[0]!;
    const csrfValue = decodeURIComponent(csrfPair.split('=')[1]!);
    const cookieHeader = `${accessPair}; ${csrfPair}`;

    // Cookie-authenticated GET /auth/me & GET /users/me/preferences succeed without CSRF header
    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Cookie', cookieHeader)
      .expect(200);

    const prefsGet = await request(app.getHttpServer())
      .get('/api/v1/users/me/preferences')
      .set('Cookie', cookieHeader)
      .expect(200);
    expect(prefsGet.body.data.theme).toBe('dark');

    // Cookie-authenticated PATCH without X-CSRF-Token must be rejected with 403
    const csrfFail = await request(app.getHttpServer())
      .patch('/api/v1/users/me/preferences')
      .set('Cookie', cookieHeader)
      .send({ theme: 'light' })
      .expect(403);
    expect(csrfFail.body.error.code).toBe('CSRF_INVALID');

    // Cookie-authenticated PATCH with matching X-CSRF-Token succeeds
    const csrfOk = await request(app.getHttpServer())
      .patch('/api/v1/users/me/preferences')
      .set('Cookie', cookieHeader)
      .set('X-CSRF-Token', csrfValue)
      .send({ theme: 'light' })
      .expect(200);
    expect(csrfOk.body.data.theme).toBe('light');

    // Logout clears both cookies
    const logoutRes = await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Cookie', cookieHeader)
      .set('X-CSRF-Token', csrfValue)
      .expect(200);

    const clearedCookies = logoutRes.headers['set-cookie'] as unknown as string[] | undefined;
    expect(clearedCookies?.some((c) => c.startsWith('cb_access_token=;') && c.includes('Max-Age=0'))).toBe(true);
    expect(clearedCookies?.some((c) => c.startsWith('cb_csrf_token=;') && c.includes('Max-Age=0'))).toBe(true);
  });
});
