import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type {
  AnalyzeCodingDnaPayload,
  AnalyzeCodingDnaResultDto,
  CodingDnaAuthorship,
  CodingDnaOverviewDto,
  CodingPatternHistoryDto,
  PersonalCodingDnaSnapshotDto,
  PersonalCodingPatternDto,
  ReviewCodingPatternPayload,
} from '@contextbridge/shared-types';
import { AuditService } from '../../common/audit/audit.service';
import { DrizzleService } from '../../database/drizzle.service';
import {
  aiSessionSignals,
  aiSessions,
  memories,
  memoryEvidence,
  memorySources,
  personalCodingPatternHistory,
  personalCodingPatterns,
  projectArchitecture,
  projectRepositoryProfiles,
  projectTechnologyProfiles,
  projects,
} from '../../database/schema';
import type { AuthRequestMeta } from '../auth/auth.service';
import { ProjectAccessService } from '../projects/project-access.service';
import {
  detectContradictions,
  extractCodingDnaCandidates,
  mergePatternObservation,
  selectCodingDnaForContext,
  type ProjectSignalInput,
  type SelectedCodingDnaItem,
} from './coding-dna-extractor';

@Injectable()
export class CodingDnaService {
  constructor(
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
    @Inject(ProjectAccessService) private readonly projectAccess: ProjectAccessService,
    @Inject(AuditService) private readonly auditService: AuditService,
  ) {}

  async getSnapshot(userId: string): Promise<PersonalCodingDnaSnapshotDto> {
    const accessibleIds = await this.projectAccess.getAccessibleProjectIds(userId);
    const [patternRows, projectRows] = await Promise.all([
      this.drizzleService.db
        .select()
        .from(personalCodingPatterns)
        .where(eq(personalCodingPatterns.userId, userId))
        .orderBy(desc(personalCodingPatterns.lastObservedAt)),
      accessibleIds.length > 0
        ? this.drizzleService.db
            .select({ id: projects.id, name: projects.name })
            .from(projects)
            .where(inArray(projects.id, accessibleIds))
        : Promise.resolve([]),
    ]);

    const projectNameMap = new Map(projectRows.map((p) => [p.id, p.name]));
    const patterns = patternRows.map((r) => this.toPatternDto(r, projectNameMap));

    const authorshipBreakdown: Record<CodingDnaAuthorship, number> = {
      user_authored: 0,
      ai_generated: 0,
      mixed: 0,
      unknown: 0,
    };
    const langSet = new Set<string>();
    const fwSet = new Set<string>();
    let lastAnalyzedAt: string | null = null;

    for (const p of patterns) {
      if (p.status !== 'rejected') {
        authorshipBreakdown[p.authorship] += 1;
        if (p.fingerprint.startsWith('language_framework:lang:')) {
          langSet.add(p.title.replace(/^Uses\s+/i, ''));
        }
        if (p.fingerprint.startsWith('language_framework:fw:')) {
          fwSet.add(p.title.replace(/^Uses\s+/i, ''));
        }
      }
      if (!lastAnalyzedAt || p.lastObservedAt > lastAnalyzedAt) {
        lastAnalyzedAt = p.lastObservedAt;
      }
    }

    const overview: CodingDnaOverviewDto = {
      totalPatterns: patterns.length,
      confirmedCount: patterns.filter((p) => p.status === 'confirmed').length,
      awaitingReviewCount: patterns.filter((p) => p.status === 'awaiting_review').length,
      inferredCount: patterns.filter((p) => p.status === 'inferred').length,
      rejectedCount: patterns.filter((p) => p.status === 'rejected').length,
      globalCount: patterns.filter((p) => p.scope === 'global' && p.status !== 'rejected').length,
      projectSpecificCount: patterns.filter((p) => p.scope === 'project' && p.status !== 'rejected').length,
      contradictionsCount: patterns.filter(
        (p) => p.status !== 'rejected' && p.contradictsPatternIds.length > 0,
      ).length,
      enabledForContextCount: patterns.filter(
        (p) => p.enabledForContext && p.status !== 'rejected',
      ).length,
      languages: Array.from(langSet),
      frameworks: Array.from(fwSet),
      authorshipBreakdown,
      lastAnalyzedAt,
    };

    const recentlyDiscovered = [...patterns]
      .sort((a, b) => b.firstObservedAt.localeCompare(a.firstObservedAt))
      .slice(0, 6);

    return {
      overview,
      patterns,
      recentlyDiscovered,
      projects: projectRows,
    };
  }

  async analyzeProjects(
    userId: string,
    input: AnalyzeCodingDnaPayload,
    meta: AuthRequestMeta,
  ): Promise<AnalyzeCodingDnaResultDto> {
    let targetProjectIds: string[];
    if (input.projectId) {
      await this.projectAccess.assertAccess(input.projectId, userId, 'viewer');
      targetProjectIds = [input.projectId];
    } else {
      targetProjectIds = await this.projectAccess.getAccessibleProjectIds(userId);
    }

    if (targetProjectIds.length === 0) {
      return {
        projectsScanned: 0,
        created: 0,
        updated: 0,
        skippedDuplicates: 0,
        contradictionsDetected: 0,
      };
    }

    const [projRows, techRows, archRows, repoRows, sessionRows, signalRows] = await Promise.all([
      this.drizzleService.db
        .select({ id: projects.id, name: projects.name })
        .from(projects)
        .where(inArray(projects.id, targetProjectIds)),
      this.drizzleService.db
        .select()
        .from(projectTechnologyProfiles)
        .where(inArray(projectTechnologyProfiles.projectId, targetProjectIds))
        .orderBy(desc(projectTechnologyProfiles.createdAt)),
      this.drizzleService.db
        .select()
        .from(projectArchitecture)
        .where(inArray(projectArchitecture.projectId, targetProjectIds))
        .orderBy(desc(projectArchitecture.createdAt)),
      this.drizzleService.db
        .select()
        .from(projectRepositoryProfiles)
        .where(inArray(projectRepositoryProfiles.projectId, targetProjectIds))
        .orderBy(desc(projectRepositoryProfiles.createdAt)),
      this.drizzleService.db
        .select()
        .from(aiSessions)
        .where(
          and(eq(aiSessions.userId, userId), inArray(aiSessions.projectId, targetProjectIds)),
        )
        .orderBy(desc(aiSessions.createdAt))
        .limit(50),
      this.drizzleService.db
        .select()
        .from(aiSessionSignals)
        .where(eq(aiSessionSignals.userId, userId))
        .orderBy(desc(aiSessionSignals.createdAt))
        .limit(50),
    ]);

    const latestTech = new Map<string, (typeof techRows)[number]>();
    for (const t of techRows) if (!latestTech.has(t.projectId)) latestTech.set(t.projectId, t);

    const latestArch = new Map<string, (typeof archRows)[number]>();
    for (const a of archRows) if (!latestArch.has(a.projectId)) latestArch.set(a.projectId, a);

    const latestRepo = new Map<string, (typeof repoRows)[number]>();
    for (const r of repoRows) if (!latestRepo.has(r.projectId)) latestRepo.set(r.projectId, r);

    const existingRows = await this.drizzleService.db
      .select()
      .from(personalCodingPatterns)
      .where(eq(personalCodingPatterns.userId, userId));

    const existingByKey = new Map<string, (typeof existingRows)[number]>();
    for (const row of existingRows) {
      existingByKey.set(`${row.scope}:${row.projectId ?? 'global'}:${row.fingerprint}`, row);
    }

    let created = 0;
    let updated = 0;
    let skippedDuplicates = 0;
    const now = new Date();

    for (const proj of projRows) {
      const tech = latestTech.get(proj.id);
      const arch = latestArch.get(proj.id);
      const repo = latestRepo.get(proj.id);
      const projSessions = sessionRows.filter((s) => s.projectId === proj.id);

      const signalInput: ProjectSignalInput = {
        projectId: proj.id,
        projectName: proj.name,
        languages: tech?.languages ?? [],
        frameworks: tech?.frameworks ?? [],
        databases: tech?.databases ?? [],
        conventions: arch?.conventions ?? [],
        filePaths: repo ? Object.keys(repo.fileHashes ?? {}) : [],
        gitAuthors: (repo?.gitInfo.recentCommits ?? []).map((c) => c.author),
        commitSubjects: (repo?.gitInfo.recentCommits ?? []).map((c) => c.subject),
        aiTouchedFiles: projSessions.flatMap((s) => s.activeFiles ?? []),
        sessionSignals: signalRows.map((s) => ({ signalType: s.signalType, excerpt: s.excerpt })),
      };

      const candidates = extractCodingDnaCandidates(signalInput, now);
      for (const candidate of candidates) {
        // Single-project convention always starts as project-scoped, never global!
        const globalMatch = existingByKey.get(`global:global:${candidate.fingerprint}`);
        const projKey = `project:${proj.id}:${candidate.fingerprint}`;
        const existing = globalMatch ?? existingByKey.get(projKey);

        if (!existing) {
          const [inserted] = await this.drizzleService.db
            .insert(personalCodingPatterns)
            .values({
              userId,
              projectId: proj.id,
              fingerprint: candidate.fingerprint,
              category: candidate.category,
              title: candidate.title,
              description: candidate.description,
              scope: 'project',
              status: 'inferred',
              authorship: candidate.authorship,
              confidence: candidate.confidence,
              observationCount: 1,
              sourceProjectIds: [proj.id],
              filePaths: candidate.evidence.filePath ? [candidate.evidence.filePath] : [],
              evidence: [candidate.evidence],
              firstObservedAt: now,
              lastObservedAt: now,
            })
            .returning();

          if (inserted) {
            existingByKey.set(projKey, inserted);
            await this.recordHistory(inserted.id, userId, 'discovered', {}, {
              status: inserted.status,
              scope: inserted.scope,
              confidence: inserted.confidence,
            }, `Discovered in ${proj.name}`);
            created += 1;
          }
        } else {
          const merged = mergePatternObservation(
            {
              observationCount: existing.observationCount,
              confidence: existing.confidence,
              sourceProjectIds: existing.sourceProjectIds,
              filePaths: existing.filePaths,
              evidence: existing.evidence,
              status: existing.status as PersonalCodingPatternDto['status'],
              authorship: existing.authorship as CodingDnaAuthorship,
              lastObservedAt: existing.lastObservedAt.toISOString(),
            },
            candidate,
          );

          if (merged.duplicate) {
            skippedDuplicates += 1;
            continue;
          }

          const [saved] = await this.drizzleService.db
            .update(personalCodingPatterns)
            .set({
              observationCount: merged.observationCount,
              confidence: merged.confidence,
              sourceProjectIds: merged.sourceProjectIds,
              filePaths: merged.filePaths,
              evidence: merged.evidence,
              status: merged.status,
              authorship: merged.authorship,
              lastObservedAt: new Date(merged.lastObservedAt),
              updatedAt: now,
            })
            .where(eq(personalCodingPatterns.id, existing.id))
            .returning();

          if (saved) {
            const key = `${saved.scope}:${saved.projectId ?? 'global'}:${saved.fingerprint}`;
            existingByKey.set(key, saved);
            await this.recordHistory(
              saved.id,
              userId,
              'observed',
              { observationCount: existing.observationCount, confidence: existing.confidence },
              { observationCount: saved.observationCount, confidence: saved.confidence },
              `New observation in ${proj.name}`,
            );
            updated += 1;
          }
        }
      }
    }

    const contradictionsDetected = await this.refreshContradictions(userId);

    await this.auditService.record({
      userId,
      action: 'personal.coding_dna.analyze',
      resourceType: 'personal_coding_patterns',
      resourceId: input.projectId ?? userId,
      outcome: 'success',
      metadata: { projectsScanned: projRows.length, created, updated, skippedDuplicates },
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    return {
      projectsScanned: projRows.length,
      created,
      updated,
      skippedDuplicates,
      contradictionsDetected,
    };
  }

  async reviewPattern(
    userId: string,
    patternId: string,
    input: ReviewCodingPatternPayload,
    meta: AuthRequestMeta,
  ): Promise<PersonalCodingPatternDto> {
    const existingRows = await this.drizzleService.db
      .select()
      .from(personalCodingPatterns)
      .where(
        and(eq(personalCodingPatterns.id, patternId), eq(personalCodingPatterns.userId, userId)),
      )
      .limit(1);

    const existing = existingRows[0];
    if (!existing) {
      throw new NotFoundException('Coding pattern not found');
    }

    if (input.projectId) {
      await this.projectAccess.assertAccess(input.projectId, userId, 'viewer');
    }

    const now = new Date();
    const patch: Record<string, unknown> = { updatedAt: now };
    let historyAction: CodingPatternHistoryDto['action'] = 'edited';

    if (input.action === 'approve') {
      patch.status = 'confirmed';
      patch.reviewedAt = now;
      patch.confidence = Math.max(existing.confidence, 0.9);
      historyAction = 'approved';
    } else if (input.action === 'reject') {
      patch.status = 'rejected';
      patch.enabledForContext = false;
      patch.reviewedAt = now;
      historyAction = 'rejected';
    } else if (input.action === 'edit') {
      if (input.title !== undefined) patch.title = input.title;
      if (input.description !== undefined) patch.description = input.description;
      if (input.category !== undefined) patch.category = input.category;
      historyAction = 'edited';
    } else if (input.action === 'set_scope') {
      if (input.scope === 'global') {
        patch.scope = 'global';
        patch.projectId = null;
      } else if (input.scope === 'project') {
        const pid = input.projectId ?? existing.projectId;
        if (!pid) throw new BadRequestException('projectId is required for project scope');
        patch.scope = 'project';
        patch.projectId = pid;
      }
      historyAction = 'scope_changed';
    } else if (input.action === 'toggle_context') {
      patch.enabledForContext = input.enabledForContext ?? !existing.enabledForContext;
      historyAction = 'context_toggled';
    }

    const [updated] = await this.drizzleService.db
      .update(personalCodingPatterns)
      .set(patch)
      .where(eq(personalCodingPatterns.id, patternId))
      .returning();

    await this.recordHistory(
      patternId,
      userId,
      historyAction,
      {
        status: existing.status,
        scope: existing.scope,
        title: existing.title,
        description: existing.description,
        enabledForContext: existing.enabledForContext,
      },
      {
        status: updated!.status,
        scope: updated!.scope,
        title: updated!.title,
        description: updated!.description,
        enabledForContext: updated!.enabledForContext,
      },
      input.note ?? `User action: ${input.action}`,
    );

    if (input.action === 'approve' && input.saveToMemory) {
      await this.savePatternToMemorySandbox(userId, updated!);
    }

    await this.refreshContradictions(userId);

    const refreshed = (
      await this.drizzleService.db
        .select()
        .from(personalCodingPatterns)
        .where(eq(personalCodingPatterns.id, patternId))
        .limit(1)
    )[0]!;

    await this.auditService.record({
      userId,
      action: `personal.coding_dna.${input.action}`,
      resourceType: 'personal_coding_pattern',
      resourceId: patternId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    const projectNameMap = new Map<string, string>();
    if (refreshed.projectId) {
      const p = await this.drizzleService.db
        .select({ id: projects.id, name: projects.name })
        .from(projects)
        .where(eq(projects.id, refreshed.projectId))
        .limit(1);
      if (p[0]) projectNameMap.set(p[0].id, p[0].name);
    }

    return this.toPatternDto(refreshed, projectNameMap);
  }

  async getPatternHistory(userId: string, patternId: string): Promise<CodingPatternHistoryDto[]> {
    const owned = await this.drizzleService.db
      .select({ id: personalCodingPatterns.id })
      .from(personalCodingPatterns)
      .where(
        and(eq(personalCodingPatterns.id, patternId), eq(personalCodingPatterns.userId, userId)),
      )
      .limit(1);
    if (!owned[0]) {
      throw new NotFoundException('Coding pattern not found');
    }

    const rows = await this.drizzleService.db
      .select()
      .from(personalCodingPatternHistory)
      .where(eq(personalCodingPatternHistory.patternId, patternId))
      .orderBy(desc(personalCodingPatternHistory.createdAt));

    return rows.map((r) => ({
      id: r.id,
      patternId: r.patternId,
      action: r.action as CodingPatternHistoryDto['action'],
      previousState: r.previousState,
      newState: r.newState,
      note: r.note,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async getRelevantForContext(args: {
    userId: string;
    projectId: string;
    queryText?: string;
    projectLanguages?: string[];
    maxItems?: number;
  }): Promise<SelectedCodingDnaItem[]> {
    const snapshot = await this.getSnapshot(args.userId);
    return selectCodingDnaForContext({
      patterns: snapshot.patterns,
      projectId: args.projectId,
      ...(args.queryText !== undefined ? { queryText: args.queryText } : {}),
      ...(args.projectLanguages !== undefined ? { projectLanguages: args.projectLanguages } : {}),
      ...(args.maxItems !== undefined ? { maxItems: args.maxItems } : {}),
    });
  }

  private async refreshContradictions(userId: string): Promise<number> {
    const rows = await this.drizzleService.db
      .select()
      .from(personalCodingPatterns)
      .where(eq(personalCodingPatterns.userId, userId));

    const map = detectContradictions(
      rows.map((r) => ({
        id: r.id,
        fingerprint: r.fingerprint,
        status: r.status as PersonalCodingPatternDto['status'],
      })),
    );

    let count = 0;
    for (const row of rows) {
      const next = map.get(row.id) ?? [];
      if (next.length > 0) count += 1;
      if (JSON.stringify(next) !== JSON.stringify(row.contradictsPatternIds)) {
        await this.drizzleService.db
          .update(personalCodingPatterns)
          .set({ contradictsPatternIds: next })
          .where(eq(personalCodingPatterns.id, row.id));
      }
    }
    return count;
  }

  private async savePatternToMemorySandbox(
    userId: string,
    row: typeof personalCodingPatterns.$inferSelect,
  ) {
    const [mem] = await this.drizzleService.db
      .insert(memories)
      .values({
        userId,
        projectId: row.scope === 'project' ? row.projectId : null,
        scope: row.scope === 'project' && row.projectId ? 'project' : 'global',
        memoryType: 'preference',
        title: `Coding DNA: ${row.title}`,
        content: row.description,
        origin: 'inferred',
        status: 'active',
        verificationStatus: 'approved',
        confidence: row.confidence,
        lastConfirmedAt: new Date(),
      })
      .returning();

    if (mem) {
      const [src] = await this.drizzleService.db
        .insert(memorySources)
        .values({
          memoryId: mem.id,
          sourceType: 'coding_dna',
          sourceUri: row.filePaths[0] ?? null,
          metadata: { patternId: row.id, fingerprint: row.fingerprint, category: row.category },
        })
        .returning();

      for (const ev of row.evidence.slice(0, 3)) {
        await this.drizzleService.db.insert(memoryEvidence).values({
          memoryId: mem.id,
          sourceId: src?.id ?? null,
          evidenceType: 'coding_dna_observation',
          excerpt: ev.excerpt,
          filePath: ev.filePath,
        });
      }
    }
  }

  private async recordHistory(
    patternId: string,
    userId: string,
    action: CodingPatternHistoryDto['action'],
    previousState: Record<string, unknown>,
    newState: Record<string, unknown>,
    note: string,
  ) {
    await this.drizzleService.db.insert(personalCodingPatternHistory).values({
      patternId,
      userId,
      action,
      previousState,
      newState,
      note: note.slice(0, 500),
    });
  }

  private toPatternDto(
    row: typeof personalCodingPatterns.$inferSelect,
    projectNameMap: Map<string, string>,
  ): PersonalCodingPatternDto {
    return {
      id: row.id,
      userId: row.userId,
      projectId: row.projectId,
      projectName: row.projectId ? (projectNameMap.get(row.projectId) ?? null) : null,
      fingerprint: row.fingerprint,
      category: row.category as PersonalCodingPatternDto['category'],
      title: row.title,
      description: row.description,
      scope: row.scope as PersonalCodingPatternDto['scope'],
      status: row.status as PersonalCodingPatternDto['status'],
      authorship: row.authorship as PersonalCodingPatternDto['authorship'],
      confidence: row.confidence,
      observationCount: row.observationCount,
      sourceProjectIds: row.sourceProjectIds,
      filePaths: row.filePaths,
      evidence: row.evidence,
      contradictsPatternIds: row.contradictsPatternIds,
      enabledForContext: row.enabledForContext,
      firstObservedAt: row.firstObservedAt.toISOString(),
      lastObservedAt: row.lastObservedAt.toISOString(),
      reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
