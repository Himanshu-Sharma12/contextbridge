import {
  boolean,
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
import type { CodingPatternEvidenceDto } from '@contextbridge/shared-types';
import { users } from './phase0.schema';
import { projects } from './phase1-projects.schema';

export const personalCodingPatterns = pgTable(
  'personal_coding_patterns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    fingerprint: varchar('fingerprint', { length: 256 }).notNull(),
    category: varchar('category', { length: 48 }).notNull(),
    title: varchar('title', { length: 200 }).notNull(),
    description: text('description').notNull(),
    scope: varchar('scope', { length: 16 }).notNull().default('project'),
    status: varchar('status', { length: 24 }).notNull().default('inferred'),
    authorship: varchar('authorship', { length: 24 }).notNull().default('unknown'),
    confidence: real('confidence').notNull().default(0.5),
    observationCount: integer('observation_count').notNull().default(1),
    sourceProjectIds: jsonb('source_project_ids').$type<string[]>().notNull().default([]),
    filePaths: jsonb('file_paths').$type<string[]>().notNull().default([]),
    evidence: jsonb('evidence').$type<CodingPatternEvidenceDto[]>().notNull().default([]),
    contradictsPatternIds: jsonb('contradicts_pattern_ids')
      .$type<string[]>()
      .notNull()
      .default([]),
    enabledForContext: boolean('enabled_for_context').notNull().default(true),
    firstObservedAt: timestamp('first_observed_at', { withTimezone: true }).notNull().defaultNow(),
    lastObservedAt: timestamp('last_observed_at', { withTimezone: true }).notNull().defaultNow(),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userStatusIdx: index('idx_coding_patterns_user_status').on(table.userId, table.status),
    userScopeIdx: index('idx_coding_patterns_user_scope').on(table.userId, table.scope),
    userProjectFpUnique: unique('uq_coding_patterns_user_scope_proj_fp').on(
      table.userId,
      table.scope,
      table.projectId,
      table.fingerprint,
    ),
  }),
);

export const personalCodingPatternHistory = pgTable(
  'personal_coding_pattern_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    patternId: uuid('pattern_id')
      .notNull()
      .references(() => personalCodingPatterns.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    action: varchar('action', { length: 32 }).notNull(),
    previousState: jsonb('previous_state').$type<Record<string, unknown>>().notNull().default({}),
    newState: jsonb('new_state').$type<Record<string, unknown>>().notNull().default({}),
    note: varchar('note', { length: 500 }).notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    patternCreatedIdx: index('idx_coding_pattern_history_pattern').on(
      table.patternId,
      table.createdAt,
    ),
  }),
);
