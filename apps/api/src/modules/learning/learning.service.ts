import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type {
  CompressionLevel,
  CrossProjectPatternDto,
  CrossProjectPatternType,
  LearningSettingsDto,
  ReviewCrossProjectPatternPayload,
  UpdateLearningSettingsPayload,
  WorkspaceRecommendationDto,
  WorkspaceRecommendationsPayload,
} from '@contextbridge/shared-types';
import { AuditService } from '../../common/audit/audit.service';
import { DrizzleService } from '../../database/drizzle.service';
import {
  aiSessionSignals,
  aiSessions,
  crossProjectPatterns,
  failureRecords,
  learningUserSettings,
  modelPreferences,
  personalIdentityProfiles,
  projectArchitecture,
  projectTechnologyProfiles,
  projects,
  workstyleObservations,
} from '../../database/schema';
import type { AuthRequestMeta } from '../auth/auth.service';
import { ProjectAccessService } from '../projects/project-access.service';

@Injectable()
export class LearningService {
  constructor(
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
    @Inject(ProjectAccessService) private readonly projectAccess: ProjectAccessService,
    @Inject(AuditService) private readonly auditService: AuditService,
  ) {}

  async getSettings(userId: string): Promise<LearningSettingsDto> {
    const rows = await this.drizzleService.db
      .select()
      .from(learningUserSettings)
      .where(eq(learningUserSettings.userId, userId))
      .limit(1);

    if (rows[0]) {
      return {
        learningPaused: rows[0].learningPaused,
        defaultContextBudget: rows[0].defaultContextBudget,
        compressionLevel: rows[0].compressionLevel as CompressionLevel,
      };
    }

    const [created] = await this.drizzleService.db
      .insert(learningUserSettings)
      .values({ userId })
      .onConflictDoNothing()
      .returning();

    const row =
      created ??
      (
        await this.drizzleService.db
          .select()
          .from(learningUserSettings)
          .where(eq(learningUserSettings.userId, userId))
          .limit(1)
      )[0]!;

    return {
      learningPaused: row.learningPaused,
      defaultContextBudget: row.defaultContextBudget,
      compressionLevel: row.compressionLevel as CompressionLevel,
    };
  }

  async updateSettings(
    userId: string,
    input: UpdateLearningSettingsPayload,
    meta: AuthRequestMeta,
  ): Promise<LearningSettingsDto> {
    await this.getSettings(userId);

    const [updated] = await this.drizzleService.db
      .update(learningUserSettings)
      .set({
        ...(input.learningPaused !== undefined ? { learningPaused: input.learningPaused } : {}),
        ...(input.defaultContextBudget !== undefined
          ? { defaultContextBudget: input.defaultContextBudget }
          : {}),
        ...(input.compressionLevel !== undefined
          ? { compressionLevel: input.compressionLevel }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(learningUserSettings.userId, userId))
      .returning();

    await this.auditService.record({
      userId,
      action: 'learning.settings.update',
      resourceType: 'learning_settings',
      resourceId: userId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    return {
      learningPaused: updated!.learningPaused,
      defaultContextBudget: updated!.defaultContextBudget,
      compressionLevel: updated!.compressionLevel as CompressionLevel,
    };
  }

  async runLearningAnalysis(
    userId: string,
    meta: AuthRequestMeta,
  ): Promise<{
    paused: boolean;
    observationsCreatedOrUpdated: number;
    crossProjectPatternsDetected: number;
  }> {
    const settings = await this.getSettings(userId);
    if (settings.learningPaused) {
      return {
        paused: true,
        observationsCreatedOrUpdated: 0,
        crossProjectPatternsDetected: 0,
      };
    }

    const now = new Date();
    let observationsCount = 0;

    // 1. Aggregate session signals into ai_assumption -> repeated_pattern (still pending_review)
    const signals = await this.drizzleService.db
      .select()
      .from(aiSessionSignals)
      .where(eq(aiSessionSignals.userId, userId))
      .orderBy(desc(aiSessionSignals.createdAt))
      .limit(100);

    const existingObs = await this.drizzleService.db
      .select()
      .from(workstyleObservations)
      .where(eq(workstyleObservations.userId, userId));

    // Idempotency: signals are immutable and timestamped by the database, and every observation
    // update stamps `lastSeenAt` with the database clock. A signal is therefore "already counted"
    // exactly when a matching observation was last seen at or after the signal was created.
    // Re-running the analysis (or retrying a request) can never inflate occurrence counts.
    const observationKey = (text: string) => text.toLowerCase().slice(0, 70);
    const unprocessedSignals = signals.filter((sig) => {
      const key = observationKey(sig.excerpt);
      const counted = existingObs.find((o) => observationKey(o.observation) === key);
      return !counted || sig.createdAt.getTime() > counted.lastSeenAt.getTime();
    });

    for (const sig of unprocessedSignals.reverse()) {
      const norm = observationKey(sig.excerpt);
      const match = existingObs.find((o) => observationKey(o.observation) === norm);

      if (match) {
        const nextOcc = match.occurrenceCount + 1;
        const nextClass =
          match.classification === 'confirmed_preference'
            ? 'confirmed_preference'
            : nextOcc >= 2
              ? 'repeated_pattern'
              : 'ai_assumption';

        const [updatedObs] = await this.drizzleService.db
          .update(workstyleObservations)
          .set({
            occurrenceCount: nextOcc,
            classification: nextClass,
            lastSeenAt: sql`now()`,
            updatedAt: now,
          })
          .where(eq(workstyleObservations.id, match.id))
          .returning();
        match.occurrenceCount = nextOcc;
        match.classification = nextClass;
        if (updatedObs) match.lastSeenAt = updatedObs.lastSeenAt;
        observationsCount++;
      } else {
        const [inserted] = await this.drizzleService.db
          .insert(workstyleObservations)
          .values({
            userId,
            signalType: sig.signalType,
            observation: sig.excerpt,
            sourceRef: `ai_session:${sig.sessionId}`,
            status: 'pending_review',
            classification: 'ai_assumption',
            occurrenceCount: 1,
            confidence: sig.confidence,
            firstSeenAt: sql`now()`,
            lastSeenAt: sql`now()`,
          })
          .returning();
        if (inserted) {
          existingObs.push(inserted);
          observationsCount++;
        }
      }
    }

    // 2. Detect cross-project patterns across accessible projects (>= 2 projects)
    const projectIds = await this.projectAccess.getAccessibleProjectIds(userId);
    let patternsDetected = 0;

    if (projectIds.length >= 2) {
      const techProfiles = await this.drizzleService.db
        .select()
        .from(projectTechnologyProfiles)
        .where(inArray(projectTechnologyProfiles.projectId, projectIds));

      const archRows = await this.drizzleService.db
        .select()
        .from(projectArchitecture)
        .where(inArray(projectArchitecture.projectId, projectIds));

      const techToProjects = new Map<string, Set<string>>();
      for (const tp of techProfiles) {
        for (const tech of [...tp.languages, ...tp.frameworks, ...tp.databases]) {
          const set = techToProjects.get(tech) ?? new Set<string>();
          set.add(tp.projectId);
          techToProjects.set(tech, set);
        }
      }

      const convToProjects = new Map<string, Set<string>>();
      for (const arch of archRows) {
        for (const conv of arch.conventions) {
          const set = convToProjects.get(conv) ?? new Set<string>();
          set.add(arch.projectId);
          convToProjects.set(conv, set);
        }
      }

      const existingPatterns = await this.drizzleService.db
        .select()
        .from(crossProjectPatterns)
        .where(eq(crossProjectPatterns.userId, userId));

      for (const [tech, projSet] of techToProjects.entries()) {
        if (projSet.size < 2) continue;
        const title = `Recurring stack preference: ${tech}`;
        const existing = existingPatterns.find((p) => p.title === title);
        const ids = Array.from(projSet);
        if (existing) {
          await this.drizzleService.db
            .update(crossProjectPatterns)
            .set({
              supportingProjectIds: ids,
              occurrenceCount: ids.length,
              confidence: Math.min(0.95, 0.6 + ids.length * 0.1),
              updatedAt: now,
            })
            .where(eq(crossProjectPatterns.id, existing.id));
        } else {
          await this.drizzleService.db.insert(crossProjectPatterns).values({
            userId,
            patternType: 'library',
            title,
            description: `Observed ${tech} across ${ids.length} of your projects.`,
            technologies: [tech],
            supportingProjectIds: ids,
            occurrenceCount: ids.length,
            confidence: Math.min(0.95, 0.6 + ids.length * 0.1),
            status: 'pending_review',
          });
        }
        patternsDetected++;
      }

      for (const [conv, projSet] of convToProjects.entries()) {
        if (projSet.size < 2) continue;
        const title = `Recurring convention: ${conv}`.slice(0, 200);
        const existing = existingPatterns.find((p) => p.title === title);
        const ids = Array.from(projSet);
        if (!existing) {
          await this.drizzleService.db.insert(crossProjectPatterns).values({
            userId,
            patternType: 'convention',
            title,
            description: `Convention "${conv}" observed across ${ids.length} projects.`,
            technologies: [],
            supportingProjectIds: ids,
            occurrenceCount: ids.length,
            confidence: 0.78,
            status: 'pending_review',
          });
          patternsDetected++;
        }
      }
    }

    await this.auditService.record({
      userId,
      action: 'learning.analyze',
      resourceType: 'learning_engine',
      resourceId: userId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: { observationsCount, patternsDetected },
    });

    return {
      paused: false,
      observationsCreatedOrUpdated: observationsCount,
      crossProjectPatternsDetected: patternsDetected,
    };
  }

  async listCrossProjectPatterns(userId: string): Promise<CrossProjectPatternDto[]> {
    const rows = await this.drizzleService.db
      .select()
      .from(crossProjectPatterns)
      .where(eq(crossProjectPatterns.userId, userId))
      .orderBy(desc(crossProjectPatterns.occurrenceCount), desc(crossProjectPatterns.updatedAt));

    return rows.map((r) => this.toPatternDto(r));
  }

  async reviewCrossProjectPattern(
    patternId: string,
    userId: string,
    input: ReviewCrossProjectPatternPayload,
    meta: AuthRequestMeta,
  ): Promise<CrossProjectPatternDto> {
    const nextStatus = input.action === 'approve' ? 'approved' : 'rejected';
    const [updated] = await this.drizzleService.db
      .update(crossProjectPatterns)
      .set({ status: nextStatus, updatedAt: new Date() })
      .where(and(eq(crossProjectPatterns.id, patternId), eq(crossProjectPatterns.userId, userId)))
      .returning();

    if (!updated) {
      throw new NotFoundException({
        code: 'PATTERN_NOT_FOUND',
        message: 'Cross-project pattern not found',
      });
    }

    await this.auditService.record({
      userId,
      action: `learning.pattern.${input.action}`,
      resourceType: 'cross_project_pattern',
      resourceId: patternId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    return this.toPatternDto(updated);
  }

  async getWorkspaceRecommendations(
    userId: string,
    input: WorkspaceRecommendationsPayload,
  ): Promise<WorkspaceRecommendationDto> {
    const detected = Array.from(
      new Set([...input.languages, ...input.frameworks, ...input.databases]),
    );
    const detectedLower = new Set(detected.map((t) => t.toLowerCase()));

    const [settings, identityRows, patterns, projectIds, prefRows] = await Promise.all([
      this.getSettings(userId),
      this.drizzleService.db
        .select()
        .from(personalIdentityProfiles)
        .where(eq(personalIdentityProfiles.userId, userId))
        .limit(1),
      this.drizzleService.db
        .select()
        .from(crossProjectPatterns)
        .where(
          and(
            eq(crossProjectPatterns.userId, userId),
            eq(crossProjectPatterns.status, 'approved'),
          ),
        ),
      this.projectAccess.getAccessibleProjectIds(userId),
      this.drizzleService.db
        .select()
        .from(modelPreferences)
        .where(
          and(
            eq(modelPreferences.userId, userId),
            eq(modelPreferences.taskType, input.taskType),
          ),
        )
        .limit(1),
    ]);

    const similarProjects: WorkspaceRecommendationDto['similarProjects'] = [];
    let mistakesToAvoid: string[] = [];

    if (projectIds.length > 0) {
      const [projRows, techRows, failureRows] = await Promise.all([
        this.drizzleService.db.select().from(projects).where(inArray(projects.id, projectIds)),
        this.drizzleService.db
          .select()
          .from(projectTechnologyProfiles)
          .where(inArray(projectTechnologyProfiles.projectId, projectIds)),
        this.drizzleService.db
          .select()
          .from(failureRecords)
          .where(inArray(failureRecords.projectId, projectIds))
          .orderBy(desc(failureRecords.createdAt))
          .limit(10),
      ]);

      for (const proj of projRows) {
        const tp = techRows.find((t) => t.projectId === proj.id);
        if (!tp) continue;
        const projTechs = [...tp.languages, ...tp.frameworks, ...tp.databases];
        const matched = projTechs.filter((t) => detectedLower.has(t.toLowerCase()));
        if (matched.length > 0) {
          similarProjects.push({ id: proj.id, name: proj.name, matchedTechnologies: matched });
        }
      }

      mistakesToAvoid = failureRows.map(
        (f) => `${f.failedApproach} -> ${f.errorMessage}${f.workingSolution ? ` (Fix: ${f.workingSolution})` : ''}`,
      );
    }

    const pref = prefRows[0];
    const modelRecommendation = pref
      ? {
          taskType: input.taskType,
          recommendedProvider: pref.preferredProvider,
          recommendedModel: pref.preferredModel,
          reason: `Matched your configured preference for '${input.taskType}' tasks.`,
          confidence: 0.95,
          evidenceCount: 1,
          isUserConfigured: true,
          suggestedContextBudget: settings.defaultContextBudget,
        }
      : {
          taskType: input.taskType,
          recommendedProvider: 'any_configured',
          recommendedModel: 'user_choice',
          reason:
            'No task-specific model preference configured yet; choose any preferred model in Settings.',
          confidence: 0.5,
          evidenceCount: 0,
          isUserConfigured: false,
          suggestedContextBudget: settings.defaultContextBudget,
        };

    const identity = identityRows[0];
    return {
      detectedTechnologies: detected,
      similarProjects: similarProjects.slice(0, 5),
      reusablePatterns: patterns.map((p) => this.toPatternDto(p)),
      personalPreferences: [
        ...(identity?.primaryLanguages.length
          ? [`Primary languages: ${identity.primaryLanguages.join(', ')}`]
          : []),
        ...(identity?.preferredStack.length
          ? [`Preferred stack: ${identity.preferredStack.join(', ')}`]
          : []),
      ],
      mistakesToAvoid: mistakesToAvoid.slice(0, 5),
      recommendedInstructions: identity?.confirmedInstructions ?? [],
      modelRecommendation,
      suggestedContextBudget: settings.defaultContextBudget,
    };
  }

  async exportLearnedData(userId: string) {
    const [settings, observations, patterns, sessions, prefs] = await Promise.all([
      this.getSettings(userId),
      this.drizzleService.db
        .select()
        .from(workstyleObservations)
        .where(eq(workstyleObservations.userId, userId)),
      this.drizzleService.db
        .select()
        .from(crossProjectPatterns)
        .where(eq(crossProjectPatterns.userId, userId)),
      this.drizzleService.db
        .select()
        .from(aiSessions)
        .where(eq(aiSessions.userId, userId)),
      this.drizzleService.db
        .select()
        .from(modelPreferences)
        .where(eq(modelPreferences.userId, userId)),
    ]);

    return {
      exportedAt: new Date().toISOString(),
      settings,
      observations,
      crossProjectPatterns: patterns,
      sessions,
      modelPreferences: prefs,
    };
  }

  async deleteLearnedData(userId: string, meta: AuthRequestMeta): Promise<{ deleted: true }> {
    await this.drizzleService.db.transaction(async (tx) => {
      await tx.delete(workstyleObservations).where(eq(workstyleObservations.userId, userId));
      await tx.delete(crossProjectPatterns).where(eq(crossProjectPatterns.userId, userId));
      await tx.delete(aiSessionSignals).where(eq(aiSessionSignals.userId, userId));
      await tx.delete(aiSessions).where(eq(aiSessions.userId, userId));
    });

    await this.auditService.record({
      userId,
      action: 'learning.data.delete',
      resourceType: 'learning_engine',
      resourceId: userId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    return { deleted: true };
  }

  private toPatternDto(row: typeof crossProjectPatterns.$inferSelect): CrossProjectPatternDto {
    return {
      id: row.id,
      userId: row.userId,
      patternType: row.patternType as CrossProjectPatternType,
      title: row.title,
      description: row.description,
      technologies: row.technologies,
      supportingProjectIds: row.supportingProjectIds,
      occurrenceCount: row.occurrenceCount,
      confidence: row.confidence,
      status: row.status as CrossProjectPatternDto['status'],
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
