import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import type {
  AiUsageEventDto,
  CompressionLevel,
  ModelPreferenceDto,
  ModelRecommendationDto,
  NewSessionContextPacketDto,
  PrepareNewSessionContextPayload,
  RecordAiUsageEventPayload,
  TaskType,
  TokenMeasurementSource,
  UpsertModelPreferencePayload,
  UsageSummaryDto,
} from '@contextbridge/shared-types';
import { AuditService } from '../../common/audit/audit.service';
import { DrizzleService } from '../../database/drizzle.service';
import {
  aiSessions,
  aiUsageEvents,
  failureRecords,
  modelPreferences,
  taskHandoffs,
} from '../../database/schema';
import type { AuthRequestMeta } from '../auth/auth.service';
import { LearningService } from '../learning/learning.service';
import { MemoryService } from '../memories/memory.service';
import { PersonalIntelligenceService } from '../personal-intelligence/personal-intelligence.service';
import { ProjectDnaService } from '../project-dna/project-dna.service';
import { ProjectAccessService } from '../projects/project-access.service';

@Injectable()
export class TokenIntelligenceService {
  constructor(
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
    @Inject(ProjectAccessService) private readonly projectAccess: ProjectAccessService,
    @Inject(LearningService) private readonly learningService: LearningService,
    @Inject(PersonalIntelligenceService)
    private readonly personalService: PersonalIntelligenceService,
    @Inject(ProjectDnaService) private readonly projectDnaService: ProjectDnaService,
    @Inject(MemoryService) private readonly memoryService: MemoryService,
    @Inject(AuditService) private readonly auditService: AuditService,
  ) {}

  async recordUsageEvent(
    userId: string,
    input: RecordAiUsageEventPayload,
    meta: AuthRequestMeta,
  ): Promise<AiUsageEventDto> {
    if (input.projectId) {
      await this.projectAccess.assertAccess(input.projectId, userId, 'editor');
    }

    // Cross-references must point at the caller's own records (never another user's data).
    if (input.sessionId) {
      const sessionRows = await this.drizzleService.db
        .select({ id: aiSessions.id })
        .from(aiSessions)
        .where(and(eq(aiSessions.id, input.sessionId), eq(aiSessions.userId, userId)))
        .limit(1);
      if (sessionRows.length === 0) {
        throw new NotFoundException({ code: 'SESSION_NOT_FOUND', message: 'AI session not found' });
      }
    }
    if (input.handoffId) {
      const handoffRows = await this.drizzleService.db
        .select({ id: taskHandoffs.id, projectId: taskHandoffs.projectId })
        .from(taskHandoffs)
        .where(and(eq(taskHandoffs.id, input.handoffId), eq(taskHandoffs.userId, userId)))
        .limit(1);
      if (handoffRows.length === 0) {
        throw new NotFoundException({ code: 'HANDOFF_NOT_FOUND', message: 'Handoff not found' });
      }
    }

    const totalTokens = (input.inputTokens ?? 0) + (input.outputTokens ?? 0);
    const contextUtilizationPct =
      input.contextWindowMax && input.inputTokens != null
        ? Number(Math.min(100, (input.inputTokens / input.contextWindowMax) * 100).toFixed(2))
        : null;

    const confidence =
      input.measurementSource === 'provider_reported'
        ? 1.0
        : input.measurementSource === 'imported_metadata'
          ? 0.9
          : input.measurementSource === 'tokenizer_estimate'
            ? 0.65
            : 0.4;

    const [created] = await this.drizzleService.db
      .insert(aiUsageEvents)
      .values({
        userId,
        projectId: input.projectId ?? null,
        sessionId: input.sessionId ?? null,
        handoffId: input.handoffId ?? null,
        provider: input.provider,
        model: input.model,
        measurementSource: input.measurementSource,
        inputTokens: input.inputTokens ?? null,
        outputTokens: input.outputTokens ?? null,
        cachedTokens: input.cachedTokens ?? null,
        reasoningTokens: input.reasoningTokens ?? null,
        contextWindowMax: input.contextWindowMax ?? null,
        contextUtilizationPct,
        estimatedCostUsd:
          input.measurementSource === 'subscription_unmetered'
            ? null
            : (input.estimatedCostUsd ?? null),
        confidence,
      })
      .returning();

    await this.auditService.record({
      userId,
      projectId: input.projectId ?? null,
      action: 'usage.event.record',
      resourceType: 'ai_usage_event',
      resourceId: created!.id,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: {
        provider: input.provider,
        model: input.model,
        measurementSource: input.measurementSource,
        totalTokens,
      },
    });

    return this.toUsageDto(created!);
  }

  async getUsageSummary(userId: string): Promise<UsageSummaryDto> {
    const rows = await this.drizzleService.db
      .select()
      .from(aiUsageEvents)
      .where(eq(aiUsageEvents.userId, userId))
      .orderBy(desc(aiUsageEvents.createdAt))
      .limit(100);

    const bySource: Record<TokenMeasurementSource, number> = {
      provider_reported: 0,
      imported_metadata: 0,
      tokenizer_estimate: 0,
      subscription_unmetered: 0,
    };
    const providerMap = new Map<
      string,
      { provider: string; model: string; events: number; totalTokens: number }
    >();

    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalEstimatedCostUsd = 0;

    for (const r of rows) {
      const src = r.measurementSource as TokenMeasurementSource;
      if (src in bySource) bySource[src]++;

      const inp = r.inputTokens ?? 0;
      const out = r.outputTokens ?? 0;
      totalInputTokens += inp;
      totalOutputTokens += out;
      if (r.estimatedCostUsd != null) totalEstimatedCostUsd += r.estimatedCostUsd;

      const key = `${r.provider}::${r.model}`;
      const existing = providerMap.get(key) ?? {
        provider: r.provider,
        model: r.model,
        events: 0,
        totalTokens: 0,
      };
      existing.events++;
      existing.totalTokens += inp + out;
      providerMap.set(key, existing);
    }

    return {
      totalEvents: rows.length,
      totalInputTokens,
      totalOutputTokens,
      totalEstimatedCostUsd: Number(totalEstimatedCostUsd.toFixed(6)),
      byMeasurementSource: bySource,
      byProvider: Array.from(providerMap.values()),
      recentEvents: rows.slice(0, 15).map((r) => this.toUsageDto(r)),
    };
  }

  async listModelPreferences(userId: string): Promise<ModelPreferenceDto[]> {
    const rows = await this.drizzleService.db
      .select()
      .from(modelPreferences)
      .where(eq(modelPreferences.userId, userId));

    return rows.map((r) => ({
      id: r.id,
      userId: r.userId,
      taskType: r.taskType as TaskType,
      preferredProvider: r.preferredProvider,
      preferredModel: r.preferredModel,
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async upsertModelPreference(
    userId: string,
    input: UpsertModelPreferencePayload,
    meta: AuthRequestMeta,
  ): Promise<ModelPreferenceDto> {
    const now = new Date();
    const [saved] = await this.drizzleService.db
      .insert(modelPreferences)
      .values({
        userId,
        taskType: input.taskType,
        preferredProvider: input.preferredProvider,
        preferredModel: input.preferredModel,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [modelPreferences.userId, modelPreferences.taskType],
        set: {
          preferredProvider: input.preferredProvider,
          preferredModel: input.preferredModel,
          updatedAt: now,
        },
      })
      .returning();

    await this.auditService.record({
      userId,
      action: 'models.preference.upsert',
      resourceType: 'model_preference',
      resourceId: saved!.id,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    return {
      id: saved!.id,
      userId: saved!.userId,
      taskType: saved!.taskType as TaskType,
      preferredProvider: saved!.preferredProvider,
      preferredModel: saved!.preferredModel,
      updatedAt: saved!.updatedAt.toISOString(),
    };
  }

  async recommendModel(userId: string, taskType: TaskType): Promise<ModelRecommendationDto> {
    const [settings, prefRows, recentSessions] = await Promise.all([
      this.learningService.getSettings(userId),
      this.drizzleService.db
        .select()
        .from(modelPreferences)
        .where(
          and(eq(modelPreferences.userId, userId), eq(modelPreferences.taskType, taskType)),
        )
        .limit(1),
      this.drizzleService.db
        .select()
        .from(aiSessions)
        .where(and(eq(aiSessions.userId, userId), eq(aiSessions.taskType, taskType)))
        .orderBy(desc(aiSessions.createdAt))
        .limit(20),
    ]);

    if (prefRows[0]) {
      return {
        taskType,
        recommendedProvider: prefRows[0].preferredProvider,
        recommendedModel: prefRows[0].preferredModel,
        reason: `Based on your configured preference for '${taskType}' tasks.`,
        confidence: 0.95,
        evidenceCount: Math.max(1, recentSessions.length),
        isUserConfigured: true,
        suggestedContextBudget: settings.defaultContextBudget,
      };
    }

    // Aggregate from historical sessions for this taskType
    const counts = new Map<string, { provider: string; model: string; count: number }>();
    for (const s of recentSessions) {
      if (!s.modelUsed) continue;
      const prov = s.providerUsed ?? s.platformId;
      const key = `${prov}::${s.modelUsed}`;
      const cur = counts.get(key) ?? { provider: prov, model: s.modelUsed, count: 0 };
      cur.count++;
      counts.set(key, cur);
    }

    const top = Array.from(counts.values()).sort((a, b) => b.count - a.count)[0];
    if (top) {
      return {
        taskType,
        recommendedProvider: top.provider,
        recommendedModel: top.model,
        reason: `Observed '${top.model}' in ${top.count} previous '${taskType}' session(s).`,
        confidence: Math.min(0.9, 0.55 + top.count * 0.1),
        evidenceCount: top.count,
        isUserConfigured: false,
        suggestedContextBudget: settings.defaultContextBudget,
      };
    }

    return {
      taskType,
      recommendedProvider: 'any_configured',
      recommendedModel: 'user_choice',
      reason: `No historical '${taskType}' preference or session evidence yet; select any model you prefer.`,
      confidence: 0.4,
      evidenceCount: 0,
      isUserConfigured: false,
      suggestedContextBudget: settings.defaultContextBudget,
    };
  }

  async prepareNewSessionContext(
    userId: string,
    input: PrepareNewSessionContextPayload,
  ): Promise<NewSessionContextPacketDto> {
    if (input.projectId) {
      await this.projectAccess.assertAccess(input.projectId, userId, 'viewer');
    }

    const settings = await this.learningService.getSettings(userId);
    const tokenBudget = input.tokenBudget ?? settings.defaultContextBudget;
    const compressionLevel: CompressionLevel = input.compressionLevel ?? settings.compressionLevel;

    const [personal, modelRec, retrieved, dna, recentSessionRows, recentFailureRows] =
      await Promise.all([
        this.personalService.getSnapshot(userId),
        this.recommendModel(userId, input.taskType),
        this.memoryService.retrieveMemories(userId, {
          ...(input.projectId ? { projectId: input.projectId } : {}),
          query: input.taskObjective,
          includePendingReview: false,
          limit: compressionLevel === 'compact' ? 4 : compressionLevel === 'balanced' ? 8 : 12,
        }),
        input.projectId ? this.projectDnaService.getSnapshot(input.projectId, userId) : null,
        this.drizzleService.db
          .select()
          .from(aiSessions)
          .where(
            input.projectId
              ? and(eq(aiSessions.userId, userId), eq(aiSessions.projectId, input.projectId))
              : eq(aiSessions.userId, userId),
          )
          .orderBy(desc(aiSessions.createdAt))
          .limit(3),
        input.projectId
          ? this.drizzleService.db
              .select()
              .from(failureRecords)
              .where(eq(failureRecords.projectId, input.projectId))
              .orderBy(desc(failureRecords.createdAt))
              .limit(4)
          : [],
      ]);

    const sections: Array<{ name: string; body: string }> = [
      {
        name: 'Task Objective',
        body: `Target Platform: ${input.targetPlatform} | Task Type: ${input.taskType}\nObjective: ${input.taskObjective}`,
      },
    ];

    if (personal.identity.confirmedInstructions.length > 0) {
      sections.push({
        name: 'Personal Working Instructions',
        body: personal.identity.confirmedInstructions.map((i) => `- ${i}`).join('\n'),
      });
    }

    if (dna?.architecture || dna?.technologyProfile) {
      sections.push({
        name: 'Project Architecture & Stack',
        body: [
          dna.architecture?.summary,
          dna.technologyProfile?.languages.length
            ? `Languages: ${dna.technologyProfile.languages.join(', ')}`
            : null,
          dna.technologyProfile?.frameworks.length
            ? `Frameworks: ${dna.technologyProfile.frameworks.join(', ')}`
            : null,
          dna.decisions.length > 0
            ? `Accepted Decisions: ${dna.decisions
                .filter((d) => d.status === 'accepted')
                .slice(0, 4)
                .map((d) => d.title)
                .join('; ')}`
            : null,
        ]
          .filter(Boolean)
          .join('\n'),
      });
    }

    const unresolved = recentSessionRows.flatMap((s) => s.unresolvedIssues).slice(0, 5);
    if (recentSessionRows.length > 0 || unresolved.length > 0) {
      sections.push({
        name: 'Session Continuity & Progress',
        body: [
          ...recentSessionRows.map((s) => `- Prior (${s.platformId}): ${s.title} — ${s.summary.slice(0, 140)}`),
          ...(unresolved.length > 0
            ? [`Unresolved Issues:\n${unresolved.map((u) => `  * ${u}`).join('\n')}`]
            : []),
        ].join('\n'),
      });
    }

    if (retrieved.items.length > 0) {
      sections.push({
        name: 'Relevant Verified Memories',
        body: retrieved.items
          .map((item) => `- [${item.memory.memoryType}] ${item.memory.title}: ${item.memory.content}`)
          .join('\n'),
      });
    }

    if (recentFailureRows.length > 0) {
      sections.push({
        name: 'Previous Failed Approaches to Avoid',
        body: recentFailureRows
          .map(
            (f) =>
              `- Avoid: ${f.failedApproach} (${f.errorMessage})${f.workingSolution ? ` -> Fix: ${f.workingSolution}` : ''}`,
          )
          .join('\n'),
      });
    }

    // Enforce token budget
    const includedSections: string[] = [];
    const renderedParts: string[] = [];
    let usedTokens = 0;

    for (const sec of sections) {
      const block = `## ${sec.name}\n${sec.body}`;
      const blockTokens = Math.ceil(block.length / 4);
      if (usedTokens + blockTokens > tokenBudget && includedSections.length > 0) {
        continue;
      }
      usedTokens += blockTokens;
      includedSections.push(sec.name);
      renderedParts.push(block);
    }

    const renderedContext = renderedParts.join('\n\n');

    return {
      projectId: input.projectId ?? null,
      targetPlatform: input.targetPlatform,
      taskType: input.taskType,
      compressionLevel,
      tokenBudget,
      estimatedTokens: Math.ceil(renderedContext.length / 4),
      renderedContext,
      includedSections,
      modelRecommendation: modelRec,
    };
  }

  private toUsageDto(row: typeof aiUsageEvents.$inferSelect): AiUsageEventDto {
    return {
      id: row.id,
      userId: row.userId,
      projectId: row.projectId,
      sessionId: row.sessionId,
      handoffId: row.handoffId,
      provider: row.provider,
      model: row.model,
      measurementSource: row.measurementSource as TokenMeasurementSource,
      inputTokens: row.inputTokens,
      outputTokens: row.outputTokens,
      cachedTokens: row.cachedTokens,
      reasoningTokens: row.reasoningTokens,
      contextWindowMax: row.contextWindowMax,
      contextUtilizationPct: row.contextUtilizationPct,
      estimatedCostUsd: row.estimatedCostUsd,
      currency: row.currency,
      confidence: row.confidence,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
