import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type { HandoffSnapshotDto, WorkingStateWarningDto } from '@contextbridge/shared-types';
import { users } from './phase0.schema';
import { projects } from './phase1-projects.schema';
import { aiSessions } from './phase4-universal-intelligence.schema';
import { taskHandoffs, tasks } from './phase3-context-outcomes.schema';

/**
 * Project Working State: what is happening on a project RIGHT NOW. Deliberately separate from the
 * long-term memory tables, which hold durable facts. One row per project.
 */
export const projectWorkingStates = pgTable('project_working_states', {
  id: uuid('id').primaryKey().defaultRandom(),
  projectId: uuid('project_id')
    .notNull()
    .unique()
    .references(() => projects.id, { onDelete: 'cascade' }),
  currentPhase: varchar('current_phase', { length: 120 }),
  summary: text('summary').notNull().default(''),
  nextAction: text('next_action'),
  activeTaskId: uuid('active_task_id').references(() => tasks.id, { onDelete: 'set null' }),
  /** Canonical server path of the linked repository. Never returned by the API. */
  repositoryPath: text('repository_path'),
  repositoryLabel: varchar('repository_label', { length: 255 }),
  lastRepoHead: varchar('last_repo_head', { length: 64 }),
  lastRepoBranch: varchar('last_repo_branch', { length: 255 }),
  lastRepoDirty: boolean('last_repo_dirty'),
  lastRepoRefreshAt: timestamp('last_repo_refresh_at', { withTimezone: true }),
  lastRepoRefreshStatus: varchar('last_repo_refresh_status', { length: 16 })
    .notNull()
    .default('never'),
  lastRepoRefreshNote: varchar('last_repo_refresh_note', { length: 500 }),
  /** Incremented by every mutation; handoffs record the version they were built from. */
  version: integer('version').notNull().default(1),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const workingStateItems = pgTable(
  'working_state_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id').references(() => tasks.id, { onDelete: 'set null' }),
    parentItemId: uuid('parent_item_id').references((): AnyPgColumn => workingStateItems.id, {
      onDelete: 'set null',
    }),
    kind: varchar('kind', { length: 16 }).notNull(),
    title: varchar('title', { length: 200 }).notNull(),
    detail: text('detail'),
    status: varchar('status', { length: 16 }).notNull().default('pending'),
    origin: varchar('origin', { length: 16 }).notNull().default('manual'),
    actorProvider: varchar('actor_provider', { length: 64 }),
    actorModel: varchar('actor_model', { length: 128 }),
    actorSessionId: uuid('actor_session_id').references(() => aiSessions.id, {
      onDelete: 'set null',
    }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => ({
    projectTaskIdx: index('idx_ws_items_project_task').on(table.projectId, table.taskId, table.status),
  }),
);

/** Test/verification results REPORTED by a person or tool. ContextBridge never runs tests itself. */
export const workingStateTestResults = pgTable(
  'working_state_test_results',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id').references(() => tasks.id, { onDelete: 'set null' }),
    command: varchar('command', { length: 300 }).notNull(),
    outcome: varchar('outcome', { length: 16 }).notNull(),
    total: integer('total'),
    passed: integer('passed'),
    failed: integer('failed'),
    durationMs: integer('duration_ms'),
    summary: text('summary'),
    commitSha: varchar('commit_sha', { length: 64 }),
    origin: varchar('origin', { length: 16 }).notNull().default('manual'),
    actorProvider: varchar('actor_provider', { length: 64 }),
    actorModel: varchar('actor_model', { length: 128 }),
    actorSessionId: uuid('actor_session_id').references(() => aiSessions.id, {
      onDelete: 'set null',
    }),
    recordedBy: uuid('recorded_by').references(() => users.id, { onDelete: 'set null' }),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectRecordedIdx: index('idx_ws_tests_project_recorded').on(table.projectId, table.recordedAt),
  }),
);

export const workingStateFileChanges = pgTable(
  'working_state_file_changes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id').references(() => tasks.id, { onDelete: 'set null' }),
    path: varchar('path', { length: 500 }).notNull(),
    changeType: varchar('change_type', { length: 16 }).notNull(),
    contentHash: varchar('content_hash', { length: 64 }),
    baseHash: varchar('base_hash', { length: 64 }),
    baseCommit: varchar('base_commit', { length: 64 }),
    origin: varchar('origin', { length: 16 }).notNull().default('manual'),
    /** Normalised identity of whoever made the change (provider + session/model, or working_tree). */
    actorKey: varchar('actor_key', { length: 220 }).notNull(),
    actorProvider: varchar('actor_provider', { length: 64 }),
    actorModel: varchar('actor_model', { length: 128 }),
    actorSessionId: uuid('actor_session_id').references(() => aiSessions.id, {
      onDelete: 'set null',
    }),
    recordedBy: uuid('recorded_by').references(() => users.id, { onDelete: 'set null' }),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectPathIdx: index('idx_ws_changes_project_path').on(
      table.projectId,
      table.path,
      table.occurredAt,
    ),
  }),
);

/** Append-only unified timeline. `ingestion_key` makes repeated ingestion idempotent. */
export const workingStateEvents = pgTable(
  'working_state_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id').references(() => tasks.id, { onDelete: 'set null' }),
    eventType: varchar('event_type', { length: 32 }).notNull(),
    summary: varchar('summary', { length: 500 }).notNull(),
    origin: varchar('origin', { length: 16 }).notNull().default('manual'),
    actorProvider: varchar('actor_provider', { length: 64 }),
    actorModel: varchar('actor_model', { length: 128 }),
    actorSessionId: uuid('actor_session_id').references(() => aiSessions.id, {
      onDelete: 'set null',
    }),
    refType: varchar('ref_type', { length: 40 }),
    refId: uuid('ref_id'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    ingestionKey: varchar('ingestion_key', { length: 160 }),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectOccurredIdx: index('idx_ws_events_project_occurred').on(table.projectId, table.occurredAt),
    ingestionUnique: uniqueIndex('uq_ws_events_ingestion').on(table.projectId, table.ingestionKey),
  }),
);

/** Immutable, versioned, provider-independent handoff snapshots. */
export const handoffPackages = pgTable(
  'handoff_packages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id').references(() => tasks.id, { onDelete: 'set null' }),
    version: integer('version').notNull(),
    destination: varchar('destination', { length: 32 }).notNull(),
    status: varchar('status', { length: 24 }).notNull().default('prepared'),
    sourceProvider: varchar('source_provider', { length: 64 }),
    sourceModel: varchar('source_model', { length: 128 }),
    sourceSessionId: uuid('source_session_id').references(() => aiSessions.id, {
      onDelete: 'set null',
    }),
    sourceOrigin: varchar('source_origin', { length: 16 }),
    stateVersion: integer('state_version').notNull(),
    repoHead: varchar('repo_head', { length: 64 }),
    contentHash: varchar('content_hash', { length: 64 }).notNull(),
    snapshot: jsonb('snapshot').$type<HandoffSnapshotDto>().notNull(),
    renderedMarkdown: text('rendered_markdown').notNull(),
    estimatedTokens: integer('estimated_tokens').notNull().default(0),
    warnings: jsonb('warnings').$type<WorkingStateWarningDto[]>().notNull().default([]),
    supersedesId: uuid('supersedes_id').references((): AnyPgColumn => handoffPackages.id, {
      onDelete: 'set null',
    }),
    taskHandoffId: uuid('task_handoff_id').references(() => taskHandoffs.id, {
      onDelete: 'set null',
    }),
    deliveryMethod: varchar('delivery_method', { length: 32 }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectVersionUnique: uniqueIndex('uq_handoff_packages_project_version').on(
      table.projectId,
      table.version,
    ),
    projectDestinationHashIdx: index('idx_handoff_packages_dest_hash').on(
      table.projectId,
      table.destination,
      table.contentHash,
    ),
  }),
);

/** File conflicts between AI tools. Only a person can move a conflict out of `open`. */
export const workingStateConflicts = pgTable(
  'working_state_conflicts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    filePath: varchar('file_path', { length: 500 }).notNull(),
    kind: varchar('kind', { length: 32 }).notNull(),
    severity: varchar('severity', { length: 16 }).notNull(),
    status: varchar('status', { length: 16 }).notNull().default('open'),
    summary: varchar('summary', { length: 500 }).notNull(),
    involved: jsonb('involved')
      .$type<
        Array<{
          actor: { provider: string | null; model: string | null; sessionId: string | null };
          origin: 'automatic' | 'manual' | 'inferred';
          occurredAt: string;
          contentHash: string | null;
          baseHash: string | null;
        }>
      >()
      .notNull()
      .default([]),
    detectedAt: timestamp('detected_at', { withTimezone: true }).notNull().defaultNow(),
    resolvedBy: uuid('resolved_by').references(() => users.id, { onDelete: 'set null' }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolutionNote: text('resolution_note'),
  },
  (table) => ({
    projectStatusIdx: index('idx_ws_conflicts_project_status').on(table.projectId, table.status),
    // At most one live (open/acknowledged) conflict per file and kind: detection is idempotent.
    liveUnique: uniqueIndex('uq_ws_conflicts_live')
      .on(table.projectId, table.filePath, table.kind)
      .where(sql`status in ('open', 'acknowledged')`),
  }),
);
