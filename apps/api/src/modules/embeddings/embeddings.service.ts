import { createHash } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import type {
  EmbeddingConfigDto,
  IncompatibleEmbeddingsReportDto,
  MemoryEmbeddingMetadataDto,
  MemoryEmbeddingStatus,
  ProjectRole,
  ReembedMemoriesPayload,
  ReembedResultDto,
} from '@contextbridge/shared-types';
import { AuditService } from '../../common/audit/audit.service';
import { APP_LOGGER } from '../../config/tokens';
import { DrizzleService } from '../../database/drizzle.service';
import { memories, memoryEmbeddings } from '../../database/schema';
import type { AuthRequestMeta } from '../auth/auth.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { EmbeddingProviderService } from './embedding-provider.service';
import { EmbeddingProviderError } from './providers/embedding-provider.interface';

export interface VectorConfigIdentity {
  provider: string;
  model: string;
  dimensions: number;
}

export interface SyncMemoryEmbeddingResult {
  outcome: 'generated' | 'skipped_unchanged' | 'ineligible' | 'disabled' | 'failed';
  embedding?: MemoryEmbeddingMetadataDto;
  error?: string;
}

@Injectable()
export class EmbeddingsService {
  constructor(
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
    @Inject(EmbeddingProviderService) private readonly providerService: EmbeddingProviderService,
    @Inject(ProjectAccessService) private readonly projectAccess: ProjectAccessService,
    @Inject(AuditService) private readonly auditService: AuditService,
    @Inject(APP_LOGGER) private readonly logger: Logger,
  ) {}

  getActiveConfig(): EmbeddingConfigDto {
    return this.providerService.getActiveConfig();
  }

  computeContentHash(title: string, content: string): string {
    return createHash('sha256')
      .update(`${title.trim()}\n\n${content.trim()}`, 'utf8')
      .digest('hex');
  }

  isMemoryEligible(memoryRow: typeof memories.$inferSelect): boolean {
    if (memoryRow.deletedAt !== null) return false;
    if (memoryRow.status !== 'active') return false;
    if (memoryRow.verificationStatus === 'rejected') return false;
    if (memoryRow.expiresAt !== null && memoryRow.expiresAt.getTime() <= Date.now()) {
      return false;
    }
    return true;
  }

  /**
   * Computes pgvector cosine similarity for candidate memory IDs using ONLY active embeddings
   * that match the currently configured (provider, model, dimensions).
   * Degrades gracefully to unavailable if embeddings are disabled or the provider fails.
   */
  async findSimilarMemoryScores(
    queryText: string,
    memoryIds: string[],
  ): Promise<{
    available: boolean;
    reason: string | null;
    scores: Map<string, number>;
  }> {
    if (!this.providerService.isEnabled()) {
      return {
        available: false,
        reason: 'Embedding provider is disabled; using keyword retrieval',
        scores: new Map(),
      };
    }

    if (memoryIds.length === 0) {
      return { available: true, reason: null, scores: new Map() };
    }

    const activeTarget = this.providerService.getActiveTarget()!;
    try {
      const { vector } = await this.providerService.embedText(queryText);
      const vectorLiteral = `[${vector.join(',')}]`;

      const rows = await this.drizzleService.db
        .select({
          memoryId: memoryEmbeddings.memoryId,
          similarity: sql<number>`GREATEST(0, 1 - (${memoryEmbeddings.embedding} <=> ${vectorLiteral}::vector))::float8`,
        })
        .from(memoryEmbeddings)
        .where(
          and(
            inArray(memoryEmbeddings.memoryId, memoryIds),
            eq(memoryEmbeddings.status, 'active'),
            eq(memoryEmbeddings.provider, activeTarget.provider),
            eq(memoryEmbeddings.model, activeTarget.model),
            eq(memoryEmbeddings.dimensions, activeTarget.dimensions),
          ),
        );

      const scores = new Map<string, number>();
      for (const row of rows) {
        scores.set(row.memoryId, Number(row.similarity));
      }
      return { available: true, reason: null, scores };
    } catch (err) {
      const reason =
        err instanceof EmbeddingProviderError
          ? err.message
          : 'Embedding provider unavailable; fell back to keyword retrieval';
      return { available: false, reason, scores: new Map() };
    }
  }

  /**
   * Guards against comparing vectors produced by incompatible providers, models, or dimensions.
   */
  assertCompatibleVectorConfig(a: VectorConfigIdentity, b: VectorConfigIdentity): void {
    if (a.provider !== b.provider || a.model !== b.model || a.dimensions !== b.dimensions) {
      throw new ConflictException({
        code: 'INCOMPATIBLE_EMBEDDING_CONFIG',
        message: `Cannot compare embeddings from (${a.provider}, ${a.model}, ${a.dimensions}) with (${b.provider}, ${b.model}, ${b.dimensions})`,
      });
    }
  }

  async syncForMemory(
    memoryId: string,
    options?: { force?: boolean },
  ): Promise<SyncMemoryEmbeddingResult> {
    if (!this.providerService.isEnabled()) {
      return { outcome: 'disabled' };
    }

    const activeTarget = this.providerService.getActiveTarget()!;
    const rows = await this.drizzleService.db
      .select()
      .from(memories)
      .where(eq(memories.id, memoryId))
      .limit(1);
    const memoryRow = rows[0];

    if (!memoryRow || !this.isMemoryEligible(memoryRow)) {
      await this.invalidateForMemory(memoryId);
      return { outcome: 'ineligible' };
    }

    const contentHash = this.computeContentHash(memoryRow.title, memoryRow.content);

    const existingRows = await this.drizzleService.db
      .select()
      .from(memoryEmbeddings)
      .where(
        and(
          eq(memoryEmbeddings.memoryId, memoryId),
          eq(memoryEmbeddings.provider, activeTarget.provider),
          eq(memoryEmbeddings.model, activeTarget.model),
          eq(memoryEmbeddings.dimensions, activeTarget.dimensions),
        ),
      )
      .limit(1);
    const existing = existingRows[0];

    if (!options?.force && existing && existing.status === 'active' && existing.contentHash === contentHash) {
      return {
        outcome: 'skipped_unchanged',
        embedding: this.toMetadataDto(existing),
      };
    }

    const now = new Date();
    const inputText = `${memoryRow.title.trim()}\n\n${memoryRow.content.trim()}`;

    try {
      const result = await this.providerService.embedText(inputText);

      const saved = await this.drizzleService.db.transaction(async (tx) => {
        // Invalidate any active embeddings whose contentHash is now stale (content changed)
        await tx
          .update(memoryEmbeddings)
          .set({
            status: 'invalidated',
            invalidatedAt: now,
            updatedAt: now,
          })
          .where(
            and(
              eq(memoryEmbeddings.memoryId, memoryId),
              eq(memoryEmbeddings.status, 'active'),
              ne(memoryEmbeddings.contentHash, contentHash),
            ),
          );

        const upserted = await tx
          .insert(memoryEmbeddings)
          .values({
            memoryId,
            provider: result.provider,
            model: result.model,
            dimensions: result.dimensions,
            contentHash,
            embedding: result.vector,
            status: 'active',
            attempts: existing ? existing.attempts + 1 : 1,
            lastError: null,
            lastAttemptAt: now,
            invalidatedAt: null,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [
              memoryEmbeddings.memoryId,
              memoryEmbeddings.provider,
              memoryEmbeddings.model,
              memoryEmbeddings.dimensions,
            ],
            set: {
              contentHash,
              embedding: result.vector,
              status: 'active',
              attempts: sql`${memoryEmbeddings.attempts} + 1`,
              lastError: null,
              lastAttemptAt: now,
              invalidatedAt: null,
              updatedAt: now,
            },
          })
          .returning();

        return upserted[0]!;
      });

      return {
        outcome: 'generated',
        embedding: this.toMetadataDto(saved),
      };
    } catch (err) {
      const errorMsg =
        err instanceof EmbeddingProviderError
          ? `${err.code}: ${err.message}`
          : err instanceof Error
            ? err.message
            : 'Unknown embedding generation error';

      // Invalidate stale active embeddings if content changed, and record failed attempt for safe retry
      const failedRow = await this.drizzleService.db.transaction(async (tx) => {
        await tx
          .update(memoryEmbeddings)
          .set({
            status: 'invalidated',
            invalidatedAt: now,
            updatedAt: now,
          })
          .where(
            and(
              eq(memoryEmbeddings.memoryId, memoryId),
              eq(memoryEmbeddings.status, 'active'),
              ne(memoryEmbeddings.contentHash, contentHash),
            ),
          );

        const upserted = await tx
          .insert(memoryEmbeddings)
          .values({
            memoryId,
            provider: activeTarget.provider,
            model: activeTarget.model,
            dimensions: activeTarget.dimensions,
            contentHash,
            embedding: null,
            status: 'failed',
            attempts: existing ? existing.attempts + 1 : 1,
            lastError: errorMsg.slice(0, 480),
            lastAttemptAt: now,
            invalidatedAt: null,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [
              memoryEmbeddings.memoryId,
              memoryEmbeddings.provider,
              memoryEmbeddings.model,
              memoryEmbeddings.dimensions,
            ],
            set: {
              contentHash,
              embedding: null,
              status: 'failed',
              attempts: sql`${memoryEmbeddings.attempts} + 1`,
              lastError: errorMsg.slice(0, 480),
              lastAttemptAt: now,
              updatedAt: now,
            },
          })
          .returning();

        return upserted[0]!;
      });

      return {
        outcome: 'failed',
        embedding: this.toMetadataDto(failedRow),
        error: errorMsg.slice(0, 480),
      };
    }
  }

  /**
   * Non-throwing lifecycle hook for MemoryService so provider failures never corrupt or fail memory CRUD.
   */
  async syncForMemorySafely(memoryId: string): Promise<void> {
    try {
      await this.syncForMemory(memoryId);
    } catch (err) {
      this.logger.warn(
        {
          memoryId,
          error: err instanceof Error ? err.message : 'Unknown error',
        },
        'Non-blocking memory embedding sync failed',
      );
    }
  }

  async invalidateForMemory(memoryId: string): Promise<number> {
    const now = new Date();
    const updated = await this.drizzleService.db
      .update(memoryEmbeddings)
      .set({
        status: 'invalidated',
        invalidatedAt: now,
        updatedAt: now,
      })
      .where(and(eq(memoryEmbeddings.memoryId, memoryId), eq(memoryEmbeddings.status, 'active')))
      .returning({ id: memoryEmbeddings.id });

    return updated.length;
  }

  async invalidateForMemorySafely(memoryId: string): Promise<void> {
    try {
      await this.invalidateForMemory(memoryId);
    } catch (err) {
      this.logger.warn(
        {
          memoryId,
          error: err instanceof Error ? err.message : 'Unknown error',
        },
        'Non-blocking memory embedding invalidation failed',
      );
    }
  }

  async listMemoryEmbeddings(
    memoryId: string,
    userId: string,
  ): Promise<MemoryEmbeddingMetadataDto[]> {
    await this.assertMemoryAccess(memoryId, userId, 'viewer');

    const rows = await this.drizzleService.db
      .select()
      .from(memoryEmbeddings)
      .where(eq(memoryEmbeddings.memoryId, memoryId))
      .orderBy(desc(memoryEmbeddings.updatedAt));

    return rows.map((row) => this.toMetadataDto(row));
  }

  async syncMemoryEmbeddingForUser(
    memoryId: string,
    userId: string,
    force: boolean,
    meta: AuthRequestMeta,
  ): Promise<SyncMemoryEmbeddingResult> {
    const mem = await this.assertMemoryAccess(memoryId, userId, 'editor');
    const result = await this.syncForMemory(memoryId, { force });

    await this.auditService.record({
      userId,
      projectId: mem.projectId,
      action: 'memory.embedding.sync',
      resourceType: 'memory',
      resourceId: memoryId,
      outcome: result.outcome === 'failed' ? 'failure' : 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: { outcome: result.outcome, force },
    });

    return result;
  }

  async detectIncompatibleEmbeddings(
    userId: string,
    projectId?: string,
  ): Promise<IncompatibleEmbeddingsReportDto> {
    const activeConfig = this.getActiveConfig();

    if (projectId) {
      await this.projectAccess.assertAccess(projectId, userId, 'viewer');
    }

    const scopeCondition = projectId
      ? and(eq(memories.scope, 'project'), eq(memories.projectId, projectId))!
      : and(eq(memories.scope, 'global'), eq(memories.userId, userId))!;

    const mismatchCondition = activeConfig.enabled
      ? or(
          ne(memoryEmbeddings.provider, activeConfig.provider),
          ne(memoryEmbeddings.model, activeConfig.model!),
          ne(memoryEmbeddings.dimensions, activeConfig.dimensions!),
        )!
      : sql`true`;

    const grouped = await this.drizzleService.db
      .select({
        provider: memoryEmbeddings.provider,
        model: memoryEmbeddings.model,
        dimensions: memoryEmbeddings.dimensions,
        activeCount: sql<number>`count(*)::int`,
      })
      .from(memoryEmbeddings)
      .innerJoin(memories, eq(memoryEmbeddings.memoryId, memories.id))
      .where(
        and(
          scopeCondition,
          isNull(memories.deletedAt),
          eq(memoryEmbeddings.status, 'active'),
          mismatchCondition,
        ),
      )
      .groupBy(memoryEmbeddings.provider, memoryEmbeddings.model, memoryEmbeddings.dimensions);

    const totalIncompatibleActive = grouped.reduce((acc, g) => acc + g.activeCount, 0);
    return {
      activeConfig,
      incompatibleGroups: grouped,
      totalIncompatibleActive,
    };
  }

  async reembedMemories(
    userId: string,
    payload: ReembedMemoriesPayload,
    meta: AuthRequestMeta,
  ): Promise<ReembedResultDto> {
    const activeConfig = this.getActiveConfig();
    if (!activeConfig.enabled) {
      throw new ConflictException({
        code: 'EMBEDDINGS_DISABLED',
        message: 'Cannot re-embed memories while EMBEDDING_PROVIDER=disabled',
      });
    }

    if (payload.projectId) {
      await this.projectAccess.assertAccess(payload.projectId, userId, 'owner');
    }

    const conditions = [
      isNull(memories.deletedAt),
      eq(memories.status, 'active'),
      ne(memories.verificationStatus, 'rejected'),
    ];

    if (payload.projectId) {
      conditions.push(eq(memories.scope, 'project'), eq(memories.projectId, payload.projectId));
    } else {
      conditions.push(eq(memories.scope, 'global'), eq(memories.userId, userId));
    }

    if (payload.memoryIds && payload.memoryIds.length > 0) {
      conditions.push(inArray(memories.id, payload.memoryIds));
    }

    const targetMemories = await this.drizzleService.db
      .select({ id: memories.id })
      .from(memories)
      .where(and(...conditions))
      .limit(payload.limit);

    let generated = 0;
    let skippedUnchanged = 0;
    let failed = 0;

    for (const mem of targetMemories) {
      const res = await this.syncForMemory(mem.id, { force: payload.force });
      if (res.outcome === 'generated') generated++;
      else if (res.outcome === 'skipped_unchanged') skippedUnchanged++;
      else if (res.outcome === 'failed') failed++;
    }

    await this.auditService.record({
      userId,
      projectId: payload.projectId ?? null,
      action: 'memory.embeddings.reembed',
      resourceType: payload.projectId ? 'project' : 'user',
      resourceId: payload.projectId ?? userId,
      outcome: failed > 0 && generated === 0 ? 'failure' : 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: {
        processed: targetMemories.length,
        generated,
        skippedUnchanged,
        failed,
        force: payload.force,
      },
    });

    return {
      activeConfig,
      processed: targetMemories.length,
      generated,
      skippedUnchanged,
      failed,
    };
  }

  private async assertMemoryAccess(
    memoryId: string,
    userId: string,
    minimumProjectRole: ProjectRole,
  ): Promise<typeof memories.$inferSelect> {
    const rows = await this.drizzleService.db
      .select()
      .from(memories)
      .where(and(eq(memories.id, memoryId), isNull(memories.deletedAt)))
      .limit(1);

    const row = rows[0];
    if (!row) {
      throw new NotFoundException({
        code: 'MEMORY_NOT_FOUND',
        message: 'Memory not found',
      });
    }

    if (row.scope === 'global' || !row.projectId) {
      if (row.userId !== userId) {
        throw new ForbiddenException({
          code: 'MEMORY_ACCESS_DENIED',
          message: 'You do not have access to this global memory',
        });
      }
      return row;
    }

    await this.projectAccess.assertAccess(row.projectId, userId, minimumProjectRole);
    return row;
  }

  private toMetadataDto(row: typeof memoryEmbeddings.$inferSelect): MemoryEmbeddingMetadataDto {
    const activeTarget = this.providerService.getActiveTarget();
    const matchesActiveConfig =
      activeTarget !== null &&
      row.provider === activeTarget.provider &&
      row.model === activeTarget.model &&
      row.dimensions === activeTarget.dimensions;

    return {
      id: row.id,
      memoryId: row.memoryId,
      provider: row.provider,
      model: row.model,
      dimensions: row.dimensions,
      contentHash: row.contentHash,
      status: row.status as MemoryEmbeddingStatus,
      attempts: row.attempts,
      lastError: row.lastError,
      lastAttemptAt: row.lastAttemptAt.toISOString(),
      invalidatedAt: row.invalidatedAt ? row.invalidatedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      matchesActiveConfig,
    };
  }
}
