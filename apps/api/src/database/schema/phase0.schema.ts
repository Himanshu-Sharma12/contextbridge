import type { PrivacySettings } from '@contextbridge/shared-types';
import {
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  authProviderId: varchar('auth_provider_id', { length: 255 }).notNull().unique(),
  email: varchar('email', { length: 255 }).notNull().unique(),
  passwordHash: text('password_hash'),
  roles: jsonb('roles').$type<string[]>().notNull().default(['user']),
  status: varchar('status', { length: 32 }).notNull().default('active'),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const userProfiles = pgTable('user_profiles', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  displayName: varchar('display_name', { length: 120 }),
  roleTitle: varchar('role_title', { length: 120 }),
  timezone: varchar('timezone', { length: 64 }).notNull().default('UTC'),
  locale: varchar('locale', { length: 32 }).notNull().default('en-US'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const userPreferences = pgTable('user_preferences', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  defaultExplanationDepth: varchar('default_explanation_depth', { length: 32 })
    .notNull()
    .default('intermediate'),
  theme: varchar('theme', { length: 32 }).notNull().default('system'),
  privacySettings: jsonb('privacy_settings')
    .$type<PrivacySettings>()
    .notNull()
    .default({
      allowWorkstyleObservation: true,
      requireApprovalForMemoryPromotion: true,
      redactDetectedSecretsOnImport: true,
    }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    projectId: uuid('project_id'),
    action: varchar('action', { length: 128 }).notNull(),
    resourceType: varchar('resource_type', { length: 64 }).notNull(),
    resourceId: varchar('resource_id', { length: 128 }),
    outcome: varchar('outcome', { length: 32 }).notNull(),
    ipHash: varchar('ip_hash', { length: 128 }),
    requestId: varchar('request_id', { length: 64 }),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userCreatedIdx: index('idx_audit_logs_user_created').on(table.userId, table.createdAt),
    resourceIdx: index('idx_audit_logs_resource').on(table.resourceType, table.resourceId),
  }),
);

export const permissionGrants = pgTable(
  'permission_grants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id'),
    capability: varchar('capability', { length: 128 }).notNull(),
    permissionLevel: varchar('permission_level', { length: 32 }).notNull().default('suggest_only'),
    scopeConstraints: jsonb('scope_constraints')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userCapabilityIdx: index('idx_permission_grants_user_capability').on(
      table.userId,
      table.capability,
    ),
  }),
);
