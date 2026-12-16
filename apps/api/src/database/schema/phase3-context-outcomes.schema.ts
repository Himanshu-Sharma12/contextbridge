import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type { ContextQualityBreakdownDto } from '@contextbridge/shared-types';
import { users } from './phase0.schema';
import { projects } from './phase1-projects.schema';

export const contextPackages = pgTable(
  'context_packages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    taskTitle: varchar('task_title', { length: 200 }).notNull(),
    queryText: text('query_text').notNull(),
    targetPlatform: varchar('target_platform', { length: 32 }).notNull().default('generic_prompt'),
    tokenBudget: integer('token_budget').notNull().default(3000),
    estimatedTokens: integer('estimated_tokens').notNull().default(0),
    qualityScore: integer('quality_score').notNull().default(0),
    qualityBreakdown: jsonb('quality_breakdown').$type<ContextQualityBreakdownDto>().notNull(),
    compiledContext: text('compiled_context').notNull(),
    compiledInstructions: text('compiled_instructions').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectCreatedIdx: index('idx_context_packages_project_created').on(
      table.projectId,
      table.createdAt,
    ),
  }),
);

export const contextPackageItems = pgTable(
  'context_package_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    contextPackageId: uuid('context_package_id')
      .notNull()
      .references(() => contextPackages.id, { onDelete: 'cascade' }),
    itemType: varchar('item_type', { length: 32 }).notNull(),
    referenceId: uuid('reference_id'),
    title: varchar('title', { length: 200 }).notNull(),
    content: text('content').notNull(),
    sourceLabel: varchar('source_label', { length: 255 }).notNull(),
    relevanceScore: real('relevance_score').notNull().default(0),
    included: boolean('included').notNull().default(true),
    inclusionReason: varchar('inclusion_reason', { length: 300 }).notNull(),
  },
  (table) => ({
    packageIdx: index('idx_context_package_items_pkg').on(table.contextPackageId),
  }),
);

export const tasks = pgTable(
  'tasks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    title: varchar('title', { length: 200 }).notNull(),
    objective: text('objective').notNull(),
    status: varchar('status', { length: 32 }).notNull().default('in_progress'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectIdx: index('idx_tasks_project_created').on(table.projectId, table.createdAt),
  }),
);

export const taskHandoffs = pgTable(
  'task_handoffs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    contextPackageId: uuid('context_package_id').references(() => contextPackages.id, {
      onDelete: 'set null',
    }),
    provider: varchar('provider', { length: 32 }).notNull(),
    model: varchar('model', { length: 128 }),
    deliveryStatus: varchar('delivery_status', { length: 32 }).notNull(),
    deliveryNote: varchar('delivery_note', { length: 500 }).notNull(),
    externalResponseSummary: text('external_response_summary'),
    renderedPrompt: text('rendered_prompt').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    taskIdx: index('idx_task_handoffs_task').on(table.taskId),
    projectIdx: index('idx_task_handoffs_project').on(table.projectId),
  }),
);

export const taskOutcomes = pgTable(
  'task_outcomes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    handoffId: uuid('handoff_id').references(() => taskHandoffs.id, { onDelete: 'set null' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    outcome: varchar('outcome', { length: 32 }).notNull(),
    summary: text('summary').notNull(),
    failedApproach: text('failed_approach'),
    errorMessage: text('error_message'),
    workingSolution: text('working_solution'),
    lessonsLearned: text('lessons_learned'),
    suggestedMemoryIds: jsonb('suggested_memory_ids').$type<string[]>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    taskIdx: index('idx_task_outcomes_task').on(table.taskId),
    projectIdx: index('idx_task_outcomes_project').on(table.projectId),
  }),
);

export const failureRecords = pgTable(
  'failure_records',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    failedApproach: text('failed_approach').notNull(),
    errorMessage: text('error_message').notNull(),
    workingSolution: text('working_solution'),
    solutionStatus: varchar('solution_status', { length: 32 }).notNull().default('unverified'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectIdx: index('idx_failure_records_project').on(table.projectId),
  }),
);
