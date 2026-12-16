#!/usr/bin/env node
/**
 * Repeatable, isolated MVP demo seeder for ContextBridge.
 * Refuses to run against the `contextbridge` development database.
 *
 * Usage:
 *   TEST_DATABASE_URL=... node scripts/demo-seed.mjs
 *   TEST_DATABASE_URL=... node scripts/demo-seed.mjs --reset
 */
import { createRequire } from 'node:module';
import { randomUUID, scryptSync, randomBytes } from 'node:crypto';

const require = createRequire(new URL('../apps/api/package.json', import.meta.url));
const { Client } = require('pg');

const DEMO_EMAIL = 'demo@contextbridge.local';
const DEMO_PASS = 'DemoPass123!';
const RESET_ONLY = process.argv.includes('--reset');

const dbUrl = process.env.TEST_DATABASE_URL || process.env.DEMO_DATABASE_URL;
if (!dbUrl) {
  console.error('ERROR: Set TEST_DATABASE_URL (or DEMO_DATABASE_URL) pointing to contextbridge_test.');
  process.exit(1);
}

const parsed = new URL(dbUrl);
const dbName = parsed.pathname.replace(/^\//, '');
if (dbName === 'contextbridge') {
  console.error('REFUSED: demo-seed.mjs will never modify the contextbridge development database.');
  process.exit(1);
}

function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

const client = new Client({ connectionString: dbUrl });
await client.connect();

try {
  // Always clean up prior demo user + their owned projects first
  const existing = await client.query('SELECT id FROM users WHERE email = $1', [DEMO_EMAIL]);
  if (existing.rows.length > 0) {
    const oldUserId = existing.rows[0].id;
    await client.query('DELETE FROM memory_versions WHERE changed_by = $1', [oldUserId]);
    await client.query('DELETE FROM projects WHERE user_id = $1', [oldUserId]);
    await client.query('DELETE FROM users WHERE id = $1', [oldUserId]);
    console.log(`Removed existing demo user (${oldUserId}) and cascaded demo data.`);
  }

  if (RESET_ONLY) {
    console.log('Demo reset complete.');
    process.exit(0);
  }

  const userId = randomUUID();
  const projectId = randomUUID();
  const scanId = randomUUID();
  const taskId = randomUUID();
  const pricingId = randomUUID();
  const budgetId = randomUUID();
  const now = new Date();
  const daysAgo = (d) => new Date(now.getTime() - d * 86_400_000);

  await client.query(
    `INSERT INTO users (id, auth_provider_id, email, password_hash, status) VALUES ($1, $2, $3, $4, 'active')`,
    [userId, `dev:${userId}`, DEMO_EMAIL, hashPassword(DEMO_PASS)],
  );
  await client.query(
    `INSERT INTO user_profiles (user_id, display_name, role_title) VALUES ($1, 'Demo Developer', 'Senior Full-Stack Engineer')`,
    [userId],
  );
  await client.query(
    `INSERT INTO personal_identity_profiles (user_id, summary, primary_languages, preferred_stack, tools, confirmed_instructions)
     VALUES ($1, 'Full-stack TypeScript engineer focused on clean modular APIs and testable UIs.', '["TypeScript","SQL"]'::jsonb, '["NestJS","React","PostgreSQL","Drizzle ORM"]'::jsonb, '["Vitest","pnpm"]'::jsonb, '["Always run typecheck and tests before claiming completion."]'::jsonb)`,
    [userId],
  );

  await client.query(
    `INSERT INTO projects (id, user_id, name, slug, description, status)
     VALUES ($1, $2, 'Demo Commerce API', 'demo-commerce-api', 'Isolated demo project for ContextBridge MVP walkthrough', 'active')`,
    [projectId, userId],
  );
  await client.query(
    `INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, 'owner')`,
    [projectId, userId],
  );

  // Project DNA
  await client.query(
    `INSERT INTO project_scans (id, project_id, triggered_by, scan_type, source_label, status, files_scanned)
     VALUES ($1, $2, $3, 'inline_files', 'demo-seed', 'completed', 12)`,
    [scanId, projectId, userId],
  );
  await client.query(
    `INSERT INTO project_technology_profiles (project_id, scan_id, languages, frameworks, databases, dependencies)
     VALUES ($1, $2, '["TypeScript"]'::jsonb, '["NestJS","React","Vitest"]'::jsonb, '["PostgreSQL"]'::jsonb, '["drizzle-orm","zod"]'::jsonb)`,
    [projectId, scanId],
  );
  await client.query(
    `INSERT INTO project_architecture (project_id, scan_id, summary, components, conventions)
     VALUES ($1, $2, 'Modular NestJS API with Drizzle ORM and React feature slices.', '["AuthModule","OrdersModule","WebUI"]'::jsonb, '["Strict Zod DTO validation","Vitest integration tests"]'::jsonb)`,
    [projectId, scanId],
  );

  // Personal Coding DNA (1 confirmed global, 1 inferred project-specific)
  await client.query(
    `INSERT INTO personal_coding_patterns (user_id, project_id, fingerprint, category, title, description, scope, status, authorship, confidence, observation_count, source_project_ids, file_paths, evidence)
     VALUES
     ($1, NULL, 'api_database:validation:zod', 'api_database', 'Uses Zod schemas for runtime validation', 'Validates API payloads and shared types with Zod schemas.', 'global', 'confirmed', 'user_authored', 0.92, 3, $2::jsonb, '["packages/shared-types/src/orders.ts"]'::jsonb, $3::jsonb),
     ($1, $4, 'testing_debugging:runner:vitest', 'testing_debugging', 'Tests with Vitest', 'Writes unit and API integration tests using Vitest.', 'project', 'inferred', 'user_authored', 0.78, 1, $2::jsonb, '["apps/api/test/orders.test.ts"]'::jsonb, $5::jsonb)`,
    [
      userId,
      JSON.stringify([projectId]),
      JSON.stringify([{ projectId, projectName: 'Demo Commerce API', filePath: 'packages/shared-types/src/orders.ts', excerpt: 'Zod validation schema observed.', signal: 'zod_validation', authorship: 'user_authored', observedAt: now.toISOString() }]),
      projectId,
      JSON.stringify([{ projectId, projectName: 'Demo Commerce API', filePath: 'apps/api/test/orders.test.ts', excerpt: 'Vitest test suite detected.', signal: 'vitest_runner', authorship: 'user_authored', observedAt: now.toISOString() }]),
    ],
  );

  // Memories
  await client.query(
    `INSERT INTO memories (user_id, project_id, scope, memory_type, title, content, origin, status, verification_status, confidence)
     VALUES
     ($1, $2, 'project', 'decision', 'Use Drizzle ORM with explicit migrations', 'All PostgreSQL schema changes go through Drizzle SQL migrations.', 'user_provided', 'active', 'approved', 1.0),
     ($1, NULL, 'global', 'preference', 'Prefer small pure functions for business rules', 'Extract pure calculation logic into standalone modules for unit testing.', 'user_provided', 'active', 'approved', 1.0)`,
    [userId, projectId],
  );

  // Sample working state. These records are demonstration data, not verification.
  await client.query(
    `INSERT INTO tasks (id, user_id, project_id, title, objective, status)
     VALUES ($1, $2, $3, 'Implement order idempotency key', 'Ensure POST /orders prevents duplicate charges on retry.', 'in_progress')`,
    [taskId, userId, projectId],
  );
  await client.query(
    `INSERT INTO ai_task_categories (task_id, user_id, category, note) VALUES ($1, $2, 'coding', 'Demo task')`,
    [taskId, userId],
  );
  await client.query(
    `INSERT INTO project_working_states (project_id, active_task_id, current_phase, summary, next_action, updated_by)
     VALUES ($1, $2, 'Implementation', 'Sample demo: order idempotency review is in progress. No real repository tests have been run for this sample.', 'Review duplicate-order handling and run the relevant tests.', $3)`,
    [projectId, taskId, userId],
  );
  await client.query(
    `INSERT INTO working_state_items (project_id, task_id, kind, title, detail, status, origin, created_by)
     VALUES ($1, $2, 'subtask', 'Review duplicate-order handling', 'Sample demo task; verify against a linked repository.', 'in_progress', 'manual', $3)`,
    [projectId, taskId, userId],
  );

  // Pricing, Budget, Usage Events
  await client.query(
    `INSERT INTO ai_model_pricing (id, user_id, provider, model, input_per_mtok, output_per_mtok, currency, effective_from, source, note)
     VALUES ($1, $2, 'openai', 'gpt-4o', 2.5, 10, 'USD', $3, 'user_entered', 'Demo rate')`,
    [pricingId, userId, daysAgo(10)],
  );
  await client.query(
    `INSERT INTO ai_budgets (id, user_id, name, period, scope, provider, metric, limit_value, currency, active)
     VALUES ($1, $2, 'Demo OpenAI Cap', 'monthly', 'provider', 'openai', 'cost', 0.10, 'USD', true)`,
    [budgetId, userId],
  );
  await client.query(
    `INSERT INTO ai_usage_events (user_id, project_id, task_id, task_category, provider, model, measurement_source, record_origin, input_tokens, output_tokens, duration_ms, request_status, cost_amount, cost_basis, pricing_id, occurred_at)
     VALUES
     ($1, $2, $3, 'coding', 'openai', 'gpt-4o', 'provider_reported', 'managed_request', 4000, 2000, 850, 'succeeded', 0.03, 'calculated', $4, $5),
     ($1, $2, $3, 'coding', 'openai', 'gpt-4o', 'provider_reported', 'managed_request', 4000, 2000, 920, 'succeeded', 0.03, 'calculated', $4, $6),
     ($1, $2, $3, 'coding', 'anthropic', 'claude-3-5-sonnet', 'tokenizer_estimate', 'session_import', 2500, 1200, 1100, 'succeeded', NULL, 'unavailable', NULL, $7),
     ($1, $2, NULL, NULL, 'cursor', 'claude-sonnet', 'subscription_unmetered', 'manual_entry', NULL, NULL, NULL, 'unknown', NULL, 'unavailable', NULL, $7)`,
    [userId, projectId, taskId, pricingId, daysAgo(2), daysAgo(1), now],
  );

  console.log('Demo seed complete:', {
    database: dbName,
    email: DEMO_EMAIL,
    password: DEMO_PASS,
    userId,
    projectId,
  });
} finally {
  await client.end();
}
