import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  jsonb,
  pgTable,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { users } from './phase0.schema';
import { projects } from './phase1-projects.schema';

export const documents = pgTable(
  'documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'cascade' }),
    scope: varchar('scope', { length: 16 }).notNull(),
    docType: varchar('doc_type', { length: 32 }).notNull(),
    filename: varchar('filename', { length: 255 }).notNull(),
    mimeType: varchar('mime_type', { length: 128 }).notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    storageKey: varchar('storage_key', { length: 500 }).notNull(),
    sha256: varchar('sha256', { length: 64 }).notNull(),
    status: varchar('status', { length: 32 }).notNull().default('active'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userScopeStatusIdx: index('idx_documents_user_scope_status').on(
      table.userId,
      table.scope,
      table.status,
    ),
    projectStatusIdx: index('idx_documents_project_status').on(table.projectId, table.status),
    sha256Idx: index('idx_documents_sha256').on(table.sha256),
  }),
);

export const documentVersions = pgTable(
  'document_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    versionNum: integer('version_num').notNull(),
    storageKey: varchar('storage_key', { length: 500 }).notNull().unique(),
    mimeType: varchar('mime_type', { length: 128 }).notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: varchar('sha256', { length: 64 }).notNull(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    documentVersionUnique: unique('uq_document_versions_doc_num').on(
      table.documentId,
      table.versionNum,
    ),
    documentIdIdx: index('idx_document_versions_document_id').on(table.documentId),
  }),
);

export const documentProcessingJobs = pgTable(
  'document_processing_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    documentVersionId: uuid('document_version_id')
      .notNull()
      .references(() => documentVersions.id, { onDelete: 'cascade' }),
    jobType: varchar('job_type', { length: 64 }).notNull(),
    status: varchar('status', { length: 32 }).notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    workerId: varchar('worker_id', { length: 128 }),
    heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }),
    errorMessage: varchar('error_message', { length: 1000 }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    activeVersionJobUniqueIdx: uniqueIndex('uidx_doc_jobs_active_version_type')
      .on(table.documentVersionId, table.jobType)
      .where(sql`${table.status} IN ('queued', 'running')`),
    statusCreatedIdx: index('idx_doc_jobs_status_created').on(table.status, table.createdAt),
    documentIdIdx: index('idx_doc_jobs_document_id').on(table.documentId),
  }),
);

export const pendingFileDeletions = pgTable('pending_file_deletions', {
  id: uuid('id').primaryKey().defaultRandom(),
  storageKey: varchar('storage_key', { length: 500 }).notNull().unique(),
  attempts: integer('attempts').notNull().default(0),
  lastError: varchar('last_error', { length: 500 }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
