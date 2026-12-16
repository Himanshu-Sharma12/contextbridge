import {
  check,
  customType,
  index,
  integer,
  pgTable,
  timestamp,
  unique,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { memories } from './phase1-memories.schema';

/**
 * Unparameterized pgvector `vector` column type.
 * Allows storing vectors across different configured models/dimensions in the same table
 * while enforcing per-row dimension integrity via SQL CHECK (vector_dims(embedding) = dimensions).
 */
export const pgVector = customType<{ data: number[]; driverData: string }>({
  dataType() {
    return 'vector';
  },
  toDriver(value: number[]): string {
    return `[${value.join(',')}]`;
  },
  fromDriver(value: string): number[] {
    const trimmed = value.trim();
    if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
      return [];
    }
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) {
      return [];
    }
    return inner.split(',').map((part) => Number(part));
  },
});

export const memoryEmbeddings = pgTable(
  'memory_embeddings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    memoryId: uuid('memory_id')
      .notNull()
      .references(() => memories.id, { onDelete: 'cascade' }),
    provider: varchar('provider', { length: 64 }).notNull(),
    model: varchar('model', { length: 128 }).notNull(),
    dimensions: integer('dimensions').notNull(),
    contentHash: varchar('content_hash', { length: 128 }).notNull(),
    embedding: pgVector('embedding'),
    status: varchar('status', { length: 32 }).notNull().default('active'),
    attempts: integer('attempts').notNull().default(1),
    lastError: varchar('last_error', { length: 500 }),
    lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    invalidatedAt: timestamp('invalidated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    memoryProviderModelDimUnique: unique('uq_memory_embeddings_mem_prov_model_dim').on(
      table.memoryId,
      table.provider,
      table.model,
      table.dimensions,
    ),
    memoryStatusIdx: index('idx_memory_embeddings_memory_status').on(table.memoryId, table.status),
    configStatusIdx: index('idx_memory_embeddings_config_status').on(
      table.provider,
      table.model,
      table.dimensions,
      table.status,
    ),
    dimensionsPositiveCheck: check('chk_memory_embeddings_dimensions_positive', sql`${table.dimensions} > 0`),
    vectorDimsMatchCheck: check(
      'chk_memory_embeddings_vector_dims_match',
      sql`${table.embedding} IS NULL OR vector_dims(${table.embedding}) = ${table.dimensions}`,
    ),
    activeRequiresVectorCheck: check(
      'chk_memory_embeddings_active_requires_vector',
      sql`${table.status} <> 'active' OR ${table.embedding} IS NOT NULL`,
    ),
  }),
);
