import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  unique,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { users } from './phase0.schema';
import { projects } from './phase1-projects.schema';
import { taskHandoffs, tasks } from './phase3-context-outcomes.schema';
import { aiModelPricing } from './phase7-usage-analytics.schema';

export const learningUserSettings = pgTable('learning_user_settings', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  learningPaused: boolean('learning_paused').notNull().default(false),
  defaultContextBudget: integer('default_context_budget').notNull().default(3000),
  compressionLevel: varchar('compression_level', { length: 16 }).notNull().default('balanced'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const aiSessions = pgTable(
  'ai_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    platformId: varchar('platform_id', { length: 64 }).notNull(),
    externalSessionRef: varchar('external_session_ref', { length: 255 }),
    taskType: varchar('task_type', { length: 32 }).notNull().default('general'),
    title: varchar('title', { length: 200 }).notNull(),
    summary: text('summary').notNull().default(''),
    modelUsed: varchar('model_used', { length: 128 }),
    providerUsed: varchar('provider_used', { length: 64 }),
    status: varchar('status', { length: 32 }).notNull().default('completed'),
    unresolvedIssues: jsonb('unresolved_issues').$type<string[]>().notNull().default([]),
    activeFiles: jsonb('active_files').$type<string[]>().notNull().default([]),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userCreatedIdx: index('idx_ai_sessions_user_created').on(table.userId, table.createdAt),
    projectIdx: index('idx_ai_sessions_project').on(table.projectId),
  }),
);

export const aiSessionTurns = pgTable(
  'ai_session_turns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => aiSessions.id, { onDelete: 'cascade' }),
    turnIndex: integer('turn_index').notNull(),
    role: varchar('role', { length: 16 }).notNull(),
    content: text('content').notNull(),
    acceptedOrRejected: varchar('accepted_or_rejected', { length: 16 }).notNull().default('unknown'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    sessionTurnIdx: index('idx_ai_session_turns_session').on(table.sessionId, table.turnIndex),
  }),
);

export const aiSessionSignals = pgTable(
  'ai_session_signals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => aiSessions.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    signalType: varchar('signal_type', { length: 64 }).notNull(),
    excerpt: varchar('excerpt', { length: 500 }).notNull(),
    confidence: real('confidence').notNull().default(0.65),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userTypeIdx: index('idx_ai_session_signals_user_type').on(table.userId, table.signalType),
  }),
);

export const aiUsageEvents = pgTable(
  'ai_usage_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    sessionId: uuid('session_id').references(() => aiSessions.id, { onDelete: 'set null' }),
    handoffId: uuid('handoff_id').references(() => taskHandoffs.id, { onDelete: 'set null' }),
    provider: varchar('provider', { length: 64 }).notNull(),
    model: varchar('model', { length: 128 }).notNull(),
    measurementSource: varchar('measurement_source', { length: 32 }).notNull(),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    cachedTokens: integer('cached_tokens'),
    reasoningTokens: integer('reasoning_tokens'),
    contextWindowMax: integer('context_window_max'),
    contextUtilizationPct: real('context_utilization_pct'),
    estimatedCostUsd: real('estimated_cost_usd'),
    currency: varchar('currency', { length: 8 }).notNull().default('USD'),
    confidence: real('confidence').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    // ---- Step 6 (all nullable / defaulted: existing rows keep meaning "unknown") ----
    taskId: uuid('task_id').references(() => tasks.id, { onDelete: 'set null' }),
    taskCategory: varchar('task_category', { length: 32 }),
    occurredAt: timestamp('occurred_at', { withTimezone: true }),
    durationMs: integer('duration_ms'),
    requestStatus: varchar('request_status', { length: 16 }).notNull().default('unknown'),
    retryCount: integer('retry_count'),
    correctionCount: integer('correction_count'),
    recordOrigin: varchar('record_origin', { length: 24 }).notNull().default('api'),
    dedupeKey: varchar('dedupe_key', { length: 128 }),
    costAmount: doublePrecision('cost_amount'),
    costBasis: varchar('cost_basis', { length: 24 }),
    pricingId: uuid('pricing_id').references(() => aiModelPricing.id, { onDelete: 'set null' }),
  },
  (table) => ({
    userCreatedIdx: index('idx_ai_usage_events_user_created').on(table.userId, table.createdAt),
    providerModelIdx: index('idx_ai_usage_events_prov_model').on(table.provider, table.model),
    taskIdx: index('idx_ai_usage_events_task').on(table.taskId),
    dedupeIdx: unique('uq_ai_usage_events_dedupe').on(table.userId, table.dedupeKey),
  }),
);

export const crossProjectPatterns = pgTable(
  'cross_project_patterns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    patternType: varchar('pattern_type', { length: 32 }).notNull(),
    title: varchar('title', { length: 200 }).notNull(),
    description: text('description').notNull(),
    technologies: jsonb('technologies').$type<string[]>().notNull().default([]),
    supportingProjectIds: jsonb('supporting_project_ids').$type<string[]>().notNull().default([]),
    occurrenceCount: integer('occurrence_count').notNull().default(1),
    confidence: real('confidence').notNull().default(0.75),
    status: varchar('status', { length: 32 }).notNull().default('pending_review'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userStatusIdx: index('idx_cross_project_patterns_user_status').on(table.userId, table.status),
  }),
);

export const modelPreferences = pgTable(
  'model_preferences',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    taskType: varchar('task_type', { length: 32 }).notNull(),
    preferredProvider: varchar('preferred_provider', { length: 64 }).notNull(),
    preferredModel: varchar('preferred_model', { length: 128 }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userTaskUnique: unique('uq_model_preferences_user_task').on(table.userId, table.taskType),
  }),
);
