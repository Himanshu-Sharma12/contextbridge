import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type {
  ArchitectureLayersDto,
  DiscoveredApiRouteDto,
  DiscoveredDatabaseInfoDto,
  DiscoveredToolingAndCiDto,
  EvidenceRefDto,
  GitRepositoryInfoDto,
  ProjectClassificationDto,
  SecurityFindingDto,
} from '@contextbridge/shared-types';
import { users } from './phase0.schema';
import { projects } from './phase1-projects.schema';

export const projectScans = pgTable(
  'project_scans',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    triggeredBy: uuid('triggered_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    scanType: varchar('scan_type', { length: 32 }).notNull(),
    sourceLabel: varchar('source_label', { length: 500 }).notNull(),
    status: varchar('status', { length: 32 }).notNull().default('completed'),
    filesScanned: integer('files_scanned').notNull().default(0),
    errorMessage: varchar('error_message', { length: 500 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectCreatedIdx: index('idx_project_scans_project_created').on(
      table.projectId,
      table.createdAt,
    ),
  }),
);

export const projectTechnologyProfiles = pgTable(
  'project_technology_profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    scanId: uuid('scan_id')
      .notNull()
      .references(() => projectScans.id, { onDelete: 'cascade' }),
    languages: jsonb('languages').$type<string[]>().notNull().default([]),
    frameworks: jsonb('frameworks').$type<string[]>().notNull().default([]),
    databases: jsonb('databases').$type<string[]>().notNull().default([]),
    dependencies: jsonb('dependencies').$type<string[]>().notNull().default([]),
    evidenceRefs: jsonb('evidence_refs').$type<EvidenceRefDto[]>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectIdx: index('idx_project_tech_profiles_project').on(table.projectId),
  }),
);

export const projectArchitecture = pgTable(
  'project_architecture',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    scanId: uuid('scan_id')
      .notNull()
      .references(() => projectScans.id, { onDelete: 'cascade' }),
    summary: text('summary').notNull().default(''),
    components: jsonb('components').$type<string[]>().notNull().default([]),
    conventions: jsonb('conventions').$type<string[]>().notNull().default([]),
    evidenceRefs: jsonb('evidence_refs').$type<EvidenceRefDto[]>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectIdx: index('idx_project_architecture_project').on(table.projectId),
  }),
);

export const projectDecisions = pgTable(
  'project_decisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    title: varchar('title', { length: 200 }).notNull(),
    context: text('context').notNull(),
    decision: text('decision').notNull(),
    consequences: text('consequences'),
    status: varchar('status', { length: 32 }).notNull().default('accepted'),
    verificationStatus: varchar('verification_status', { length: 32 }).notNull().default('verified'),
    sourceRefs: jsonb('source_refs').$type<EvidenceRefDto[]>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectStatusIdx: index('idx_project_decisions_project_status').on(
      table.projectId,
      table.status,
    ),
  }),
);

export const projectRepositoryProfiles = pgTable(
  'project_repository_profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    scanId: uuid('scan_id')
      .notNull()
      .references(() => projectScans.id, { onDelete: 'cascade' }),
    gitInfo: jsonb('git_info').$type<GitRepositoryInfoDto>().notNull(),
    classification: jsonb('classification').$type<ProjectClassificationDto>().notNull(),
    architectureLayers: jsonb('architecture_layers').$type<ArchitectureLayersDto>().notNull(),
    apiRoutes: jsonb('api_routes').$type<DiscoveredApiRouteDto[]>().notNull().default([]),
    databaseInfo: jsonb('database_info').$type<DiscoveredDatabaseInfoDto>().notNull(),
    toolingAndCi: jsonb('tooling_and_ci').$type<DiscoveredToolingAndCiDto>().notNull(),
    securityFindings: jsonb('security_findings').$type<SecurityFindingDto[]>().notNull().default([]),
    fileHashes: jsonb('file_hashes').$type<Record<string, string>>().notNull().default({}),
    incrementalStats: jsonb('incremental_stats')
      .$type<{ totalFiles: number; reusedUnchangedFiles: number; newlyAnalyzedFiles: number }>()
      .notNull(),
    evidenceRefs: jsonb('evidence_refs').$type<EvidenceRefDto[]>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    projectIdx: index('idx_project_repo_profiles_project').on(table.projectId),
  }),
);
