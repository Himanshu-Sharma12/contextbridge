import { boolean, doublePrecision, index, integer, pgTable, text, timestamp, unique, uuid, varchar } from 'drizzle-orm/pg-core';
import { users } from './phase0.schema';
import { projects } from './phase1-projects.schema';
import { tasks } from './phase3-context-outcomes.schema';

/**
 * Price snapshots. APPEND-ONLY: a price change is a new row with a later `effective_from`;
 * rows are never updated, so the price used for any past event stays reproducible.
 * ContextBridge ships no built-in prices: every row was entered by the user.
 */
export const aiModelPricing = pgTable(
  'ai_model_pricing',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: varchar('provider', { length: 64 }).notNull(),
    model: varchar('model', { length: 128 }).notNull(),
    inputPerMtok: doublePrecision('input_per_mtok').notNull(),
    outputPerMtok: doublePrecision('output_per_mtok').notNull(),
    cachedInputPerMtok: doublePrecision('cached_input_per_mtok'),
    reasoningPerMtok: doublePrecision('reasoning_per_mtok'),
    currency: varchar('currency', { length: 8 }).notNull().default('USD'),
    effectiveFrom: timestamp('effective_from', { withTimezone: true }).notNull().defaultNow(),
    source: varchar('source', { length: 32 }).notNull().default('user_entered'),
    note: varchar('note', { length: 300 }).notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    lookupIdx: index('idx_ai_model_pricing_lookup').on(table.userId, table.provider, table.model, table.effectiveFrom),
    uniqueEffective: unique('uq_ai_model_pricing_effective').on(table.userId, table.provider, table.model, table.effectiveFrom),
  }),
);

export const aiBudgets = pgTable(
  'ai_budgets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 80 }).notNull(),
    period: varchar('period', { length: 16 }).notNull(),
    scope: varchar('scope', { length: 16 }).notNull().default('all'),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'cascade' }),
    provider: varchar('provider', { length: 64 }),
    model: varchar('model', { length: 128 }),
    metric: varchar('metric', { length: 16 }).notNull().default('cost'),
    limitValue: doublePrecision('limit_value').notNull(),
    currency: varchar('currency', { length: 8 }).notNull().default('USD'),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userIdx: index('idx_ai_budgets_user').on(table.userId),
  }),
);

/** One row per (budget, period, threshold): an alert fires once per period and never repeats. */
export const aiBudgetAlerts = pgTable(
  'ai_budget_alerts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    budgetId: uuid('budget_id')
      .notNull()
      .references(() => aiBudgets.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    threshold: integer('threshold').notNull(),
    periodStart: timestamp('period_start', { withTimezone: true }).notNull(),
    valueAtTrigger: doublePrecision('value_at_trigger').notNull(),
    acknowledged: boolean('acknowledged').notNull().default(false),
    triggeredAt: timestamp('triggered_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    uniquePerPeriod: unique('uq_ai_budget_alert_period').on(table.budgetId, table.periodStart, table.threshold),
    userIdx: index('idx_ai_budget_alerts_user').on(table.userId, table.triggeredAt),
  }),
);

/** A person's own category for a task. Overrides anything reported or inferred. */
export const aiTaskCategories = pgTable('ai_task_categories', {
  taskId: uuid('task_id')
    .primaryKey()
    .references(() => tasks.id, { onDelete: 'cascade' }),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  category: varchar('category', { length: 32 }).notNull(),
  note: text('note').notNull().default(''),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
