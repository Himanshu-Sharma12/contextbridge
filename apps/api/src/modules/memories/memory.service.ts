import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import type {
  AddMemoryProvenancePayload,
  CreateMemoryPayload,
  DeleteMemoryResultDto,
  ListMemoriesQuery,
  MemoryDetailDto,
  MemoryEvidenceDto,
  MemoryEvidenceType,
  MemoryFeedbackAction,
  MemoryFeedbackDto,
  MemoryOrigin,
  MemoryScope,
  MemorySourceDto,
  MemorySourceType,
  MemoryStatus,
  MemorySummaryDto,
  MemoryType,
  MemoryVersionDto,
  PaginationMeta,
  ProjectRole,
  RetrieveMemoriesPayload,
  RetrieveMemoriesResultDto,
  RetrievedMemoryItemDto,
  SubmitMemoryFeedbackPayload,
  TransitionMemoryStatusPayload,
  UpdateMemoryPayload,
  VerificationStatus,
} from '@contextbridge/shared-types';
import { AuditService } from '../../common/audit/audit.service';
import { DrizzleService } from '../../database/drizzle.service';
import {
  documents,
  memories,
  memoryEvidence,
  memoryFeedback,
  memorySources,
  memoryVersions,
  projectMembers,
  projects,
} from '../../database/schema';
import type { AuthRequestMeta } from '../auth/auth.service';
import { EmbeddingsService } from '../embeddings/embeddings.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { MemoryLifecycleService } from './memory-lifecycle.service';

import { redactSecretsInText } from '../documents/security/secret-scanner.service';

@Injectable()
export class MemoryService {
  constructor(
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
    @Inject(ProjectAccessService) private readonly projectAccess: ProjectAccessService,
    @Inject(MemoryLifecycleService) private readonly lifecycle: MemoryLifecycleService,
    @Inject(AuditService) private readonly auditService: AuditService,
    @Inject(EmbeddingsService) private readonly embeddingsService: EmbeddingsService,
  ) {}

  private redactMemoryText<T extends string | undefined>(
    title: T,
    content: T,
  ): { title: T; content: T } {
    return {
      title: (title === undefined ? title : redactSecretsInText(title).sanitizedText) as T,
      content: (content === undefined ? content : redactSecretsInText(content).sanitizedText) as T,
    };
  }

  async createMemory(
    userId: string,
    input: CreateMemoryPayload,
    meta: AuthRequestMeta,
  ): Promise<MemoryDetailDto> {
    const scope: MemoryScope = input.scope ?? (input.projectId ? 'project' : 'global');
    const projectId = scope === 'project' ? input.projectId! : null;

    if (projectId) {
      await this.projectAccess.assertAccess(projectId, userId, 'editor');
    }

    // Secrets pasted into a memory must never be stored or later exported verbatim.
    const redaction = this.redactMemoryText(input.title, input.content);
    input = {
      ...input,
      title: redaction.title,
      content: redaction.content,
      ...(input.evidence
        ? {
            evidence: input.evidence.map((item) => ({
              ...item,
              excerpt: redactSecretsInText(item.excerpt).sanitizedText,
            })),
          }
        : {}),
    };

    const origin: MemoryOrigin = input.origin;
    const verificationStatus: VerificationStatus =
      origin === 'ai_inferred' ? 'pending_review' : 'approved';
    const confidence = input.confidence ?? (origin === 'ai_inferred' ? 0.6 : 1);
    const now = new Date();
    const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;

    const createdId = await this.drizzleService.db.transaction(async (tx) => {
      const [memoryRow] = await tx
        .insert(memories)
        .values({
          userId,
          projectId,
          scope,
          memoryType: input.memoryType,
          title: input.title.trim(),
          content: input.content.trim(),
          origin,
          status: 'active',
          verificationStatus,
          confidence,
          freshnessScore: 1,
          lastConfirmedAt: verificationStatus === 'approved' ? now : null,
          expiresAt,
        })
        .returning();

      if (!memoryRow) {
        throw new Error('Failed to create memory');
      }

      const sourceInput = input.source ?? { sourceType: 'user_manual' as const };
      let linkedDoc: typeof documents.$inferSelect | null = null;
      if (sourceInput.documentId) {
        linkedDoc = await this.validateSourceDocument(
          tx,
          sourceInput.documentId,
          scope,
          projectId,
          userId,
        );
      }

      const [sourceRow] = await tx
        .insert(memorySources)
        .values({
          memoryId: memoryRow.id,
          documentId: linkedDoc?.id ?? null,
          sourceType: sourceInput.sourceType,
          sourceUri: sourceInput.sourceUri ?? linkedDoc?.filename ?? null,
          provider: sourceInput.provider ?? null,
          externalId: sourceInput.externalId ?? null,
          rawExcerptHash: sourceInput.rawExcerptHash ?? linkedDoc?.sha256 ?? null,
          metadata: sourceInput.metadata ?? {},
        })
        .returning();

      if (input.evidence && input.evidence.length > 0) {
        await tx.insert(memoryEvidence).values(
          input.evidence.map((ev) => ({
            memoryId: memoryRow.id,
            sourceId: sourceRow?.id ?? null,
            evidenceType: ev.evidenceType,
            excerpt: ev.excerpt,
            filePath: ev.filePath ?? null,
            lineRange: ev.lineRange ?? null,
          })),
        );
      }

      await tx.insert(memoryVersions).values({
        memoryId: memoryRow.id,
        versionNum: 1,
        previousTitle: '',
        newTitle: memoryRow.title,
        previousContent: '',
        newContent: memoryRow.content,
        previousMetadata: {},
        newMetadata: this.extractSnapshotMetadata(memoryRow),
        changedBy: userId,
        changeReason: 'Initial memory creation',
      });

      return memoryRow.id;
    });

    await this.auditService.record({
      userId,
      projectId,
      action: 'memory.create',
      resourceType: 'memory',
      resourceId: createdId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: { scope, memoryType: input.memoryType, origin, verificationStatus },
    });

    await this.embeddingsService.syncForMemorySafely(createdId);

    return this.getMemory(createdId, userId);
  }

  async listMemories(
    userId: string,
    query: ListMemoriesQuery,
  ): Promise<{ items: MemorySummaryDto[]; pagination: PaginationMeta }> {
    let scopeFilter: SQL;

    if (query.projectId) {
      await this.projectAccess.assertAccess(query.projectId, userId, 'viewer');
      scopeFilter = eq(memories.projectId, query.projectId);
    } else if (query.scope === 'global') {
      scopeFilter = and(eq(memories.scope, 'global'), eq(memories.userId, userId))!;
    } else {
      const memberships = await this.drizzleService.db
        .select({ projectId: projectMembers.projectId })
        .from(projectMembers)
        .innerJoin(projects, eq(projectMembers.projectId, projects.id))
        .where(and(eq(projectMembers.userId, userId), isNull(projects.deletedAt)));

      const accessibleProjectIds = memberships.map((m) => m.projectId);

      if (query.scope === 'project') {
        if (accessibleProjectIds.length === 0) {
          return this.emptyPage(query.page, query.pageSize);
        }
        scopeFilter = and(
          eq(memories.scope, 'project'),
          inArray(memories.projectId, accessibleProjectIds),
        )!;
      } else {
        const globalCond = and(eq(memories.scope, 'global'), eq(memories.userId, userId))!;
        scopeFilter =
          accessibleProjectIds.length > 0
            ? or(
                globalCond,
                and(
                  eq(memories.scope, 'project'),
                  inArray(memories.projectId, accessibleProjectIds),
                )!,
              )!
            : globalCond;
      }
    }

    const conditions: SQL[] = [isNull(memories.deletedAt), scopeFilter];

    if (query.memoryType) {
      conditions.push(eq(memories.memoryType, query.memoryType));
    }
    if (query.status) {
      conditions.push(eq(memories.status, query.status));
    }
    if (query.verificationStatus) {
      conditions.push(eq(memories.verificationStatus, query.verificationStatus));
    }
    if (query.origin) {
      conditions.push(eq(memories.origin, query.origin));
    }
    if (query.minConfidence !== undefined) {
      conditions.push(gte(memories.confidence, query.minConfidence));
    }

    const whereClause = and(...conditions);

    const countRows = await this.drizzleService.db
      .select({ count: sql<number>`count(*)::int` })
      .from(memories)
      .where(whereClause);

    const totalItems = countRows[0]?.count ?? 0;
    const offset = (query.page - 1) * query.pageSize;

    const rows = await this.drizzleService.db
      .select()
      .from(memories)
      .where(whereClause)
      .orderBy(desc(memories.updatedAt), desc(memories.createdAt))
      .limit(query.pageSize)
      .offset(offset);

    return {
      items: rows.map((r) => this.toMemorySummary(r)),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
        totalPages: totalItems === 0 ? 0 : Math.ceil(totalItems / query.pageSize),
      },
    };
  }

  async getMemory(memoryId: string, userId: string): Promise<MemoryDetailDto> {
    const memory = await this.assertMemoryAccess(memoryId, userId, 'viewer');

    const [sources, evidence, versions, feedback] = await Promise.all([
      this.drizzleService.db
        .select()
        .from(memorySources)
        .where(eq(memorySources.memoryId, memory.id))
        .orderBy(asc(memorySources.createdAt)),
      this.drizzleService.db
        .select()
        .from(memoryEvidence)
        .where(eq(memoryEvidence.memoryId, memory.id))
        .orderBy(asc(memoryEvidence.capturedAt)),
      this.drizzleService.db
        .select()
        .from(memoryVersions)
        .where(eq(memoryVersions.memoryId, memory.id))
        .orderBy(asc(memoryVersions.versionNum)),
      this.drizzleService.db
        .select()
        .from(memoryFeedback)
        .where(eq(memoryFeedback.memoryId, memory.id))
        .orderBy(desc(memoryFeedback.createdAt)),
    ]);

    return {
      ...this.toMemorySummary(memory),
      sources: sources.map((s) => this.toSourceDto(s)),
      evidence: evidence.map((e) => this.toEvidenceDto(e)),
      versions: versions.map((v) => this.toVersionDto(v)),
      feedback: feedback.map((f) => this.toFeedbackDto(f)),
    };
  }

  async updateMemory(
    memoryId: string,
    userId: string,
    input: UpdateMemoryPayload,
    meta: AuthRequestMeta,
  ): Promise<MemoryDetailDto> {
    const existing = await this.assertMemoryAccess(memoryId, userId, 'editor');

    if (input.title !== undefined || input.content !== undefined) {
      const redaction = this.redactMemoryText(input.title, input.content);
      input = {
        ...input,
        ...(redaction.title !== undefined ? { title: redaction.title } : {}),
        ...(redaction.content !== undefined ? { content: redaction.content } : {}),
      };
    }

    await this.drizzleService.db.transaction(async (tx) => {
      const lockedRows = await tx
        .select()
        .from(memories)
        .where(and(eq(memories.id, memoryId), isNull(memories.deletedAt)))
        .for('update')
        .limit(1);

      const current = lockedRows[0];
      if (!current) {
        throw new NotFoundException({ code: 'MEMORY_NOT_FOUND', message: 'Memory not found' });
      }

      this.lifecycle.assertEditable(current.status as MemoryStatus);

      const nextTitle = input.title !== undefined ? input.title.trim() : current.title;
      const nextContent = input.content !== undefined ? input.content.trim() : current.content;
      const nextType = input.memoryType ?? current.memoryType;
      const nextConfidence = input.confidence ?? current.confidence;
      const nextExpiresAt =
        input.expiresAt !== undefined
          ? input.expiresAt
            ? new Date(input.expiresAt)
            : null
          : current.expiresAt;

      const versionMaxRows = await tx
        .select({ maxVersion: sql<number>`coalesce(max(${memoryVersions.versionNum}), 0)::int` })
        .from(memoryVersions)
        .where(eq(memoryVersions.memoryId, memoryId));

      const nextVersionNum = (versionMaxRows[0]?.maxVersion ?? 0) + 1;

      const [updated] = await tx
        .update(memories)
        .set({
          title: nextTitle,
          content: nextContent,
          memoryType: nextType,
          confidence: nextConfidence,
          expiresAt: nextExpiresAt,
          updatedAt: new Date(),
        })
        .where(eq(memories.id, memoryId))
        .returning();

      if (!updated) {
        throw new NotFoundException({ code: 'MEMORY_NOT_FOUND', message: 'Memory not found' });
      }

      await tx.insert(memoryVersions).values({
        memoryId,
        versionNum: nextVersionNum,
        previousTitle: current.title,
        newTitle: updated.title,
        previousContent: current.content,
        newContent: updated.content,
        previousMetadata: this.extractSnapshotMetadata(current),
        newMetadata: this.extractSnapshotMetadata(updated),
        changedBy: userId,
        changeReason: input.changeReason ?? 'Memory updated',
      });
    });

    await this.auditService.record({
      userId,
      projectId: existing.projectId,
      action: 'memory.update',
      resourceType: 'memory',
      resourceId: memoryId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    await this.embeddingsService.syncForMemorySafely(memoryId);

    return this.getMemory(memoryId, userId);
  }

  async addProvenance(
    memoryId: string,
    userId: string,
    input: AddMemoryProvenancePayload,
    meta: AuthRequestMeta,
  ): Promise<MemoryDetailDto> {
    const existing = await this.assertMemoryAccess(memoryId, userId, 'editor');

    const added = await this.drizzleService.db.transaction(async (tx) => {
      const lockedRows = await tx
        .select()
        .from(memories)
        .where(and(eq(memories.id, memoryId), isNull(memories.deletedAt)))
        .for('update')
        .limit(1);

      const current = lockedRows[0];
      if (!current) {
        throw new NotFoundException({ code: 'MEMORY_NOT_FOUND', message: 'Memory not found' });
      }

      if (current.status === 'rejected' || current.status === 'superseded') {
        throw new ConflictException({
          code: 'INVALID_MEMORY_STATE',
          message: `Cannot attach provenance to a '${current.status}' memory`,
        });
      }

      let linkedDoc: typeof documents.$inferSelect | null = null;
      if (input.source.documentId) {
        linkedDoc = await this.validateSourceDocument(
          tx,
          input.source.documentId,
          current.scope as MemoryScope,
          current.projectId,
          userId,
        );
      }

      const [sourceRow] = await tx
        .insert(memorySources)
        .values({
          memoryId,
          documentId: linkedDoc?.id ?? null,
          sourceType: input.source.sourceType,
          sourceUri: input.source.sourceUri ?? linkedDoc?.filename ?? null,
          provider: input.source.provider ?? null,
          externalId: input.source.externalId ?? null,
          rawExcerptHash: input.source.rawExcerptHash ?? linkedDoc?.sha256 ?? null,
          metadata: input.source.metadata ?? {},
        })
        .returning();

      if (input.evidence && input.evidence.length > 0) {
        await tx.insert(memoryEvidence).values(
          input.evidence.map((ev) => ({
            memoryId,
            sourceId: sourceRow?.id ?? null,
            evidenceType: ev.evidenceType,
            excerpt: ev.excerpt,
            filePath: ev.filePath ?? null,
            lineRange: ev.lineRange ?? null,
          })),
        );
      }

      await tx
        .update(memories)
        .set({ updatedAt: new Date() })
        .where(eq(memories.id, memoryId));

      return {
        sourceId: sourceRow?.id ?? null,
        evidenceCount: input.evidence?.length ?? 0,
      };
    });

    await this.auditService.record({
      userId,
      projectId: existing.projectId,
      action: 'memory.source.add',
      resourceType: 'memory',
      resourceId: memoryId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: {
        sourceType: input.source.sourceType,
        sourceId: added.sourceId,
        evidenceCount: added.evidenceCount,
      },
    });

    return this.getMemory(memoryId, userId);
  }

  async transitionStatus(
    memoryId: string,
    userId: string,
    input: TransitionMemoryStatusPayload,
    meta: AuthRequestMeta,
  ): Promise<MemoryDetailDto> {
    const existing = await this.assertMemoryAccess(memoryId, userId, 'editor');

    const transitionMeta = await this.drizzleService.db.transaction(async (tx) => {
      const lockedRows = await tx
        .select()
        .from(memories)
        .where(and(eq(memories.id, memoryId), isNull(memories.deletedAt)))
        .for('update')
        .limit(1);

      const current = lockedRows[0];
      if (!current) {
        throw new NotFoundException({ code: 'MEMORY_NOT_FOUND', message: 'Memory not found' });
      }

      this.lifecycle.assertTransition(
        current.status as MemoryStatus,
        input.targetStatus,
        current.verificationStatus as VerificationStatus,
      );

      let nextSupersededById: string | null = current.supersededById;
      if (input.targetStatus === 'superseded') {
        const targetId = this.lifecycle.assertSupersededTarget(memoryId, input.supersededById);
        const targetRows = await tx
          .select()
          .from(memories)
          .where(and(eq(memories.id, targetId), isNull(memories.deletedAt)))
          .limit(1);
        const target = targetRows[0];
        if (!target) {
          throw new NotFoundException({
            code: 'SUPERSEDING_MEMORY_NOT_FOUND',
            message: 'Superseding memory not found',
          });
        }
        if (target.scope !== current.scope || target.projectId !== current.projectId) {
          throw new BadRequestException({
            code: 'INVALID_SUPERSEDED_TARGET',
            message: 'Superseding memory must belong to the same scope and project',
          });
        }
        if (current.scope === 'global' && target.userId !== userId) {
          throw new ForbiddenException({
            code: 'MEMORY_ACCESS_DENIED',
            message: 'You do not have access to the superseding memory',
          });
        }
        if (target.status !== 'active') {
          throw new ConflictException({
            code: 'INVALID_SUPERSEDED_TARGET',
            message: `Superseding memory must be 'active' (current status: '${target.status}')`,
          });
        }

        // Defense-in-depth cycle detection along supersededById pointers
        let cursorId: string | null = target.supersededById;
        const visited = new Set<string>([memoryId, target.id]);
        for (let hop = 0; hop < 50 && cursorId; hop++) {
          if (visited.has(cursorId)) {
            throw new ConflictException({
              code: 'CIRCULAR_SUPERSEDE_CHAIN',
              message: 'Superseding this memory would create a circular reference',
            });
          }
          visited.add(cursorId);
          const nextRows = await tx
            .select({ supersededById: memories.supersededById })
            .from(memories)
            .where(eq(memories.id, cursorId))
            .limit(1);
          cursorId = nextRows[0]?.supersededById ?? null;
        }

        nextSupersededById = targetId;
      }

      const nextVerificationStatus =
        input.targetStatus === 'rejected' ? 'rejected' : current.verificationStatus;

      const versionMaxRows = await tx
        .select({ maxVersion: sql<number>`coalesce(max(${memoryVersions.versionNum}), 0)::int` })
        .from(memoryVersions)
        .where(eq(memoryVersions.memoryId, memoryId));

      const nextVersionNum = (versionMaxRows[0]?.maxVersion ?? 0) + 1;

      const [updated] = await tx
        .update(memories)
        .set({
          status: input.targetStatus,
          verificationStatus: nextVerificationStatus,
          supersededById: nextSupersededById,
          updatedAt: new Date(),
        })
        .where(eq(memories.id, memoryId))
        .returning();

      if (!updated) {
        throw new NotFoundException({ code: 'MEMORY_NOT_FOUND', message: 'Memory not found' });
      }

      await tx.insert(memoryVersions).values({
        memoryId,
        versionNum: nextVersionNum,
        previousTitle: current.title,
        newTitle: updated.title,
        previousContent: current.content,
        newContent: updated.content,
        previousMetadata: this.extractSnapshotMetadata(current),
        newMetadata: this.extractSnapshotMetadata(updated),
        changedBy: userId,
        changeReason:
          input.reason ?? `Status transition: ${current.status} -> ${input.targetStatus}`,
      });

      return { fromStatus: current.status };
    });

    await this.auditService.record({
      userId,
      projectId: existing.projectId,
      action: `memory.transition.${input.targetStatus}`,
      resourceType: 'memory',
      resourceId: memoryId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: {
        fromStatus: transitionMeta.fromStatus,
        toStatus: input.targetStatus,
      },
    });

    if (input.targetStatus === 'active') {
      await this.embeddingsService.syncForMemorySafely(memoryId);
    } else {
      await this.embeddingsService.invalidateForMemorySafely(memoryId);
    }

    return this.getMemory(memoryId, userId);
  }

  async submitFeedback(
    memoryId: string,
    userId: string,
    input: SubmitMemoryFeedbackPayload,
    meta: AuthRequestMeta,
  ): Promise<MemoryDetailDto> {
    const existing = await this.assertMemoryAccess(memoryId, userId, 'editor');

    await this.drizzleService.db.transaction(async (tx) => {
      const lockedRows = await tx
        .select()
        .from(memories)
        .where(and(eq(memories.id, memoryId), isNull(memories.deletedAt)))
        .for('update')
        .limit(1);

      const current = lockedRows[0];
      if (!current) {
        throw new NotFoundException({ code: 'MEMORY_NOT_FOUND', message: 'Memory not found' });
      }

      let nextVerificationStatus = current.verificationStatus as VerificationStatus;
      let nextStatus = current.status as MemoryStatus;
      let nextFreshness = current.freshnessScore;
      let nextConfirmedAt = current.lastConfirmedAt;
      const now = new Date();

      switch (input.action) {
        case 'approve': {
          if (current.status === 'superseded') {
            throw new ConflictException({
              code: 'INVALID_MEMORY_STATE',
              message: 'Cannot approve a superseded memory',
            });
          }
          nextVerificationStatus = 'approved';
          nextConfirmedAt = now;
          nextFreshness = 1;
          if (current.status === 'rejected') {
            nextStatus = 'active';
          }
          break;
        }
        case 'reject': {
          if (current.status === 'superseded') {
            throw new ConflictException({
              code: 'INVALID_MEMORY_STATE',
              message: 'Cannot reject a superseded memory',
            });
          }
          nextVerificationStatus = 'rejected';
          nextStatus = 'rejected';
          break;
        }
        case 'confirm': {
          if (current.status === 'superseded' || current.status === 'rejected') {
            throw new ConflictException({
              code: 'INVALID_MEMORY_STATE',
              message: `Cannot confirm a '${current.status}' memory`,
            });
          }
          if (current.verificationStatus === 'pending_review' || current.verificationStatus === 'rejected') {
            throw new ConflictException({
              code: 'MEMORY_APPROVAL_REQUIRED',
              message: 'Unapproved memories must be approved before they can be confirmed',
            });
          }
          nextVerificationStatus = 'approved';
          nextConfirmedAt = now;
          nextFreshness = 1;
          break;
        }
        case 'flag_stale': {
          if (current.status === 'superseded' || current.status === 'rejected') {
            throw new ConflictException({
              code: 'INVALID_MEMORY_STATE',
              message: `Cannot flag a '${current.status}' memory as stale`,
            });
          }
          nextVerificationStatus = 'expired';
          nextFreshness = 0.25;
          break;
        }
        case 'edit': {
          break;
        }
      }

      await tx.insert(memoryFeedback).values({
        memoryId,
        userId,
        action: input.action,
        notes: input.notes ?? null,
      });

      const [updated] = await tx
        .update(memories)
        .set({
          verificationStatus: nextVerificationStatus,
          status: nextStatus,
          freshnessScore: nextFreshness,
          lastConfirmedAt: nextConfirmedAt,
          updatedAt: now,
        })
        .where(eq(memories.id, memoryId))
        .returning();

      if (
        updated &&
        (nextStatus !== current.status || nextVerificationStatus !== current.verificationStatus)
      ) {
        const versionMaxRows = await tx
          .select({ maxVersion: sql<number>`coalesce(max(${memoryVersions.versionNum}), 0)::int` })
          .from(memoryVersions)
          .where(eq(memoryVersions.memoryId, memoryId));

        await tx.insert(memoryVersions).values({
          memoryId,
          versionNum: (versionMaxRows[0]?.maxVersion ?? 0) + 1,
          previousTitle: current.title,
          newTitle: updated.title,
          previousContent: current.content,
          newContent: updated.content,
          previousMetadata: this.extractSnapshotMetadata(current),
          newMetadata: this.extractSnapshotMetadata(updated),
          changedBy: userId,
          changeReason: `Feedback '${input.action}': status=${updated.status}, verification=${updated.verificationStatus}`,
        });
      }
    });

    await this.auditService.record({
      userId,
      projectId: existing.projectId,
      action: `memory.feedback.${input.action}`,
      resourceType: 'memory',
      resourceId: memoryId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    await this.embeddingsService.syncForMemorySafely(memoryId);

    return this.getMemory(memoryId, userId);
  }

  async retrieveMemories(
    userId: string,
    input: RetrieveMemoriesPayload,
  ): Promise<RetrieveMemoriesResultDto> {
    let scopeFilter: SQL;

    if (input.projectId) {
      await this.projectAccess.assertAccess(input.projectId, userId, 'viewer');
      scopeFilter = and(
        eq(memories.scope, 'project'),
        eq(memories.projectId, input.projectId),
      )!;
    } else if (input.scope === 'global') {
      scopeFilter = and(eq(memories.scope, 'global'), eq(memories.userId, userId))!;
    } else {
      const accessibleProjectIds = await this.projectAccess.getAccessibleProjectIds(userId);
      if (input.scope === 'project') {
        if (accessibleProjectIds.length === 0) {
          return {
            items: [],
            retrievalMode: 'keyword',
            semanticAvailable: false,
            semanticUnavailableReason: null,
          };
        }
        scopeFilter = and(
          eq(memories.scope, 'project'),
          inArray(memories.projectId, accessibleProjectIds),
        )!;
      } else {
        const globalCond = and(eq(memories.scope, 'global'), eq(memories.userId, userId))!;
        scopeFilter =
          accessibleProjectIds.length > 0
            ? or(
                globalCond,
                and(
                  eq(memories.scope, 'project'),
                  inArray(memories.projectId, accessibleProjectIds),
                )!,
              )!
            : globalCond;
      }
    }

    const conditions: SQL[] = [
      isNull(memories.deletedAt),
      eq(memories.status, 'active'),
      scopeFilter,
      or(isNull(memories.expiresAt), sql`${memories.expiresAt} > now()`)!,
    ];

    if (input.includePendingReview) {
      conditions.push(inArray(memories.verificationStatus, ['approved', 'pending_review']));
    } else {
      conditions.push(eq(memories.verificationStatus, 'approved'));
    }

    if (input.memoryTypes && input.memoryTypes.length > 0) {
      conditions.push(inArray(memories.memoryType, input.memoryTypes));
    }

    const candidates = await this.drizzleService.db
      .select()
      .from(memories)
      .where(and(...conditions))
      .orderBy(desc(memories.updatedAt))
      .limit(200);

    if (candidates.length === 0) {
      return {
        items: [],
        retrievalMode: 'keyword',
        semanticAvailable: false,
        semanticUnavailableReason: null,
      };
    }

    const semantic = await this.embeddingsService.findSimilarMemoryScores(
      input.query,
      candidates.map((c) => c.id),
    );

    const queryTokens = input.query
      .toLowerCase()
      .split(/[^a-z0-9_]+/)
      .filter((t) => t.length >= 2);
    const normalizedQuery = input.query.toLowerCase();

    const scored: RetrievedMemoryItemDto[] = candidates.map((row) => {
      const haystack = `${row.title} ${row.content} ${row.memoryType}`.toLowerCase();
      let tokenHits = 0;
      for (const token of queryTokens) {
        if (haystack.includes(token)) tokenHits++;
      }
      const phraseBonus = haystack.includes(normalizedQuery) ? 0.25 : 0;
      const keywordScore =
        queryTokens.length > 0
          ? Math.min(1, tokenHits / queryTokens.length + phraseBonus)
          : phraseBonus;

      const semanticScore = semantic.scores.get(row.id) ?? null;
      const matchedBy: string[] = [];
      if (keywordScore > 0) matchedBy.push('keyword');
      if (semanticScore !== null && semanticScore > 0.15) matchedBy.push('semantic');

      const baseRelevance =
        semantic.available && semanticScore !== null
          ? 0.6 * semanticScore + 0.4 * keywordScore
          : keywordScore;
      const qualityBoost = 0.1 * row.confidence + 0.05 * row.freshnessScore;
      const finalScore = Number(Math.min(1, baseRelevance + qualityBoost).toFixed(4));

      return {
        memory: this.toMemorySummary(row),
        score: finalScore,
        keywordScore: Number(keywordScore.toFixed(4)),
        semanticScore: semanticScore !== null ? Number(semanticScore.toFixed(4)) : null,
        matchedBy,
      };
    });

    const filtered = scored
      .filter(
        (item) =>
          item.keywordScore > 0 || (item.semanticScore !== null && item.semanticScore > 0.15),
      )
      .sort((a, b) => b.score - a.score)
      .slice(0, input.limit);

    return {
      items: filtered,
      retrievalMode: semantic.available ? 'hybrid' : 'keyword',
      semanticAvailable: semantic.available,
      semanticUnavailableReason: semantic.reason,
    };
  }

  async deleteMemory(
    memoryId: string,
    userId: string,
    permanent: boolean,
    meta: AuthRequestMeta,
  ): Promise<DeleteMemoryResultDto> {
    const existing = await this.assertMemoryAccess(
      memoryId,
      userId,
      permanent ? 'owner' : 'editor',
      permanent,
    );

    if (!permanent) {
      await this.drizzleService.db
        .update(memories)
        .set({ deletedAt: new Date(), updatedAt: new Date() })
        .where(eq(memories.id, memoryId));

      await this.embeddingsService.invalidateForMemorySafely(memoryId);

      await this.auditService.record({
        userId,
        projectId: existing.projectId,
        action: 'memory.delete.soft',
        resourceType: 'memory',
        resourceId: memoryId,
        outcome: 'success',
        requestId: meta.requestId ?? null,
        ipAddress: meta.ipAddress ?? null,
      });

      return { deleted: true, permanent: false };
    }

    await this.drizzleService.db.delete(memories).where(eq(memories.id, memoryId));

    await this.auditService.record({
      userId,
      projectId: existing.projectId,
      action: 'memory.delete.permanent',
      resourceType: 'memory',
      resourceId: memoryId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    return { deleted: true, permanent: true };
  }

  private async assertMemoryAccess(
    memoryId: string,
    userId: string,
    minimumProjectRole: ProjectRole,
    includeSoftDeleted = false,
  ): Promise<typeof memories.$inferSelect> {
    const whereCond = includeSoftDeleted
      ? eq(memories.id, memoryId)
      : and(eq(memories.id, memoryId), isNull(memories.deletedAt));

    const rows = await this.drizzleService.db
      .select()
      .from(memories)
      .where(whereCond)
      .limit(1);

    const memory = rows[0];
    if (!memory) {
      throw new NotFoundException({
        code: 'MEMORY_NOT_FOUND',
        message: 'Memory not found',
      });
    }

    if (memory.scope === 'global' || !memory.projectId) {
      if (memory.userId !== userId) {
        throw new ForbiddenException({
          code: 'MEMORY_ACCESS_DENIED',
          message: 'You do not have access to this memory',
        });
      }
      return memory;
    }

    await this.projectAccess.assertAccess(memory.projectId, userId, minimumProjectRole);
    return memory;
  }

  private async validateSourceDocument(
    tx: Pick<typeof this.drizzleService.db, 'select'>,
    documentId: string,
    memoryScope: MemoryScope,
    memoryProjectId: string | null,
    userId: string,
  ): Promise<typeof documents.$inferSelect> {
    const docRows = await tx
      .select()
      .from(documents)
      .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)))
      .limit(1);

    const doc = docRows[0];
    if (!doc) {
      throw new NotFoundException({
        code: 'DOCUMENT_NOT_FOUND',
        message: 'Referenced source document not found',
      });
    }

    if (doc.scope === 'global') {
      if (doc.userId !== userId) {
        throw new ForbiddenException({
          code: 'DOCUMENT_ACCESS_DENIED',
          message: 'You do not have access to the referenced document',
        });
      }
      if (memoryScope !== 'global') {
        throw new BadRequestException({
          code: 'DOCUMENT_SCOPE_MISMATCH',
          message: 'Cannot link a private global document to a project memory',
        });
      }
    } else if (memoryScope !== 'project' || doc.projectId !== memoryProjectId) {
      throw new BadRequestException({
        code: 'DOCUMENT_SCOPE_MISMATCH',
        message: 'Referenced document must belong to the same project as the memory',
      });
    }

    return doc;
  }

  private extractSnapshotMetadata(memory: typeof memories.$inferSelect): Record<string, unknown> {
    return {
      memoryType: memory.memoryType,
      origin: memory.origin,
      status: memory.status,
      verificationStatus: memory.verificationStatus,
      confidence: memory.confidence,
      supersededById: memory.supersededById,
      expiresAt: memory.expiresAt ? memory.expiresAt.toISOString() : null,
    };
  }

  private emptyPage(page: number, pageSize: number): {
    items: MemorySummaryDto[];
    pagination: PaginationMeta;
  } {
    return {
      items: [],
      pagination: { page, pageSize, totalItems: 0, totalPages: 0 },
    };
  }

  private toMemorySummary(row: typeof memories.$inferSelect): MemorySummaryDto {
    return {
      id: row.id,
      userId: row.userId,
      projectId: row.projectId ?? null,
      scope: row.scope as MemoryScope,
      memoryType: row.memoryType as MemoryType,
      title: row.title,
      content: row.content,
      origin: row.origin as MemoryOrigin,
      status: row.status as MemoryStatus,
      verificationStatus: row.verificationStatus as VerificationStatus,
      confidence: row.confidence,
      freshnessScore: row.freshnessScore,
      supersededById: row.supersededById ?? null,
      lastConfirmedAt: row.lastConfirmedAt ? row.lastConfirmedAt.toISOString() : null,
      expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private toSourceDto(row: typeof memorySources.$inferSelect): MemorySourceDto {
    return {
      id: row.id,
      memoryId: row.memoryId,
      documentId: row.documentId ?? null,
      sourceType: row.sourceType as MemorySourceType,
      sourceUri: row.sourceUri ?? null,
      provider: row.provider ?? null,
      externalId: row.externalId ?? null,
      rawExcerptHash: row.rawExcerptHash ?? null,
      metadata: row.metadata,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private toEvidenceDto(row: typeof memoryEvidence.$inferSelect): MemoryEvidenceDto {
    return {
      id: row.id,
      memoryId: row.memoryId,
      sourceId: row.sourceId ?? null,
      evidenceType: row.evidenceType as MemoryEvidenceType,
      excerpt: row.excerpt,
      filePath: row.filePath ?? null,
      lineRange: row.lineRange ?? null,
      capturedAt: row.capturedAt.toISOString(),
    };
  }

  private toVersionDto(row: typeof memoryVersions.$inferSelect): MemoryVersionDto {
    return {
      id: row.id,
      memoryId: row.memoryId,
      versionNum: row.versionNum,
      previousTitle: row.previousTitle,
      newTitle: row.newTitle,
      previousContent: row.previousContent,
      newContent: row.newContent,
      previousMetadata: row.previousMetadata,
      newMetadata: row.newMetadata,
      changedBy: row.changedBy,
      changeReason: row.changeReason ?? null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private toFeedbackDto(row: typeof memoryFeedback.$inferSelect): MemoryFeedbackDto {
    return {
      id: row.id,
      memoryId: row.memoryId,
      userId: row.userId,
      action: row.action as MemoryFeedbackAction,
      notes: row.notes ?? null,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
