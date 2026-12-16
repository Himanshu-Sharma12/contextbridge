import 'reflect-metadata';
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
import { memories, projects, users } from '../src/database/schema';
import { getRequiredTestDatabaseUrl } from './helpers/test-db';

const TEST_DB_URL = getRequiredTestDatabaseUrl();

describe('Universal Personal AI Intelligence Layer (Real PostgreSQL)', () => {
  let app: INestApplication;
  let drizzleService: DrizzleService;
  const createdUserIds: string[] = [];
  const createdProjectIds: string[] = [];
  let userToken = '';
  let userId = '';

  beforeAll(async () => {
    const env = validateEnv({
      NODE_ENV: 'test',
      PORT: '3001',
      DATABASE_URL: TEST_DB_URL,
      AUTH_MODE: 'dev',
      DEV_JWT_SECRET: 'test-universal-intel-secret-at-least-32-chars',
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

    const reg = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        email: `universal-${Date.now()}@contextbridge.local`,
        password: 'StrongPassword123!',
        displayName: 'Universal User',
      })
      .expect(201);
    userId = reg.body.data.user.id;
    userToken = reg.body.data.accessToken;
    createdUserIds.push(userId);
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
  });

  it('ingests multi-platform sessions with secret redaction, evolves repeated patterns, detects cross-project patterns, and prepares continuity context', async () => {
    // 1. Platform catalog lists honest capabilities
    const platformsRes = await request(app.getHttpServer())
      .get('/api/v1/platforms')
      .set('Authorization', `Bearer ${userToken}`)
      .expect(200);
    expect(platformsRes.body.data.length).toBeGreaterThanOrEqual(5);

    // 2. Import ChatGPT export + Claude Code JSONL (with secret that must be redacted)
    const chatGptPayload = JSON.stringify({
      messages: [
        {
          role: 'user',
          content: 'Always use parameterized SQL queries and strict TypeScript.',
        },
        { role: 'assistant', content: 'Understood.' },
      ],
    });
    await request(app.getHttpServer())
      .post('/api/v1/sessions/import')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        platformId: 'chatgpt_export',
        title: 'Planning in ChatGPT',
        taskType: 'planning',
        modelUsed: 'gpt-4o',
        rawContent: chatGptPayload,
      })
      .expect(201);

    const claudeJsonl = [
      JSON.stringify({
        type: 'user',
        message: {
          role: 'user',
          content: 'Always use parameterized SQL queries and strict TypeScript.\nKey: sk-proj-1234567890abcdef1234567890',
        },
      }),
      JSON.stringify({
        type: 'assistant',
        message: {
          role: 'assistant',
          model: 'claude-sonnet-4',
          content: 'Done.',
          usage: { input_tokens: 120, output_tokens: 45, cache_read_input_tokens: 20 },
        },
      }),
    ].join('\n');

    const claudeSess = await request(app.getHttpServer())
      .post('/api/v1/sessions/import')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        platformId: 'claude_code_jsonl',
        title: 'Coding in Claude Code',
        taskType: 'coding',
        rawContent: claudeJsonl,
        unresolvedIssues: ['Add pagination to /sessions endpoint'],
      })
      .expect(201);

    expect(JSON.stringify(claudeSess.body.data)).not.toContain('sk-proj-1234567890abcdef1234567890');
    expect(claudeSess.body.data.modelUsed).toBe('claude-sonnet-4');

    // 3. Create 2 projects with overlapping React + TypeScript DNA
    const createProj = async (name: string) => {
      const p = await request(app.getHttpServer())
        .post('/api/v1/projects')
        .set('Authorization', `Bearer ${userToken}`)
        .send({ name })
        .expect(201);
      const id = p.body.data.id as string;
      createdProjectIds.push(id);
      await request(app.getHttpServer())
        .post(`/api/v1/projects/${id}/dna/analyze`)
        .set('Authorization', `Bearer ${userToken}`)
        .send({
          mode: 'inline_files',
          files: [
            {
              path: 'package.json',
              content: JSON.stringify({ dependencies: { react: '^18.0.0' } }),
            },
            {
              path: 'tsconfig.json',
              content: JSON.stringify({ compilerOptions: { strict: true } }),
            },
          ],
        })
        .expect(200);
      return id;
    };

    const proj1 = await createProj('React App One');
    await createProj('React App Two');

    // 4. Run Universal Learning Analysis -> repeated_pattern + cross_project_patterns
    const analyzeRes = await request(app.getHttpServer())
      .post('/api/v1/learning/analyze')
      .set('Authorization', `Bearer ${userToken}`)
      .expect(200);
    expect(analyzeRes.body.data.paused).toBe(false);
    expect(analyzeRes.body.data.observationsCreatedOrUpdated).toBeGreaterThanOrEqual(2);
    expect(analyzeRes.body.data.crossProjectPatternsDetected).toBeGreaterThanOrEqual(1);

    const profileSnap = await request(app.getHttpServer())
      .get('/api/v1/personal-intelligence')
      .set('Authorization', `Bearer ${userToken}`)
      .expect(200);
    const repeated = profileSnap.body.data.observations.find(
      (o: { classification: string; occurrenceCount: number }) =>
        o.classification === 'repeated_pattern' && o.occurrenceCount >= 2,
    );
    expect(repeated).toBeDefined();

    const patternsRes = await request(app.getHttpServer())
      .get('/api/v1/cross-project/patterns')
      .set('Authorization', `Bearer ${userToken}`)
      .expect(200);
    expect(patternsRes.body.data.length).toBeGreaterThanOrEqual(1);
    const reactPattern = patternsRes.body.data[0];

    await request(app.getHttpServer())
      .post(`/api/v1/cross-project/patterns/${reactPattern.id}/review`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ action: 'approve' })
      .expect(200);

    // 5. Workspace recommendations for a new React workspace
    const wsRec = await request(app.getHttpServer())
      .post('/api/v1/workspace/recommendations')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ languages: ['TypeScript'], frameworks: ['React'], taskType: 'coding' })
      .expect(200);
    expect(wsRec.body.data.similarProjects.length).toBe(2);
    expect(wsRec.body.data.reusablePatterns.length).toBeGreaterThanOrEqual(1);

    // 6. Token intelligence & Model Preferences & Session Continuity
    await request(app.getHttpServer())
      .put('/api/v1/models/preferences')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        taskType: 'planning',
        preferredProvider: 'openai',
        preferredModel: 'gpt-4o',
      })
      .expect(200);

    const recModel = await request(app.getHttpServer())
      .get('/api/v1/models/recommend?taskType=planning')
      .set('Authorization', `Bearer ${userToken}`)
      .expect(200);
    expect(recModel.body.data.recommendedModel).toBe('gpt-4o');
    expect(recModel.body.data.isUserConfigured).toBe(true);

    const usageSummary = await request(app.getHttpServer())
      .get('/api/v1/usage/summary')
      .set('Authorization', `Bearer ${userToken}`)
      .expect(200);
    expect(usageSummary.body.data.byMeasurementSource.imported_metadata).toBe(1);
    expect(usageSummary.body.data.totalInputTokens).toBeGreaterThanOrEqual(120);

    const packet = await request(app.getHttpServer())
      .post('/api/v1/sessions/prepare-context')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        projectId: proj1,
        targetPlatform: 'cursor',
        taskType: 'coding',
        taskObjective: 'Continue pagination work from Claude session',
      })
      .expect(200);
    expect(packet.body.data.renderedContext).toContain('Continue pagination work');

    // 7. Pause learning & Export & Delete learned data
    await request(app.getHttpServer())
      .patch('/api/v1/learning/settings')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ learningPaused: true })
      .expect(200);

    const pausedAnalyze = await request(app.getHttpServer())
      .post('/api/v1/learning/analyze')
      .set('Authorization', `Bearer ${userToken}`)
      .expect(200);
    expect(pausedAnalyze.body.data.paused).toBe(true);

    const exported = await request(app.getHttpServer())
      .get('/api/v1/learning/export')
      .set('Authorization', `Bearer ${userToken}`)
      .expect(200);
    expect(exported.body.data.sessions.length).toBe(2);

    await request(app.getHttpServer())
      .delete('/api/v1/learning/data')
      .set('Authorization', `Bearer ${userToken}`)
      .expect(200);
  });
});
