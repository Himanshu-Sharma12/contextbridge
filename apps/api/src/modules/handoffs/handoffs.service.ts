import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type {
  CreateHandoffPayload,
  FailureRecordDto,
  HandoffProviderAvailabilityDto,
  OverviewDashboardDto,
  RecordTaskOutcomePayload,
  TaskDto,
  TaskHandoffDto,
  TaskOutcomeDto,
} from '@contextbridge/shared-types';
import { AuditService } from '../../common/audit/audit.service';
import { EXTERNAL_DISPATCH_LIMIT } from '../../common/rate-limit/rate-limit.decorator';
import { RateLimiterService } from '../../common/rate-limit/rate-limiter.service';
import { DrizzleService } from '../../database/drizzle.service';
import {
  auditLogs,
  contextPackages,
  failureRecords,
  memories,
  personalIdentityProfiles,
  taskHandoffs,
  taskOutcomes,
  tasks,
} from '../../database/schema';
import type { AuthRequestMeta } from '../auth/auth.service';
import { MemoryService } from '../memories/memory.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { TimelineService } from '../working-state/timeline.service';
import { UsageAnalyticsService } from '../usage-analytics/usage-analytics.service';
import { HandoffProviderService } from './handoff-provider.service';

import { redactSecretsInText } from '../documents/security/secret-scanner.service';

@Injectable()
export class HandoffsService {
  constructor(
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
    @Inject(ProjectAccessService) private readonly projectAccess: ProjectAccessService,
    @Inject(HandoffProviderService) private readonly handoffProvider: HandoffProviderService,
    @Inject(UsageAnalyticsService) private readonly usageAnalytics: UsageAnalyticsService,
    @Inject(MemoryService) private readonly memoryService: MemoryService,
    @Inject(AuditService) private readonly auditService: AuditService,
    @Inject(RateLimiterService) private readonly rateLimiter: RateLimiterService,
    @Inject(TimelineService) private readonly timeline: TimelineService,
  ) {}

  getProviderAvailability(): HandoffProviderAvailabilityDto[] {
    return this.handoffProvider.getAvailability();
  }

  async getOverviewDashboard(userId: string): Promise<OverviewDashboardDto> {
    const accessibleProjects = await this.projectAccess.getAccessibleProjectIds(userId);

    const [profileRows, memStats, handoffCountRows, outcomeCountRows, activityRows] =
      await Promise.all([
        this.drizzleService.db
          .select({ summary: personalIdentityProfiles.summary })
          .from(personalIdentityProfiles)
          .where(eq(personalIdentityProfiles.userId, userId))
          .limit(1),
        this.drizzleService.db
          .select({
            total: sql<number>`count(*)::int`,
            pending: sql<number>`count(*) FILTER (WHERE ${memories.verificationStatus} = 'pending_review')::int`,
          })
          .from(memories)
          .where(
            and(
              isNull(memories.deletedAt),
              accessibleProjects.length > 0
                ? or(
                    and(eq(memories.scope, 'global'), eq(memories.userId, userId)),
                    and(
                      eq(memories.scope, 'project'),
                      inArray(memories.projectId, accessibleProjects),
                    ),
                  )
                : and(eq(memories.scope, 'global'), eq(memories.userId, userId)),
            ),
          ),
        this.drizzleService.db
          .select({ count: sql<number>`count(*)::int` })
          .from(taskHandoffs)
          .where(eq(taskHandoffs.userId, userId)),
        this.drizzleService.db
          .select({ count: sql<number>`count(*)::int` })
          .from(taskOutcomes)
          .where(eq(taskOutcomes.userId, userId)),
        this.drizzleService.db
          .select({
            id: auditLogs.id,
            action: auditLogs.action,
            resourceType: auditLogs.resourceType,
            outcome: auditLogs.outcome,
            createdAt: auditLogs.createdAt,
          })
          .from(auditLogs)
          .where(eq(auditLogs.userId, userId))
          .orderBy(desc(auditLogs.createdAt))
          .limit(10),
      ]);

    return {
      profileConfigured: Boolean(profileRows[0]?.summary && profileRows[0].summary.trim().length > 0),
      projectsCount: accessibleProjects.length,
      memoriesCount: memStats[0]?.total ?? 0,
      pendingReviewMemoriesCount: memStats[0]?.pending ?? 0,
      handoffsCount: handoffCountRows[0]?.count ?? 0,
      outcomesCount: outcomeCountRows[0]?.count ?? 0,
      recentActivity: activityRows.map((a) => ({
        id: a.id,
        action: a.action,
        resourceType: a.resourceType,
        outcome: a.outcome,
        createdAt: a.createdAt.toISOString(),
      })),
    };
  }

  async createHandoff(
    userId: string,
    input: CreateHandoffPayload,
    meta: AuthRequestMeta,
  ): Promise<{ task: TaskDto; handoff: TaskHandoffDto }> {
    await this.projectAccess.assertAccess(input.projectId, userId, 'editor');

    // External providers spend the server's API key: apply a strict per-user budget up front.
    if (input.provider !== 'manual_copy') {
      this.rateLimiter.assertWithin(
        `${EXTERNAL_DISPATCH_LIMIT.name}:u:${userId}`,
        EXTERNAL_DISPATCH_LIMIT.limit,
        EXTERNAL_DISPATCH_LIMIT.windowMs,
      );
    }

    // A handoff may only reference a context package that belongs to the same project.
    if (input.contextPackageId) {
      const packageRows = await this.drizzleService.db
        .select({ id: contextPackages.id })
        .from(contextPackages)
        .where(
          and(
            eq(contextPackages.id, input.contextPackageId),
            eq(contextPackages.projectId, input.projectId),
          ),
        )
        .limit(1);
      if (packageRows.length === 0) {
        throw new NotFoundException({
          code: 'CONTEXT_PACKAGE_NOT_FOUND',
          message: 'Context package not found in this project',
        });
      }
    }

    let taskRow: typeof tasks.$inferSelect;
    if (input.taskId) {
      const existing = await this.drizzleService.db
        .select()
        .from(tasks)
        .where(and(eq(tasks.id, input.taskId), eq(tasks.projectId, input.projectId)))
        .limit(1);
      if (!existing[0]) {
        throw new NotFoundException({ code: 'TASK_NOT_FOUND', message: 'Task not found' });
      }
      taskRow = existing[0];
    } else {
      const [createdTask] = await this.drizzleService.db
        .insert(tasks)
        .values({
          userId,
          projectId: input.projectId,
          title: input.taskTitle,
          objective: input.objective,
          status: 'in_progress',
        })
        .returning();
      taskRow = createdTask!;
    }

    // Prompts are redacted BEFORE they are stored or sent to an external provider.
    const promptRedaction = redactSecretsInText(input.renderedPrompt);
    const dispatch = await this.handoffProvider.dispatch(
      input.provider,
      promptRedaction.sanitizedText,
    );

    const [handoffRow] = await this.drizzleService.db
      .insert(taskHandoffs)
      .values({
        taskId: taskRow.id,
        userId,
        projectId: input.projectId,
        contextPackageId: input.contextPackageId ?? null,
        provider: dispatch.provider,
        model: dispatch.model,
        deliveryStatus: dispatch.deliveryStatus,
        deliveryNote:
          promptRedaction.redactedCount > 0
            ? `${dispatch.deliveryNote} ${promptRedaction.redactedCount} secret-like value(s) were redacted from the prompt before it was stored${dispatch.provider === 'manual_copy' ? '' : ' and sent'}.`
            : dispatch.deliveryNote,
        externalResponseSummary: dispatch.externalResponseSummary,
        renderedPrompt: promptRedaction.sanitizedText,
      })
      .returning();

    // Usage of a request ContextBridge actually sent. Never blocks or fails the handoff itself.
    if (dispatch.attempted && dispatch.model) {
      try {
        await this.usageAnalytics.recordManagedRequest(userId, meta, {
          projectId: input.projectId, taskId: taskRow.id, handoffId: handoffRow!.id, provider: dispatch.provider, model: dispatch.model,
          status: dispatch.deliveryStatus === 'dispatched_confirmed' ? 'succeeded' : 'failed', durationMs: dispatch.durationMs,
          usage: dispatch.usage, promptText: promptRedaction.sanitizedText,
        });
      } catch {
        /* usage analytics must never break a handoff */
      }
    }

    await this.auditService.record({
      userId,
      projectId: input.projectId,
      action: `handoff.${dispatch.deliveryStatus}`,
      resourceType: 'task_handoff',
      resourceId: handoffRow!.id,
      outcome: dispatch.deliveryStatus === 'dispatch_failed' ? 'failure' : 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: {
        provider: dispatch.provider,
        taskId: taskRow.id,
        secretsRedacted: promptRedaction.redactedCount,
      },
    });

    await this.timeline.recordSafe({
      projectId: input.projectId,
      taskId: taskRow.id,
      eventType: 'task_handoff',
      summary: `Handoff to ${dispatch.provider} (${dispatch.deliveryStatus}) for task: ${taskRow.title}`,
      origin: 'manual',
      actor: { provider: dispatch.provider, model: dispatch.model, sessionId: null },
      refType: 'task_handoff',
      refId: handoffRow!.id,
      ingestionKey: `task_handoff:${handoffRow!.id}`,
      createdBy: userId,
    });

    return {
      task: this.toTaskDto(taskRow),
      handoff: this.toHandoffDto(handoffRow!),
    };
  }

  async listHandoffs(projectId: string, userId: string): Promise<TaskHandoffDto[]> {
    await this.projectAccess.assertAccess(projectId, userId, 'viewer');

    const rows = await this.drizzleService.db
      .select()
      .from(taskHandoffs)
      .where(eq(taskHandoffs.projectId, projectId))
      .orderBy(desc(taskHandoffs.createdAt))
      .limit(25);

    return rows.map((r) => this.toHandoffDto(r));
  }

  async listTasks(projectId: string, userId: string): Promise<TaskDto[]> {
    await this.projectAccess.assertAccess(projectId, userId, 'viewer');

    const rows = await this.drizzleService.db
      .select()
      .from(tasks)
      .where(eq(tasks.projectId, projectId))
      .orderBy(desc(tasks.createdAt))
      .limit(30);

    return rows.map((r) => this.toTaskDto(r));
  }

  async listOutcomes(
    projectId: string,
    userId: string,
  ): Promise<{ outcomes: TaskOutcomeDto[]; failures: FailureRecordDto[] }> {
    await this.projectAccess.assertAccess(projectId, userId, 'viewer');

    const [outcomeRows, failureRows] = await Promise.all([
      this.drizzleService.db
        .select()
        .from(taskOutcomes)
        .where(eq(taskOutcomes.projectId, projectId))
        .orderBy(desc(taskOutcomes.createdAt))
        .limit(30),
      this.drizzleService.db
        .select()
        .from(failureRecords)
        .where(eq(failureRecords.projectId, projectId))
        .orderBy(desc(failureRecords.createdAt))
        .limit(30),
    ]);

    return {
      outcomes: outcomeRows.map((o) => this.toOutcomeDto(o)),
      failures: failureRows.map((f) => ({
        id: f.id,
        userId: f.userId,
        projectId: f.projectId,
        taskId: f.taskId,
        failedApproach: f.failedApproach,
        errorMessage: f.errorMessage,
        workingSolution: f.workingSolution,
        solutionStatus: f.solutionStatus as FailureRecordDto['solutionStatus'],
        createdAt: f.createdAt.toISOString(),
      })),
    };
  }

  async recordOutcome(
    userId: string,
    input: RecordTaskOutcomePayload,
    meta: AuthRequestMeta,
  ): Promise<TaskOutcomeDto> {
    const taskRows = await this.drizzleService.db
      .select()
      .from(tasks)
      .where(eq(tasks.id, input.taskId))
      .limit(1);

    const taskRow = taskRows[0];
    if (!taskRow) {
      throw new NotFoundException({ code: 'TASK_NOT_FOUND', message: 'Task not found' });
    }

    await this.projectAccess.assertAccess(taskRow.projectId, userId, 'editor');

    if (input.handoffId) {
      const handoffCheck = await this.drizzleService.db
        .select({ id: taskHandoffs.id })
        .from(taskHandoffs)
        .where(and(eq(taskHandoffs.id, input.handoffId), eq(taskHandoffs.taskId, taskRow.id)))
        .limit(1);
      if (handoffCheck.length === 0) {
        throw new NotFoundException({
          code: 'HANDOFF_NOT_FOUND',
          message: 'Handoff not found for this task',
        });
      }
    }

    // Free-text outcome fields are redacted before storage and before any memory is suggested.
    const redactField = (value: string | undefined): string | undefined =>
      value === undefined ? undefined : redactSecretsInText(value).sanitizedText;
    input = {
      ...input,
      summary: redactSecretsInText(input.summary).sanitizedText,
      ...(input.failedApproach !== undefined ? { failedApproach: redactField(input.failedApproach)! } : {}),
      ...(input.errorMessage !== undefined ? { errorMessage: redactField(input.errorMessage)! } : {}),
      ...(input.workingSolution !== undefined ? { workingSolution: redactField(input.workingSolution)! } : {}),
      ...(input.lessonsLearned !== undefined ? { lessonsLearned: redactField(input.lessonsLearned)! } : {}),
    };

    const nextTaskStatus = input.outcome === 'failure' ? 'failed' : 'completed';

    const outcomeRow = await this.drizzleService.db.transaction(async (tx) => {
      await tx
        .update(tasks)
        .set({ status: nextTaskStatus, updatedAt: new Date() })
        .where(eq(tasks.id, taskRow.id));

      const [inserted] = await tx
        .insert(taskOutcomes)
        .values({
          taskId: taskRow.id,
          handoffId: input.handoffId ?? null,
          userId,
          projectId: taskRow.projectId,
          outcome: input.outcome,
          summary: input.summary,
          failedApproach: input.failedApproach ?? null,
          errorMessage: input.errorMessage ?? null,
          workingSolution: input.workingSolution ?? null,
          lessonsLearned: input.lessonsLearned ?? null,
          suggestedMemoryIds: [],
        })
        .returning();

      if (input.failedApproach && input.errorMessage) {
        await tx.insert(failureRecords).values({
          userId,
          projectId: taskRow.projectId,
          taskId: taskRow.id,
          failedApproach: input.failedApproach,
          errorMessage: input.errorMessage,
          workingSolution: input.workingSolution ?? null,
          solutionStatus: 'unverified',
        });
      }

      return inserted!;
    });

    // Generate pending_review memory suggestions (never auto-confirmed!)
    const suggestedIds: string[] = [];
    if (input.suggestMemories) {
      if (input.workingSolution) {
        const mem = await this.memoryService.createMemory(
          userId,
          {
            projectId: taskRow.projectId,
            scope: 'project',
            memoryType: input.outcome === 'failure' ? 'failure' : 'procedural',
            title: `Solution from task: ${taskRow.title}`.slice(0, 180),
            content: input.workingSolution,
            origin: 'ai_inferred',
            confidence: 0.75,
            source: {
              sourceType: 'task_outcome',
              externalId: outcomeRow.id,
              sourceUri: `task:${taskRow.id}`,
            },
            evidence: [
              {
                evidenceType: 'user_statement',
                excerpt: input.summary.slice(0, 400),
              },
            ],
          },
          meta,
        );
        suggestedIds.push(mem.id);
      }

      if (input.lessonsLearned) {
        const mem = await this.memoryService.createMemory(
          userId,
          {
            projectId: taskRow.projectId,
            scope: 'project',
            // Lessons are durable, reusable guidance distilled from a task
            // outcome. Keep them distinct from raw episodic history so
            // retrieval and token budgeting can prefer them deliberately.
            memoryType: 'lesson',
            title: `Lesson learned: ${taskRow.title}`.slice(0, 180),
            content: input.lessonsLearned,
            origin: 'ai_inferred',
            confidence: 0.72,
            source: {
              sourceType: 'task_outcome',
              externalId: outcomeRow.id,
              sourceUri: `task:${taskRow.id}`,
            },
            evidence: [
              {
                evidenceType: 'user_statement',
                excerpt: input.lessonsLearned.slice(0, 400),
              },
            ],
          },
          meta,
        );
        suggestedIds.push(mem.id);
      }

      if (suggestedIds.length > 0) {
        await this.drizzleService.db
          .update(taskOutcomes)
          .set({ suggestedMemoryIds: suggestedIds })
          .where(eq(taskOutcomes.id, outcomeRow.id));
      }
    }

    await this.auditService.record({
      userId,
      projectId: taskRow.projectId,
      action: `task.outcome.${input.outcome}`,
      resourceType: 'task_outcome',
      resourceId: outcomeRow.id,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: { suggestedMemoryCount: suggestedIds.length },
    });
    await this.timeline.recordSafe({
      projectId: taskRow.projectId,
      taskId: taskRow.id,
      eventType: 'outcome_recorded',
      summary: `Outcome recorded (${input.outcome}) for task "${taskRow.title}": ${input.summary}`,
      origin: 'manual',
      refType: 'task_outcome',
      refId: outcomeRow.id,
      ingestionKey: `outcome:${outcomeRow.id}`,
      createdBy: userId,
    });

    const [fresh] = await this.drizzleService.db
      .select()
      .from(taskOutcomes)
      .where(eq(taskOutcomes.id, outcomeRow.id))
      .limit(1);

    return this.toOutcomeDto(fresh!);
  }

  private toTaskDto(row: typeof tasks.$inferSelect): TaskDto {
    return {
      id: row.id,
      userId: row.userId,
      projectId: row.projectId,
      title: row.title,
      objective: row.objective,
      status: row.status as TaskDto['status'],
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private toHandoffDto(row: typeof taskHandoffs.$inferSelect): TaskHandoffDto {
    return {
      id: row.id,
      taskId: row.taskId,
      userId: row.userId,
      projectId: row.projectId,
      contextPackageId: row.contextPackageId,
      provider: row.provider as TaskHandoffDto['provider'],
      model: row.model,
      deliveryStatus: row.deliveryStatus as TaskHandoffDto['deliveryStatus'],
      deliveryNote: row.deliveryNote,
      externalResponseSummary: row.externalResponseSummary,
      renderedPrompt: row.renderedPrompt,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private toOutcomeDto(row: typeof taskOutcomes.$inferSelect): TaskOutcomeDto {
    return {
      id: row.id,
      taskId: row.taskId,
      handoffId: row.handoffId,
      userId: row.userId,
      projectId: row.projectId,
      outcome: row.outcome as TaskOutcomeDto['outcome'],
      summary: row.summary,
      failedApproach: row.failedApproach,
      errorMessage: row.errorMessage,
      workingSolution: row.workingSolution,
      lessonsLearned: row.lessonsLearned,
      suggestedMemoryIds: row.suggestedMemoryIds,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
