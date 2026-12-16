import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import type {
  CaptureOrigin,
  DispatchHandoffPayload,
  DispatchHandoffResultDto,
  HandoffDestination,
  HandoffPackageDto,
  HandoffPackageStatus,
  HandoffSnapshotDto,
  MarkHandoffDeliveredPayload,
  PrepareHandoffPayload,
  RepositoryRefreshResultDto,
  TaggedItemDto,
} from '@contextbridge/shared-types';
import { AuditService } from '../../common/audit/audit.service';
import { DrizzleService } from '../../database/drizzle.service';
import { aiSessions, failureRecords, handoffPackages, tasks } from '../../database/schema';
import type { AuthRequestMeta } from '../auth/auth.service';
import { HandoffsService } from '../handoffs/handoffs.service';
import { MemoryService } from '../memories/memory.service';
import { CodingDnaService } from '../personal-intelligence/coding-dna.service';
import { PersonalIntelligenceService } from '../personal-intelligence/personal-intelligence.service';
import { ProjectDnaService } from '../project-dna/project-dna.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { getHandoffPlatform } from './handoff-platforms';
import { estimateTokens, renderHandoffMarkdown } from './handoff-renderer';
import { ConflictsService } from './conflicts.service';
import { RepositoryRefreshService } from './repository-refresh.service';
import { TimelineService } from './timeline.service';
import {
  type AnalysisInput,
  computeStaleness,
  computeWarnings,
  countProvenance,
  inferNextAction,
  isTestPossiblyStale,
  latestTestPerCommand,
  looksComplete,
} from './working-state-analysis';
import {
  WORKING_TREE_ACTOR,
  asOrigin,
  canonicalJson,
  normalizeActor,
  redact,
  sha256,
  toActorDto,
} from './working-state.helpers';
import {
  type ChangeRow,
  type GatheredWorkingState,
  type ItemRow,
  WorkingStateService,
} from './working-state.service';
import { WorkingStateStore } from './working-state.store';

type PackageRow = typeof handoffPackages.$inferSelect;

const MAX_FILES_IN_HANDOFF = 60;
const MAX_MEMORIES = 8;
const MAX_INSTRUCTIONS = 15;

const tag = (item: ItemRow): TaggedItemDto => ({
  title: item.title,
  detail: item.detail,
  status: item.status as TaggedItemDto['status'],
  origin: asOrigin(item.origin),
  actor: toActorDto(item),
});

@Injectable()
export class HandoffPackagesService {
  constructor(
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
    @Inject(ProjectAccessService) private readonly projectAccess: ProjectAccessService,
    @Inject(WorkingStateService) private readonly workingState: WorkingStateService,
    @Inject(WorkingStateStore) private readonly store: WorkingStateStore,
    @Inject(RepositoryRefreshService) private readonly repository: RepositoryRefreshService,
    @Inject(ConflictsService) private readonly conflicts: ConflictsService,
    @Inject(MemoryService) private readonly memoryService: MemoryService,
    @Inject(PersonalIntelligenceService) private readonly personal: PersonalIntelligenceService,
    @Inject(CodingDnaService) private readonly codingDna: CodingDnaService,
    @Inject(ProjectDnaService) private readonly projectDna: ProjectDnaService,
    @Inject(HandoffsService) private readonly handoffs: HandoffsService,
    @Inject(TimelineService) private readonly timeline: TimelineService,
    @Inject(AuditService) private readonly auditService: AuditService,
  ) {}

  // -------------------------------------------------------------------------------------------
  // Prepare
  // -------------------------------------------------------------------------------------------

  async prepare(
    projectId: string,
    userId: string,
    input: PrepareHandoffPayload,
    meta: AuthRequestMeta,
  ): Promise<HandoffPackageDto> {
    const { project } = await this.projectAccess.assertAccess(projectId, userId, 'editor');
    const platform = getHandoffPlatform(input.destination);

    const initialState = await this.store.ensure(projectId, userId);
    const taskId = input.taskId ?? initialState.activeTaskId ?? null;
    if (input.taskId) {
      const [owned] = await this.drizzleService.db
        .select({ id: tasks.id })
        .from(tasks)
        .where(and(eq(tasks.id, input.taskId), eq(tasks.projectId, projectId)))
        .limit(1);
      if (!owned) throw new NotFoundException({ code: 'TASK_NOT_FOUND', message: 'Task not found in this project' });
    }

    // 1. Repository refresh BEFORE anything else is read, so the handoff reflects the repo now.
    let refresh: RepositoryRefreshResultDto | null = null;
    if (input.refreshRepository && initialState.repositoryPath) {
      refresh = await this.repository.refresh(projectId, userId);
    }

    // 2. Gather (after the refresh, so newly detected changes and conflicts are included).
    const gathered = await this.workingState.gather(projectId, taskId);
    const state = gathered.state ?? initialState;

    // 3. Already-completed detection: never hand off finished work by accident.
    const analysisProbe = await this.workingState.buildAnalysisInput(projectId, gathered);
    if (gathered.task?.status === 'completed' && !input.acknowledgeCompletedTask) {
      throw new ConflictException({
        code: 'TASK_ALREADY_COMPLETED',
        message: `Task "${gathered.task.title}" is already completed. Confirm if you still want a handoff for it.`,
        details: [{ field: 'acknowledgeCompletedTask', reason: 'Resend with acknowledgeCompletedTask=true to proceed.' }],
      });
    }

    // 4. Build the provider-independent snapshot.
    const source = await this.resolveSource(projectId, userId, input.source, gathered);
    const analysis: AnalysisInput = { ...analysisProbe, sourceKnown: source.origin !== 'unknown' };
    const snapshot = await this.buildSnapshot({
      projectId,
      projectName: project.name,
      userId,
      destination: input.destination,
      gathered,
      analysis,
      source,
      refresh,
      includeMemories: input.includeMemories,
      userNote: input.note ?? null,
      acknowledgedCompleted: Boolean(gathered.task?.status === 'completed'),
    });

    // 5. Duplicate prevention: identical content for the same project/task/destination is reused.
    // Volatile fields are excluded: when and how often the repository was READ is not content.
    const contentHash = sha256(
      canonicalJson({
        ...snapshot,
        generatedAt: undefined,
        repository: { ...snapshot.repository, refreshedAt: undefined },
      }),
    );
    const [existing] = await this.drizzleService.db
      .select()
      .from(handoffPackages)
      .where(
        and(
          eq(handoffPackages.projectId, projectId),
          eq(handoffPackages.destination, input.destination),
          eq(handoffPackages.contentHash, contentHash),
          ne(handoffPackages.status, 'superseded'),
        ),
      )
      .orderBy(desc(handoffPackages.version))
      .limit(1);
    if (existing && existing.taskId === taskId) {
      return this.toDto(existing, await this.freshnessContext(projectId, [existing]), true);
    }

    // 6. Persist as a new immutable version (older prepared versions become superseded, never deleted).
    const { row: created, duplicate } = await this.insertVersion({
      projectId,
      userId,
      taskId,
      destination: input.destination,
      snapshot,
      contentHash,
      stateVersion: state.version,
      repoHead: state.lastRepoHead,
    });
    if (duplicate) {
      return this.toDto(created, await this.freshnessContext(projectId, [created]), true);
    }

    await this.timeline.record({
      projectId,
      taskId,
      eventType: 'handoff_prepared',
      summary: `Handoff v${created.version} prepared for ${platform.displayName}${gathered.task ? ` (task: ${gathered.task.title})` : ''}`,
      origin: 'manual',
      actor: normalizeActor({ provider: snapshot.source.provider ?? undefined, model: snapshot.source.model ?? undefined }),
      refType: 'handoff_package',
      refId: created.id,
      payload: { version: created.version, destination: input.destination, warnings: snapshot.warnings.length },
      ingestionKey: `handoff:${created.id}`,
      createdBy: userId,
    });
    await this.auditService.record({
      userId,
      projectId,
      action: 'handoff_package.prepare',
      resourceType: 'handoff_package',
      resourceId: created.id,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: { destination: input.destination, version: created.version },
    });

    return this.toDto(created, await this.freshnessContext(projectId, [created]), false);
  }

  private async insertVersion(args: {
    projectId: string;
    userId: string;
    taskId: string | null;
    destination: HandoffDestination;
    snapshot: HandoffSnapshotDto;
    contentHash: string;
    stateVersion: number;
    repoHead: string | null;
  }): Promise<{ row: PackageRow; duplicate: boolean }> {
    const platform = getHandoffPlatform(args.destination);
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        return await this.drizzleService.db.transaction(async (tx) => {
          // Serialise version allocation per project: concurrent preparations queue up here instead
          // of racing for the same version number (the unique index remains the last line of defence).
          await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`handoff_version:${args.projectId}`}))`);

          // Re-check for an identical handoff INSIDE the lock, so two simultaneous identical
          // requests cannot both create a version.
          const [identical] = await tx
            .select()
            .from(handoffPackages)
            .where(
              and(
                eq(handoffPackages.projectId, args.projectId),
                eq(handoffPackages.destination, args.destination),
                eq(handoffPackages.contentHash, args.contentHash),
                ne(handoffPackages.status, 'superseded'),
              ),
            )
            .orderBy(desc(handoffPackages.version))
            .limit(1);
          if (identical && identical.taskId === args.taskId) return { row: identical, duplicate: true };

          const [latest] = await tx
            .select({ version: handoffPackages.version, id: handoffPackages.id })
            .from(handoffPackages)
            .where(eq(handoffPackages.projectId, args.projectId))
            .orderBy(desc(handoffPackages.version))
            .limit(1);
          const version = (latest?.version ?? 0) + 1;
          const markdown = renderHandoffMarkdown(args.snapshot, { version, platform });

          const [previousSame] = await tx
            .select({ id: handoffPackages.id })
            .from(handoffPackages)
            .where(
              and(
                eq(handoffPackages.projectId, args.projectId),
                eq(handoffPackages.destination, args.destination),
                eq(handoffPackages.status, 'prepared'),
              ),
            )
            .orderBy(desc(handoffPackages.version))
            .limit(1);

          const [row] = await tx
            .insert(handoffPackages)
            .values({
              projectId: args.projectId,
              taskId: args.taskId,
              version,
              destination: args.destination,
              status: 'prepared',
              sourceProvider: args.snapshot.source.provider,
              sourceModel: args.snapshot.source.model,
              sourceSessionId: args.snapshot.source.sessionId,
              sourceOrigin: args.snapshot.source.origin,
              stateVersion: args.stateVersion,
              repoHead: args.repoHead,
              contentHash: args.contentHash,
              snapshot: args.snapshot,
              renderedMarkdown: markdown,
              estimatedTokens: estimateTokens(markdown),
              warnings: args.snapshot.warnings,
              supersedesId: previousSame?.id ?? null,
              createdBy: args.userId,
            })
            .returning();

          if (previousSame) {
            await tx
              .update(handoffPackages)
              .set({ status: 'superseded' })
              .where(and(eq(handoffPackages.projectId, args.projectId), eq(handoffPackages.destination, args.destination), eq(handoffPackages.status, 'prepared'), ne(handoffPackages.id, row!.id)));
          }
          return { row: row!, duplicate: false };
        });
      } catch (err) {
        if ((err as { code?: string }).code === '23505' && attempt < 3) continue; // lost a version race: retry
        throw err;
      }
    }
    throw new Error('Could not allocate a handoff version');
  }

  // -------------------------------------------------------------------------------------------
  // Snapshot assembly
  // -------------------------------------------------------------------------------------------

  private async resolveSource(
    projectId: string,
    userId: string,
    explicit: PrepareHandoffPayload['source'],
    gathered: GatheredWorkingState,
  ): Promise<HandoffSnapshotDto['source']> {
    const stated = normalizeActor(explicit);
    if (stated.provider || stated.model || stated.sessionId) {
      return { ...stated, origin: 'manual', basis: 'Stated by the user when preparing this handoff' };
    }

    const reported = [
      ...gathered.items.map((r) => ({ r, at: r.updatedAt })),
      ...gathered.tests.map((r) => ({ r, at: r.recordedAt })),
      ...gathered.changes.map((r) => ({ r, at: r.occurredAt })),
    ]
      .filter(({ r }) => r.origin === 'automatic' && r.actorProvider && r.actorProvider !== WORKING_TREE_ACTOR)
      .sort((a, b) => b.at.getTime() - a.at.getTime())[0];
    if (reported) {
      return {
        provider: reported.r.actorProvider,
        model: reported.r.actorModel,
        sessionId: reported.r.actorSessionId,
        origin: 'automatic',
        basis: 'Most recent activity reported by a tool',
      };
    }

    const [session] = await this.drizzleService.db
      .select()
      .from(aiSessions)
      .where(and(eq(aiSessions.projectId, projectId), eq(aiSessions.userId, userId)))
      .orderBy(desc(aiSessions.createdAt))
      .limit(1);
    if (session) {
      return {
        provider: session.providerUsed ?? session.platformId,
        model: session.modelUsed,
        sessionId: session.id,
        origin: 'manual',
        basis: 'Latest AI session transcript you imported for this project',
      };
    }
    return { provider: null, model: null, sessionId: null, origin: 'unknown', basis: 'No AI tool is identified in the recorded activity' };
  }

  private async buildSnapshot(args: {
    projectId: string;
    projectName: string;
    userId: string;
    destination: HandoffDestination;
    gathered: GatheredWorkingState;
    analysis: AnalysisInput;
    source: HandoffSnapshotDto['source'];
    refresh: RepositoryRefreshResultDto | null;
    includeMemories: boolean;
    userNote: string | null;
    acknowledgedCompleted: boolean;
  }): Promise<HandoffSnapshotDto> {
    const { gathered, analysis } = args;
    const { state, task, items, tests, changes, conflicts } = gathered;

    const bySubtask = (status: string) => items.filter((i) => i.kind === 'subtask' && i.status === status).map(tag);
    const openOfKind = (kind: string) =>
      items.filter((i) => i.kind === kind && i.status !== 'completed' && i.status !== 'dropped').map(tag);

    // Latest result per command, flagged when it may no longer apply.
    const analysisTests = analysis.tests;
    const latestTests = latestTestPerCommand(analysisTests).slice(0, 10);
    const testRows = latestTests.map((t) => {
      const row = tests.find((r) => r.command === t.command && r.recordedAt.getTime() === t.recordedAt.getTime())!;
      return {
        command: row.command,
        outcome: row.outcome as 'passed',
        total: row.total,
        passed: row.passed,
        failed: row.failed,
        summary: row.summary,
        origin: asOrigin(row.origin),
        actor: toActorDto(row),
        recordedAt: row.recordedAt.toISOString(),
        possiblyStale: isTestPossiblyStale(t, analysis.fileChanges, analysis.repo.head),
      };
    });

    const latestPerPath = new Map<string, ChangeRow>();
    for (const change of changes) if (!latestPerPath.has(change.path)) latestPerPath.set(change.path, change);
    const filesChanged = [...latestPerPath.values()].slice(0, MAX_FILES_IN_HANDOFF).map((c) => ({
      path: c.path,
      changeType: c.changeType as 'modified',
      origin: asOrigin(c.origin),
      actor: toActorDto(c),
      occurredAt: c.occurredAt.toISOString(),
    }));

    const failureRows = task
      ? await this.drizzleService.db
          .select()
          .from(failureRecords)
          .where(and(eq(failureRecords.projectId, args.projectId), eq(failureRecords.taskId, task.id)))
          .orderBy(desc(failureRecords.createdAt))
          .limit(10)
      : [];

    // Context from existing services (reused, not duplicated).
    const [personalSnapshot, dnaSnapshot, codingDnaItems] = await Promise.all([
      this.personal.getSnapshot(args.userId).catch(() => null),
      this.projectDna.getSnapshot(args.projectId, args.userId).catch(() => null),
      this.codingDna
        .getRelevantForContext({
          userId: args.userId,
          projectId: args.projectId,
          queryText: `${task?.title ?? ''} ${task?.objective ?? ''}`,
          maxItems: 4,
        })
        .catch(() => []),
    ]);

    let memories: HandoffSnapshotDto['memories'] = [];
    if (args.includeMemories) {
      const query = redact(`${task?.title ?? args.projectName} ${task?.objective ?? ''}`).slice(0, 900).trim() || args.projectName;
      const retrieved = await this.memoryService
        .retrieveMemories(args.userId, { query, projectId: args.projectId, includePendingReview: false, limit: MAX_MEMORIES })
        .catch(() => null);
      memories = (retrieved?.items ?? []).slice(0, MAX_MEMORIES).map((r) => ({
        id: r.memory.id,
        title: r.memory.title,
        content: r.memory.content,
        memoryType: r.memory.memoryType,
        verificationStatus: r.memory.verificationStatus,
        confidence: r.memory.confidence,
      }));
    }

    const acceptedDecisions = (dnaSnapshot?.decisions ?? [])
      .filter((d) => d.status === 'accepted')
      .slice(0, 10)
      .map((d) => ({
        title: d.title,
        detail: d.decision,
        origin: 'manual' as CaptureOrigin,
        basis: 'Accepted project decision (Project DNA)',
      }));
    const workingDecisions = items
      .filter((i) => i.kind === 'decision' && i.status !== 'dropped')
      .map((i) => ({
        title: i.title,
        detail: i.detail,
        origin: asOrigin(i.origin),
        basis: 'Recorded in the working state',
      }));

    const tech = dnaSnapshot?.technologyProfile;
    const projectContext = tech
      ? {
          languages: tech.languages,
          frameworks: tech.frameworks,
          databases: tech.databases,
          conventions: dnaSnapshot?.architecture?.conventions ?? [],
        }
      : null;

    const repoStatus = analysis.repo.status;
    const nextAction = inferNextAction(analysis);
    const warnings = computeWarnings(analysis);
    if (looksComplete(analysis)) {
      warnings.push({
        code: 'task_looks_complete',
        severity: 'info',
        message: 'All subtasks are completed and the latest checks pass, but the task is not marked completed. This is an inference: confirm before closing it.',
      });
    }
    if (args.acknowledgedCompleted) {
      warnings.push({
        code: 'completed_task_acknowledged',
        severity: 'info',
        message: 'This handoff was requested for a task that is already completed.',
      });
    }
    if (args.refresh?.omittedSensitiveFiles) {
      warnings.push({
        code: 'sensitive_files_omitted',
        severity: 'info',
        message: `${args.refresh.omittedSensitiveFiles} changed file(s) that look like secrets or credentials were left out on purpose.`,
      });
    }

    const phaseValue = state?.currentPhase ?? null;
    const summaryValue = state?.summary ?? '';
    const snapshot: HandoffSnapshotDto = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      projectId: args.projectId,
      projectName: args.projectName,
      destination: args.destination,
      source: args.source,
      phase: { value: phaseValue, origin: phaseValue ? 'manual' : 'unknown' },
      summary: { value: summaryValue, origin: summaryValue ? 'manual' : 'unknown' },
      task: task ? { id: task.id, title: task.title, objective: task.objective, status: task.status } : null,
      progress: {
        completed: bySubtask('completed'),
        inProgress: bySubtask('in_progress'),
        pending: bySubtask('pending'),
        blocked: bySubtask('blocked'),
      },
      blockers: openOfKind('blocker'),
      unresolvedIssues: openOfKind('issue'),
      notes: items.filter((i) => i.kind === 'note').map(tag),
      decisions: [...acceptedDecisions, ...workingDecisions],
      filesChanged,
      tests: testRows,
      errorsAndFixes: failureRows.map((f) => ({
        failedApproach: f.failedApproach,
        errorMessage: f.errorMessage,
        workingSolution: f.workingSolution,
        solutionStatus: f.solutionStatus as 'unverified' | 'confirmed',
      })),
      conflicts: conflicts.map((c) => ({
        filePath: c.filePath,
        kind: c.kind,
        severity: c.severity,
        summary: c.summary,
        status: c.status,
      })),
      instructions: [
        ...(personalSnapshot?.identity.confirmedInstructions ?? []),
        ...codingDnaItems.filter((c) => c.confirmed).map((c) => `${c.title}: ${c.content}`),
      ]
        .slice(0, MAX_INSTRUCTIONS)
        .map(redact),
      memories,
      projectContext,
      repository: {
        status: repoStatus,
        branch: state?.lastRepoBranch ?? null,
        head: state?.lastRepoHead ?? null,
        dirty: state?.lastRepoDirty ?? null,
        refreshedAt: state?.lastRepoRefreshAt ? state.lastRepoRefreshAt.toISOString() : null,
        note: state?.lastRepoRefreshNote ?? null,
      },
      nextAction,
      userNote: args.userNote ? redact(args.userNote) : null,
      warnings,
      provenance: { automatic: 0, manual: 0, inferred: 0 },
    };

    const origins: CaptureOrigin[] = [
      ...[...snapshot.progress.completed, ...snapshot.progress.inProgress, ...snapshot.progress.pending, ...snapshot.progress.blocked, ...snapshot.blockers, ...snapshot.unresolvedIssues, ...snapshot.notes].map((i) => i.origin),
      ...snapshot.decisions.map((d) => d.origin),
      ...snapshot.filesChanged.map((f) => f.origin),
      ...snapshot.tests.map((t) => t.origin),
      nextAction.origin,
    ];
    snapshot.provenance = countProvenance(origins);
    return snapshot;
  }

  // -------------------------------------------------------------------------------------------
  // Read
  // -------------------------------------------------------------------------------------------

  async list(projectId: string, userId: string, limit = 30): Promise<HandoffPackageDto[]> {
    await this.projectAccess.assertAccess(projectId, userId, 'viewer');
    const rows = await this.drizzleService.db
      .select()
      .from(handoffPackages)
      .where(eq(handoffPackages.projectId, projectId))
      .orderBy(desc(handoffPackages.version))
      .limit(limit);
    const ctx = await this.freshnessContext(projectId, rows);
    return rows.map((row) => this.toDto(row, ctx, false));
  }

  async get(packageId: string, userId: string): Promise<HandoffPackageDto> {
    const row = await this.load(packageId);
    await this.projectAccess.assertAccess(row.projectId, userId, 'viewer');
    return this.toDto(row, await this.freshnessContext(row.projectId, [row]), false);
  }

  private async load(packageId: string): Promise<PackageRow> {
    const [row] = await this.drizzleService.db.select().from(handoffPackages).where(eq(handoffPackages.id, packageId)).limit(1);
    if (!row) throw new NotFoundException({ code: 'HANDOFF_PACKAGE_NOT_FOUND', message: 'Handoff package not found' });
    return row;
  }

  // -------------------------------------------------------------------------------------------
  // Delivery
  // -------------------------------------------------------------------------------------------

  /** The user says they used the handoff. ContextBridge cannot verify the destination received it. */
  async markDelivered(
    packageId: string,
    userId: string,
    input: MarkHandoffDeliveredPayload,
  ): Promise<HandoffPackageDto> {
    const row = await this.load(packageId);
    await this.projectAccess.assertAccess(row.projectId, userId, 'editor');
    if (row.status === 'superseded') {
      throw new ConflictException({
        code: 'HANDOFF_SUPERSEDED',
        message: 'This handoff was superseded by a newer version. Use the latest version.',
      });
    }
    const [updated] = await this.drizzleService.db
      .update(handoffPackages)
      .set({
        status: row.status === 'dispatched' ? 'dispatched' : 'delivered_manually',
        deliveryMethod: input.method,
        deliveredAt: new Date(),
      })
      .where(eq(handoffPackages.id, packageId))
      .returning();
    await this.timeline.record({
      projectId: row.projectId,
      taskId: row.taskId,
      eventType: 'handoff_delivered',
      summary: `User reported using handoff v${row.version} for ${getHandoffPlatform(row.destination as HandoffDestination).displayName} (${input.method}). ContextBridge cannot verify the tool received it.`,
      origin: 'manual',
      refType: 'handoff_package',
      refId: packageId,
      createdBy: userId,
    });
    return this.toDto(updated!, await this.freshnessContext(row.projectId, [updated!]), false);
  }

  /** Sends the handoff text to a model through the existing handoff providers. */
  async dispatch(
    packageId: string,
    userId: string,
    input: DispatchHandoffPayload,
    meta: AuthRequestMeta,
  ): Promise<DispatchHandoffResultDto> {
    const row = await this.load(packageId);
    await this.projectAccess.assertAccess(row.projectId, userId, 'editor');
    if (row.status === 'superseded') {
      throw new ConflictException({
        code: 'HANDOFF_SUPERSEDED',
        message: 'This handoff was superseded by a newer version. Use the latest version.',
      });
    }
    const external = input.provider !== 'ollama';
    if (external && !input.confirmExternalTransmission) {
      throw new BadRequestException({
        code: 'EXTERNAL_TRANSMISSION_NOT_CONFIRMED',
        message: `Sending this handoff to ${input.provider} transmits its text to a third-party service. Re-send with confirmExternalTransmission=true to authorize it.`,
      });
    }

    const snapshot = row.snapshot;
    const result = await this.handoffs.createHandoff(
      userId,
      {
        projectId: row.projectId,
        ...(row.taskId ? { taskId: row.taskId } : {}),
        taskTitle: (snapshot.task?.title ?? `Handoff v${row.version}`).slice(0, 200).padEnd(3, '.'),
        objective: (snapshot.task?.objective ?? snapshot.summary.value ?? `Continue work on ${snapshot.projectName}`).slice(0, 4000).padEnd(3, '.'),
        provider: input.provider,
        renderedPrompt: row.renderedMarkdown,
      },
      meta,
    );

    const confirmed = result.handoff.deliveryStatus === 'dispatched_confirmed';
    const [updated] = await this.drizzleService.db
      .update(handoffPackages)
      .set({
        taskHandoffId: result.handoff.id,
        ...(confirmed ? { status: 'dispatched', deliveryMethod: `dispatch:${input.provider}`, deliveredAt: new Date() } : {}),
      })
      .where(eq(handoffPackages.id, packageId))
      .returning();

    await this.timeline.record({
      projectId: row.projectId,
      taskId: row.taskId,
      eventType: 'handoff_dispatched',
      summary: `Handoff v${row.version} dispatch to ${input.provider}: ${result.handoff.deliveryStatus}`,
      origin: 'manual',
      refType: 'handoff_package',
      refId: packageId,
      payload: { provider: input.provider, deliveryStatus: result.handoff.deliveryStatus, external },
      createdBy: userId,
    });

    return {
      package: this.toDto(updated!, await this.freshnessContext(row.projectId, [updated!]), false),
      provider: input.provider,
      deliveryStatus: result.handoff.deliveryStatus,
      deliveryNote: result.handoff.deliveryNote,
    };
  }

  // -------------------------------------------------------------------------------------------
  // Staleness
  // -------------------------------------------------------------------------------------------

  private async freshnessContext(projectId: string, rows: PackageRow[]): Promise<FreshnessContext> {
    const state = await this.store.find(projectId);
    const conflicts = await this.conflicts.list(projectId);
    const taskIds = [...new Set(rows.map((r) => r.taskId).filter((id): id is string => Boolean(id)))];
    const taskStatuses = new Map<string, string>();
    if (taskIds.length > 0) {
      const taskRows = await this.drizzleService.db
        .select({ id: tasks.id, status: tasks.status })
        .from(tasks)
        .where(inArray(tasks.id, taskIds));
      for (const t of taskRows) taskStatuses.set(t.id, t.status);
    }
    return {
      stateVersion: state?.version ?? 0,
      repoHead: state?.lastRepoHead ?? null,
      openConflictKeys: conflicts.map((c) => `${c.filePath}|${c.kind}`),
      taskStatuses,
    };
  }

  private toDto(row: PackageRow, ctx: FreshnessContext, duplicateOfExisting: boolean): HandoffPackageDto {
    const staleness = computeStaleness({
      packageStateVersion: row.stateVersion,
      packageRepoHead: row.repoHead,
      packageCreatedAt: row.createdAt,
      packageTaskId: row.taskId,
      packageOpenConflictIds: row.snapshot.conflicts.map((c) => `${c.filePath}|${c.kind}`),
      currentStateVersion: ctx.stateVersion,
      currentRepoHead: ctx.repoHead,
      currentOpenConflictIds: ctx.openConflictKeys,
      taskStatus: row.taskId ? (ctx.taskStatuses.get(row.taskId) ?? null) : null,
    });
    const platform = getHandoffPlatform(row.destination as HandoffDestination);
    return {
      id: row.id,
      projectId: row.projectId,
      taskId: row.taskId,
      version: row.version,
      destination: row.destination as HandoffDestination,
      status: row.status as HandoffPackageStatus,
      stateVersion: row.stateVersion,
      repoHead: row.repoHead,
      contentHash: row.contentHash,
      estimatedTokens: row.estimatedTokens,
      snapshot: row.snapshot,
      renderedMarkdown: row.renderedMarkdown,
      suggestedFileName: platform.suggestedFileName,
      deliveryMethod: row.deliveryMethod,
      deliveredAt: row.deliveredAt ? row.deliveredAt.toISOString() : null,
      taskHandoffId: row.taskHandoffId,
      supersedesId: row.supersedesId,
      createdAt: row.createdAt.toISOString(),
      staleness,
      duplicateOfExisting,
    };
  }
}

interface FreshnessContext {
  stateVersion: number;
  repoHead: string | null;
  openConflictKeys: string[];
  taskStatuses: Map<string, string>;
}
