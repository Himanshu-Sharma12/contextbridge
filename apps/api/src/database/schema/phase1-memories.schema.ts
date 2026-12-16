import {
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
import { documents } from './phase1-documents.schema';
import { projects } from './phase1-projects.schema';

export const memories = pgTable(
  'memories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'cascade' }),
    scope: varchar('scope', { length: 16 }).notNull(),
    memoryType: varchar('memory_type', { length: 32 }).notNull(),
    title: varchar('title', { length: 200 }).notNull(),
    content: text('content').notNull(),
    origin: varchar('origin', { length: 32 }).notNull().default('user_provided'),
    status: varchar('status', { length: 32 }).notNull().default('active'),
    verificationStatus: varchar('verification_status', { length: 32 }).notNull().default('approved'),
    confidence: real('confidence').notNull().default(1),
    freshnessScore: real('freshness_score').notNull().default(1),
    supersededById: uuid('superseded_by_id'),
    lastConfirmedAt: timestamp('last_confirmed_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userScopeStatusIdx: index('idx_memories_user_scope_status').on(
      table.userId,
      table.scope,
      table.status,
    ),
    projectStatusIdx: index('idx_memories_project_status').on(table.projectId, table.status),
    typeVerificationIdx: index('idx_memories_type_verification').on(
      table.memoryType,
      table.verificationStatus,
    ),
  }),
);

export const memorySources = pgTable(
  'memory_sources',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    memoryId: uuid('memory_id')
      .notNull()
      .references(() => memories.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id').references(() => documents.id, { onDelete: 'set null' }),
    sourceType: varchar('source_type', { length: 32 }).notNull(),
    sourceUri: varchar('source_uri', { length: 500 }),
    provider: varchar('provider', { length: 64 }),
    externalId: varchar('external_id', { length: 255 }),
    rawExcerptHash: varchar('raw_excerpt_hash', { length: 128 }),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    memoryIdIdx: index('idx_memory_sources_memory_id').on(table.memoryId),
    documentIdIdx: index('idx_memory_sources_document_id').on(table.documentId),
    excerptHashIdx: index('idx_memory_sources_excerpt_hash').on(table.rawExcerptHash),
  }),
);

export const memoryEvidence = pgTable(
  'memory_evidence',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    memoryId: uuid('memory_id')
      .notNull()
      .references(() => memories.id, { onDelete: 'cascade' }),
    sourceId: uuid('source_id').references(() => memorySources.id, { onDelete: 'set null' }),
    evidenceType: varchar('evidence_type', { length: 64 }).notNull(),
    excerpt: text('excerpt').notNull(),
    filePath: varchar('file_path', { length: 500 }),
    lineRange: varchar('line_range', { length: 64 }),
    capturedAt: timestamp('captured_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    memoryIdIdx: index('idx_memory_evidence_memory_id').on(table.memoryId),
  }),
);

export const memoryVersions = pgTable(
  'memory_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    memoryId: uuid('memory_id')
      .notNull()
      .references(() => memories.id, { onDelete: 'cascade' }),
    versionNum: integer('version_num').notNull(),
    previousTitle: varchar('previous_title', { length: 200 }).notNull(),
    newTitle: varchar('new_title', { length: 200 }).notNull(),
    previousContent: text('previous_content').notNull(),
    newContent: text('new_content').notNull(),
    previousMetadata: jsonb('previous_metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    newMetadata: jsonb('new_metadata').$type<Record<string, unknown>>().notNull().default({}),
    changedBy: uuid('changed_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    changeReason: varchar('change_reason', { length: 500 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    memoryVersionUnique: unique('uq_memory_versions_memory_num').on(
      table.memoryId,
      table.versionNum,
    ),
    memoryIdIdx: index('idx_memory_versions_memory_id').on(table.memoryId),
  }),
);

export const memoryFeedback = pgTable(
  'memory_feedback',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    memoryId: uuid('memory_id')
      .notNull()
      .references(() => memories.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    action: varchar('action', { length: 32 }).notNull(),
    notes: varchar('notes', { length: 1000 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    memoryIdIdx: index('idx_memory_feedback_memory_id').on(table.memoryId),
  }),
);
