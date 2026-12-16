import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import type { WorkflowDiffDto, WorkflowGraphDto } from '@contextbridge/shared-types';
import { users } from './phase0.schema';
import { projects } from './phase1-projects.schema';
import { tasks } from './phase3-context-outcomes.schema';

/**
 * Immutable snapshots of a project's workflow. The live workflow is always recomputed from the
 * evidence; a version is only created after the user reviewed a diff and confirmed it.
 */
export const workflowVersions = pgTable(
  'workflow_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    summary: varchar('summary', { length: 500 }).notNull().default(''),
    graph: jsonb('graph').$type<WorkflowGraphDto>().notNull(),
    diffFromPrevious: jsonb('diff_from_previous').$type<WorkflowDiffDto>(),
    contentHash: varchar('content_hash', { length: 64 }).notNull(),
    nodeCount: integer('node_count').notNull(),
    edgeCount: integer('edge_count').notNull(),
    repositoryHead: varchar('repository_head', { length: 64 }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectVersionUnique: uniqueIndex('uq_workflow_versions_project_version').on(table.projectId, table.version),
  }),
);

/**
 * What a person adds on top of the derived workflow: a manual status, a note, extra dependency
 * edges and phase placement. Tasks, subtasks, blockers and test results are NOT stored here:
 * they live in the Step 4 working-state tables.
 */
export const workflowNodeStates = pgTable(
  'workflow_node_states',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    nodeKey: varchar('node_key', { length: 200 }).notNull(),
    manualStatus: varchar('manual_status', { length: 16 }),
    note: text('note'),
    dependsOn: jsonb('depends_on').$type<string[]>().notNull().default([]),
    phaseKey: varchar('phase_key', { length: 40 }),
    taskId: uuid('task_id').references(() => tasks.id, { onDelete: 'set null' }),
    updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectNodeUnique: uniqueIndex('uq_workflow_node_states_project_node').on(table.projectId, table.nodeKey),
    projectIdx: index('idx_workflow_node_states_project').on(table.projectId),
  }),
);
