import {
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
import { users } from './phase0.schema';
import { projects } from './phase1-projects.schema';

export const personalIdentityProfiles = pgTable('personal_identity_profiles', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  summary: text('summary').notNull().default(''),
  primaryLanguages: jsonb('primary_languages').$type<string[]>().notNull().default([]),
  preferredStack: jsonb('preferred_stack').$type<string[]>().notNull().default([]),
  tools: jsonb('tools').$type<string[]>().notNull().default([]),
  confirmedInstructions: jsonb('confirmed_instructions').$type<string[]>().notNull().default([]),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const workstyleProfiles = pgTable('workstyle_profiles', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  codingStyle: text('coding_style').notNull().default(''),
  communicationStyle: text('communication_style').notNull().default(''),
  reviewPreferences: text('review_preferences').notNull().default(''),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const workstyleObservations = pgTable(
  'workstyle_observations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    signalType: varchar('signal_type', { length: 64 }).notNull(),
    observation: varchar('observation', { length: 500 }).notNull(),
    sourceRef: varchar('source_ref', { length: 255 }),
    status: varchar('status', { length: 32 }).notNull().default('pending_review'),
    classification: varchar('classification', { length: 32 }).notNull().default('ai_assumption'),
    occurrenceCount: integer('occurrence_count').notNull().default(1),
    confidence: real('confidence').notNull().default(0.65),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userStatusIdx: index('idx_workstyle_obs_user_status').on(table.userId, table.status),
  }),
);

export const userGoals = pgTable(
  'user_goals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    title: varchar('title', { length: 200 }).notNull(),
    description: text('description'),
    status: varchar('status', { length: 32 }).notNull().default('active'),
    targetDate: timestamp('target_date', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userStatusIdx: index('idx_user_goals_user_status').on(table.userId, table.status),
  }),
);
