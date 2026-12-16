import { randomUUID } from 'node:crypto';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, desc, eq, isNull, ne, or, type SQL } from 'drizzle-orm';
import type {
  ConflictDto,
  CreateWorkItemPayload,
  CreateWorkingTaskPayload,
  FileChangeDto,
  HandoffDestination,
  HandoffPackageStatus,
  IngestWorkingStatePayload,
  RecordTestResultPayload,
  ReportFileChangesPayload,
  ResolveConflictPayload,
  TaskDto,
  TimelinePageDto,
  TimelineQuery,
  UpdateWorkItemPayload,
  UpdateWorkingStatePayload,
  UpdateWorkingTaskPayload,
  WorkItemDto,
  WorkingStateViewDto,
  TestResultDto,
} from '@contextbridge/shared-types';
import { AuditService } from '../../common/audit/audit.service';
import { DrizzleService } from '../../database/drizzle.service';
import {
  handoffPackages,
  projectRepositoryProfiles,
  projectWorkingStates,
  tasks,
  workingStateFileChanges,
  workingStateItems,
  workingStateTestResults,
} from '../../database/schema';
import type { AuthRequestMeta } from '../auth/auth.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { ConflictsService } from './conflicts.service';
import { repositoryStateOf } from './repository-refresh.service';
import { type DbExecutor, TimelineService } from './timeline.service';
import {
  type AnalysisInput,
  computeWarnings,
  countProvenance,
} from './working-state-analysis';
import {
  WORKING_TREE_ACTOR,
  actorColumns,
  actorKeyOf,
  asOrigin,
  deriveIngestionKey,
  normalizeActor,
  redact,
  redactOptional,
  toFileChangeDto,
  toTestResultDto,
  toWorkItemDto,
} from './working-state.helpers';
import { type WorkingStateRow, WorkingStateStore } from './working-state.store';

type TaskRow = typeof tasks.$inferSelect;
type ItemRow = typeof workingStateItems.$inferSelect;
type TestRow = typeof workingStateTestResults.$inferSelect;
type ChangeRow = typeof workingStateFileChanges.$inferSelect;

export function toTaskDto(row: TaskRow): TaskDto {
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

export interface GatheredWorkingState {
  state: WorkingStateRow | null;
  task: TaskRow | null;
  items: ItemRow[];
  tests: TestRow[];
  changes: ChangeRow[];
  conflicts: ConflictDto[];
}

export interface IngestResult {
  duplicate: boolean;
  itemsRecorded: number;
  testsRecorded: number;
  filesRecorded: number;
  noteRecorded: boolean;
  conflictsDetected: number;
  stateVersion: number;
}

const shaPrefixMatches = (a: string, b: string) => a.startsWith(b) || b.startsWith(a);

@Injectable()
export class WorkingStateService {
  constructor(
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
    @Inject(ProjectAccessService) private readonly projectAccess: ProjectAccessService,
    @Inject(WorkingStateStore) private readonly store: WorkingStateStore,
    @Inject(TimelineService) private readonly timeline: TimelineService,
    @Inject(ConflictsService) private readonly conflicts: ConflictsService,
    @Inject(AuditService) private readonly auditService: AuditService,
  ) {}

  // -------------------------------------------------------------------------------------------
  // Reading
  // -------------------------------------------------------------------------------------------

  /** Loads everything the view and the handoff builder need, scoped to one task when given. */
  async gather(projectId: string, taskId: string | null): Promise<GatheredWorkingState> {
    const db = this.drizzleService.db;
    const state = await this.store.find(projectId);

    let task: TaskRow | null = null;
    if (taskId) {
      [task = null] = await db
        .select()
        .from(tasks)
        .where(and(eq(tasks.id, taskId), eq(tasks.projectId, projectId)))
        .limit(1);
    }

    const taskScope = <T extends { taskId: unknown; projectId: unknown }>(col: T): SQL | undefined =>
      taskId ? or(eq(col.taskId as never, taskId), isNull(col.taskId as never)) : undefined;

    const [items, tests, changes, conflicts] = await Promise.all([
      db
        .select()
        .from(workingStateItems)
        .where(
          and(
            eq(workingStateItems.projectId, projectId),
            ne(workingStateItems.status, 'dropped'),
            taskScope(workingStateItems),
          ),
        )
        .orderBy(asc(workingStateItems.createdAt))
        .limit(300),
      db
        .select()
        .from(workingStateTestResults)
        .where(and(eq(workingStateTestResults.projectId, projectId), taskScope(workingStateTestResults)))
        .orderBy(desc(workingStateTestResults.recordedAt))
        .limit(100),
      db
        .select()
        .from(workingStateFileChanges)
        .where(and(eq(workingStateFileChanges.projectId, projectId), taskScope(workingStateFileChanges)))
        .orderBy(desc(workingStateFileChanges.occurredAt))
        .limit(300),
      this.conflicts.list(projectId),
    ]);
    return { state, task, items, tests, changes, conflicts };
  }

  /** Builds the analysis input shared by the dashboard warnings and the handoff builder. */
  async buildAnalysisInput(
    projectId: string,
    gathered: GatheredWorkingState,
    extras: { sourceKnown?: boolean } = {},
  ): Promise<AnalysisInput> {
    const { state, task, items, tests, changes, conflicts } = gathered;
    const repoLinked = Boolean(state?.repositoryPath);
    const status = repoLinked ? ((state?.lastRepoRefreshStatus ?? 'never') as AnalysisInput['repo']['status']) : 'not_linked';
    const anyActor =
      extras.sourceKnown ??
      [...items, ...tests, ...changes].some((r) => r.actorProvider && r.actorProvider !== WORKING_TREE_ACTOR);

    return {
      task: task ? { id: task.id, title: task.title, status: task.status } : null,
      items: items.map((i) => ({ kind: i.kind, title: i.title, status: i.status, origin: asOrigin(i.origin) })),
      tests: tests.map((t) => ({
        command: t.command,
        outcome: t.outcome as AnalysisInput['tests'][number]['outcome'],
        recordedAt: t.recordedAt,
        commitSha: t.commitSha,
      })),
      fileChanges: changes.map((c) => ({ path: c.path, occurredAt: c.occurredAt, origin: asOrigin(c.origin) })),
      openConflicts: conflicts.length,
      repo: {
        linked: repoLinked,
        status,
        head: state?.lastRepoHead ?? null,
        dirty: state?.lastRepoDirty ?? null,
      },
      hasAnyActivity: items.length + tests.length + changes.length > 0,
      sourceKnown: anyActor,
      manualNextAction: state?.nextAction ?? null,
      projectDnaStale: await this.isProjectDnaStale(projectId, state?.lastRepoHead ?? null),
    };
  }

  /** True when the stored repository analysis was made for a different commit than HEAD. */
  async isProjectDnaStale(projectId: string, head: string | null): Promise<boolean | null> {
    if (!head) return null;
    const [profile] = await this.drizzleService.db
      .select({ gitInfo: projectRepositoryProfiles.gitInfo })
      .from(projectRepositoryProfiles)
      .where(eq(projectRepositoryProfiles.projectId, projectId))
      .orderBy(desc(projectRepositoryProfiles.createdAt))
      .limit(1);
    const analysedHead = profile?.gitInfo?.recentCommits?.[0]?.hash;
    if (!analysedHead) return null;
    return !shaPrefixMatches(analysedHead, head);
  }

  async getView(projectId: string, userId: string): Promise<WorkingStateViewDto> {
    await this.projectAccess.assertAccess(projectId, userId, 'viewer');
    const db = this.drizzleService.db;
    const state = await this.store.find(projectId);
    const gathered = await this.gather(projectId, state?.activeTaskId ?? null);

    const [taskRows, latestPackage] = await Promise.all([
      db.select().from(tasks).where(eq(tasks.projectId, projectId)).orderBy(desc(tasks.updatedAt)).limit(30),
      db
        .select()
        .from(handoffPackages)
        .where(eq(handoffPackages.projectId, projectId))
        .orderBy(desc(handoffPackages.version))
        .limit(1),
    ]);

    const analysis = await this.buildAnalysisInput(projectId, gathered);
    const latestPerPath = new Map<string, ChangeRow>();
    for (const change of gathered.changes) if (!latestPerPath.has(change.path)) latestPerPath.set(change.path, change);
    const recentFileChanges: FileChangeDto[] = [...latestPerPath.values()].slice(0, 40).map(toFileChangeDto);

    return {
      projectId,
      version: state?.version ?? 0,
      currentPhase: state?.currentPhase ?? null,
      summary: state?.summary ?? '',
      nextAction: state?.nextAction ?? null,
      updatedAt: (state?.updatedAt ?? new Date(0)).toISOString(),
      repository: repositoryStateOf(state),
      activeTask: gathered.task ? toTaskDto(gathered.task) : null,
      tasks: taskRows.map(toTaskDto),
      items: gathered.items.map(toWorkItemDto),
      recentTests: gathered.tests.slice(0, 10).map(toTestResultDto),
      recentFileChanges,
      openConflicts: gathered.conflicts,
      latestHandoff: latestPackage[0]
        ? {
            id: latestPackage[0].id,
            version: latestPackage[0].version,
            destination: latestPackage[0].destination as HandoffDestination,
            status: latestPackage[0].status as HandoffPackageStatus,
            taskId: latestPackage[0].taskId,
            createdAt: latestPackage[0].createdAt.toISOString(),
          }
        : null,
      provenance: countProvenance([
        ...gathered.items.map((i) => asOrigin(i.origin)),
        ...gathered.tests.map((t) => asOrigin(t.origin)),
        ...recentFileChanges.map((c) => c.origin),
      ]),
      warnings: computeWarnings(analysis),
    };
  }

  async listTimeline(projectId: string, userId: string, query: TimelineQuery): Promise<TimelinePageDto> {
    await this.projectAccess.assertAccess(projectId, userId, 'viewer');
    return this.timeline.list(projectId, query);
  }

  async listConflicts(projectId: string, userId: string): Promise<ConflictDto[]> {
    await this.projectAccess.assertAccess(projectId, userId, 'viewer');
    return this.conflicts.list(projectId, ['open', 'acknowledged', 'resolved', 'dismissed']);
  }

  // -------------------------------------------------------------------------------------------
  // State, tasks
  // -------------------------------------------------------------------------------------------

  async updateState(
    projectId: string,
    userId: string,
    input: UpdateWorkingStatePayload,
    meta: AuthRequestMeta,
  ): Promise<WorkingStateViewDto> {
    await this.projectAccess.assertAccess(projectId, userId, 'editor');

    await this.drizzleService.db.transaction(async (tx) => {
      const state = await this.store.ensure(projectId, userId, tx);
      if (input.expectedVersion !== undefined && state.version !== input.expectedVersion) {
        // Never silently overwrite: someone (or some tool) changed the state since the client read it.
        throw new ConflictException({
          code: 'STATE_VERSION_CONFLICT',
          message: `The working state changed (now version ${state.version}). Reload it and review before saving.`,
          details: [{ field: 'expectedVersion', reason: `current version is ${state.version}` }],
        });
      }
      if (input.activeTaskId) await this.assertTaskInProject(projectId, input.activeTaskId, tx);

      const set: Partial<typeof projectWorkingStates.$inferInsert> = {};
      const changed: string[] = [];
      if (input.currentPhase !== undefined) {
        set.currentPhase = input.currentPhase === null ? null : redact(input.currentPhase);
        changed.push('phase');
      }
      if (input.summary !== undefined) {
        set.summary = input.summary === null ? '' : redact(input.summary);
        changed.push('summary');
      }
      if (input.nextAction !== undefined) {
        set.nextAction = input.nextAction === null ? null : redact(input.nextAction);
        changed.push('next action');
      }
      if (input.activeTaskId !== undefined) {
        set.activeTaskId = input.activeTaskId;
        changed.push('active task');
      }
      await this.store.bump(projectId, userId, tx, set);
      await this.timeline.record(
        {
          projectId,
          taskId: input.activeTaskId ?? state.activeTaskId,
          eventType: 'state_updated',
          summary: `Working state updated: ${changed.join(', ')}`,
          origin: 'manual',
          createdBy: userId,
        },
        tx,
      );
    });

    await this.auditService.record({
      userId,
      projectId,
      action: 'working_state.update',
      resourceType: 'project_working_state',
      resourceId: projectId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });
    return this.getView(projectId, userId);
  }

  async createTask(
    projectId: string,
    userId: string,
    input: CreateWorkingTaskPayload,
  ): Promise<TaskDto> {
    await this.projectAccess.assertAccess(projectId, userId, 'editor');
    const row = await this.drizzleService.db.transaction(async (tx) => {
      await this.store.ensure(projectId, userId, tx);
      const [created] = await tx
        .insert(tasks)
        .values({
          userId,
          projectId,
          title: redact(input.title),
          objective: redact(input.objective),
          status: 'in_progress',
        })
        .returning();
      await this.store.bump(projectId, userId, tx, input.setActive ? { activeTaskId: created!.id } : {});
      await this.timeline.record(
        {
          projectId,
          taskId: created!.id,
          eventType: 'task_created',
          summary: `Task created: ${created!.title}`,
          origin: 'manual',
          refType: 'task',
          refId: created!.id,
          createdBy: userId,
        },
        tx,
      );
      return created!;
    });
    return toTaskDto(row);
  }

  async updateTaskStatus(
    projectId: string,
    taskId: string,
    userId: string,
    input: UpdateWorkingTaskPayload,
  ): Promise<TaskDto> {
    await this.projectAccess.assertAccess(projectId, userId, 'editor');
    const row = await this.drizzleService.db.transaction(async (tx) => {
      await this.assertTaskInProject(projectId, taskId, tx);
      await this.store.ensure(projectId, userId, tx);
      const [updated] = await tx
        .update(tasks)
        .set({ status: input.status, updatedAt: new Date() })
        .where(eq(tasks.id, taskId))
        .returning();
      await this.store.bump(projectId, userId, tx);
      await this.timeline.record(
        {
          projectId,
          taskId,
          eventType: 'task_status',
          summary: `Task "${updated!.title}" marked ${input.status}${input.note ? `: ${input.note}` : ''}`,
          origin: 'manual',
          refType: 'task',
          refId: taskId,
          createdBy: userId,
        },
        tx,
      );
      return updated!;
    });
    return toTaskDto(row);
  }

  /** Edits a task's title and/or objective (used by the workflow to let people refine user tasks). */
  async updateTaskDetails(
    projectId: string,
    taskId: string,
    userId: string,
    input: { title?: string | undefined; objective?: string | undefined },
  ): Promise<TaskDto> {
    await this.projectAccess.assertAccess(projectId, userId, 'editor');
    const row = await this.drizzleService.db.transaction(async (tx) => {
      await this.assertTaskInProject(projectId, taskId, tx);
      await this.store.ensure(projectId, userId, tx);
      const [updated] = await tx
        .update(tasks)
        .set({
          ...(input.title !== undefined ? { title: redact(input.title) } : {}),
          ...(input.objective !== undefined ? { objective: redact(input.objective) } : {}),
          updatedAt: new Date(),
        })
        .where(eq(tasks.id, taskId))
        .returning();
      await this.store.bump(projectId, userId, tx);
      await this.timeline.record(
        {
          projectId,
          taskId,
          eventType: 'task_status',
          summary: `Task "${updated!.title}" was edited`,
          origin: 'manual',
          refType: 'task',
          refId: taskId,
          createdBy: userId,
        },
        tx,
      );
      return updated!;
    });
    return toTaskDto(row);
  }

  // -------------------------------------------------------------------------------------------
  // Work items
  // -------------------------------------------------------------------------------------------

  async createItem(
    projectId: string,
    userId: string,
    input: CreateWorkItemPayload,
  ): Promise<{ item: WorkItemDto; duplicate: boolean }> {
    await this.projectAccess.assertAccess(projectId, userId, 'editor');
    const state = await this.store.ensure(projectId, userId);
    const result = await this.recordItem(projectId, userId, state, input, input.ingestionKey, input.origin, input.actor, undefined, 0);
    if (!result.duplicate) await this.store.bump(projectId, userId);
    return { item: await this.loadItem(result.id), duplicate: result.duplicate };
  }

  async updateItem(
    projectId: string,
    itemId: string,
    userId: string,
    input: UpdateWorkItemPayload,
  ): Promise<WorkItemDto> {
    await this.projectAccess.assertAccess(projectId, userId, 'editor');
    const row = await this.drizzleService.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(workingStateItems)
        .where(and(eq(workingStateItems.id, itemId), eq(workingStateItems.projectId, projectId)))
        .limit(1);
      if (!existing) throw new NotFoundException({ code: 'WORK_ITEM_NOT_FOUND', message: 'Work item not found' });

      const nextStatus = input.status ?? existing.status;
      const [updated] = await tx
        .update(workingStateItems)
        .set({
          ...(input.title !== undefined ? { title: redact(input.title) } : {}),
          ...(input.detail !== undefined ? { detail: redactOptional(input.detail) } : {}),
          status: nextStatus,
          completedAt: nextStatus === 'completed' ? (existing.completedAt ?? new Date()) : null,
          updatedAt: new Date(),
        })
        .where(eq(workingStateItems.id, itemId))
        .returning();
      await this.store.ensure(projectId, userId, tx);
      await this.store.bump(projectId, userId, tx);
      await this.timeline.record(
        {
          projectId,
          taskId: existing.taskId,
          eventType: 'work_item',
          summary: `${labelOfKind(existing.kind)} "${updated!.title}" is now ${nextStatus}`,
          origin: 'manual',
          refType: 'work_item',
          refId: itemId,
          createdBy: userId,
        },
        tx,
      );
      return updated!;
    });
    return toWorkItemDto(row);
  }

  private async recordItem(
    projectId: string,
    userId: string,
    state: WorkingStateRow,
    input: {
      taskId?: string | undefined;
      parentItemId?: string | undefined;
      kind: CreateWorkItemPayload['kind'];
      title: string;
      detail?: string | undefined;
      status: CreateWorkItemPayload['status'];
    },
    baseKey: string | undefined,
    origin: CreateWorkItemPayload['origin'],
    actorInput: CreateWorkItemPayload['actor'],
    occurredAt: string | undefined,
    index: number,
  ): Promise<{ id: string; duplicate: boolean }> {
    const actor = normalizeActor(actorInput);
    const taskId = input.taskId ?? state.activeTaskId ?? null;
    const key = deriveIngestionKey({
      baseKey,
      origin,
      section: 'item',
      index,
      content: { k: input.kind, t: input.title, d: input.detail, s: input.status, task: taskId },
      actor,
      occurredAt,
    });

    return this.drizzleService.db.transaction(async (tx) => {
      if (taskId) await this.assertTaskInProject(projectId, taskId, tx);
      if (input.parentItemId) {
        const [parent] = await tx
          .select({ id: workingStateItems.id })
          .from(workingStateItems)
          .where(and(eq(workingStateItems.id, input.parentItemId), eq(workingStateItems.projectId, projectId)))
          .limit(1);
        if (!parent) {
          throw new NotFoundException({ code: 'WORK_ITEM_NOT_FOUND', message: 'Parent work item not found in this project' });
        }
      }

      const id = randomUUID();
      const event = await this.timeline.record(
        {
          projectId,
          taskId,
          eventType: 'work_item',
          summary: `${labelOfKind(input.kind)} added: ${input.title}`,
          origin,
          actor,
          refType: 'work_item',
          refId: id,
          ingestionKey: key,
          createdBy: userId,
          ...(occurredAt ? { occurredAt: new Date(occurredAt) } : {}),
        },
        tx,
      );
      if (!event.inserted && key) {
        const prior = await this.timeline.findByIngestionKey(projectId, key, tx);
        return { id: prior?.refId ?? id, duplicate: true };
      }

      await tx.insert(workingStateItems).values({
        id,
        projectId,
        taskId,
        parentItemId: input.parentItemId ?? null,
        kind: input.kind,
        title: redact(input.title),
        detail: redactOptional(input.detail),
        status: input.status,
        origin,
        ...actorColumns(actor),
        createdBy: userId,
        completedAt: input.status === 'completed' ? new Date() : null,
      });
      return { id, duplicate: false };
    });
  }

  private async loadItem(id: string): Promise<WorkItemDto> {
    const [row] = await this.drizzleService.db.select().from(workingStateItems).where(eq(workingStateItems.id, id)).limit(1);
    if (!row) throw new NotFoundException({ code: 'WORK_ITEM_NOT_FOUND', message: 'Work item not found' });
    return toWorkItemDto(row);
  }

  // -------------------------------------------------------------------------------------------
  // Tests and file changes
  // -------------------------------------------------------------------------------------------

  async recordTestResult(
    projectId: string,
    userId: string,
    input: RecordTestResultPayload,
  ): Promise<{ result: TestResultDto; duplicate: boolean }> {
    await this.projectAccess.assertAccess(projectId, userId, 'editor');
    const state = await this.store.ensure(projectId, userId);
    const outcome = await this.recordTest(projectId, userId, state, input, input.ingestionKey, input.origin, input.actor, input.occurredAt, 0);
    if (!outcome.duplicate) await this.store.bump(projectId, userId);
    const [row] = await this.drizzleService.db
      .select()
      .from(workingStateTestResults)
      .where(eq(workingStateTestResults.id, outcome.id))
      .limit(1);
    if (!row) throw new NotFoundException({ code: 'TEST_RESULT_NOT_FOUND', message: 'Test result not found' });
    return { result: toTestResultDto(row), duplicate: outcome.duplicate };
  }

  private async recordTest(
    projectId: string,
    userId: string,
    state: WorkingStateRow,
    input: {
      taskId?: string | undefined;
      command: string;
      outcome: RecordTestResultPayload['outcome'];
      total?: number | undefined;
      passed?: number | undefined;
      failed?: number | undefined;
      durationMs?: number | undefined;
      summary?: string | undefined;
      commitSha?: string | undefined;
    },
    baseKey: string | undefined,
    origin: RecordTestResultPayload['origin'],
    actorInput: RecordTestResultPayload['actor'],
    occurredAt: string | undefined,
    index: number,
  ): Promise<{ id: string; duplicate: boolean }> {
    const actor = normalizeActor(actorInput);
    const taskId = input.taskId ?? state.activeTaskId ?? null;
    const key = deriveIngestionKey({
      baseKey,
      origin,
      section: 'test',
      index,
      content: { c: input.command, o: input.outcome, p: input.passed, f: input.failed, t: input.total, task: taskId },
      actor,
      occurredAt,
    });

    return this.drizzleService.db.transaction(async (tx) => {
      if (taskId) await this.assertTaskInProject(projectId, taskId, tx);
      const id = randomUUID();
      const event = await this.timeline.record(
        {
          projectId,
          taskId,
          eventType: 'test_result',
          summary: `Test result (${input.outcome}): ${input.command}`,
          origin,
          actor,
          refType: 'test_result',
          refId: id,
          ingestionKey: key,
          createdBy: userId,
          ...(occurredAt ? { occurredAt: new Date(occurredAt) } : {}),
        },
        tx,
      );
      if (!event.inserted && key) {
        const prior = await this.timeline.findByIngestionKey(projectId, key, tx);
        return { id: prior?.refId ?? id, duplicate: true };
      }
      await tx.insert(workingStateTestResults).values({
        id,
        projectId,
        taskId,
        command: redact(input.command),
        outcome: input.outcome,
        total: input.total ?? null,
        passed: input.passed ?? null,
        failed: input.failed ?? null,
        durationMs: input.durationMs ?? null,
        summary: redactOptional(input.summary),
        commitSha: input.commitSha ?? null,
        origin,
        ...actorColumns(actor),
        recordedBy: userId,
        ...(occurredAt ? { recordedAt: new Date(occurredAt) } : {}),
      });
      return { id, duplicate: false };
    });
  }

  async reportFileChanges(
    projectId: string,
    userId: string,
    input: ReportFileChangesPayload,
  ): Promise<{ recorded: number; duplicate: boolean; conflicts: ConflictDto[] }> {
    await this.projectAccess.assertAccess(projectId, userId, 'editor');
    const state = await this.store.ensure(projectId, userId);
    const outcome = await this.recordFiles(
      projectId,
      userId,
      state,
      { files: input.files, taskId: input.taskId, baseCommit: input.baseCommit },
      input.ingestionKey,
      input.origin,
      input.actor,
      input.occurredAt,
      0,
    );
    if (!outcome.duplicate) await this.store.bump(projectId, userId);
    return { recorded: outcome.recorded, duplicate: outcome.duplicate, conflicts: outcome.conflicts };
  }

  private async recordFiles(
    projectId: string,
    userId: string,
    state: WorkingStateRow,
    input: {
      files: NonNullable<IngestWorkingStatePayload['files']>;
      taskId?: string | undefined;
      baseCommit?: string | undefined;
    },
    baseKey: string | undefined,
    origin: ReportFileChangesPayload['origin'],
    actorInput: ReportFileChangesPayload['actor'],
    occurredAt: string | undefined,
    index: number,
  ): Promise<{ recorded: number; duplicate: boolean; conflicts: ConflictDto[] }> {
    const actor = normalizeActor(actorInput);
    const taskId = input.taskId ?? state.activeTaskId ?? null;
    const key = deriveIngestionKey({
      baseKey,
      origin,
      section: 'files',
      index,
      content: input.files.map((f) => [f.path, f.changeType, f.contentHash, f.baseHash]),
      actor,
      occurredAt,
    });
    const at = occurredAt ? new Date(occurredAt) : new Date();

    const result = await this.drizzleService.db.transaction(async (tx) => {
      if (taskId) await this.assertTaskInProject(projectId, taskId, tx);
      const event = await this.timeline.record(
        {
          projectId,
          taskId,
          eventType: 'file_change',
          summary: `${input.files.length} file(s) changed${actor.provider ? ` by ${actor.provider}` : ''}: ${input.files
            .slice(0, 3)
            .map((f) => f.path)
            .join(', ')}${input.files.length > 3 ? ', …' : ''}`,
          origin,
          actor,
          payload: { count: input.files.length },
          ingestionKey: key,
          occurredAt: at,
          createdBy: userId,
        },
        tx,
      );
      if (!event.inserted && key) return { recorded: 0, duplicate: true };

      await tx.insert(workingStateFileChanges).values(
        input.files.map((file) => ({
          projectId,
          taskId,
          path: file.path.replace(/^\.\//, '').slice(0, 500),
          changeType: file.changeType,
          contentHash: file.contentHash?.toLowerCase() ?? null,
          baseHash: file.baseHash?.toLowerCase() ?? null,
          baseCommit: input.baseCommit ?? null,
          origin,
          actorKey: actorKeyOf(actor),
          ...actorColumns(actor),
          recordedBy: userId,
          occurredAt: at,
        })),
      );
      return { recorded: input.files.length, duplicate: false };
    });

    if (result.duplicate) return { ...result, conflicts: [] };
    const conflicts = await this.conflicts.detectForPaths(
      projectId,
      input.files.map((f) => f.path.replace(/^\.\//, '')),
    );
    return { ...result, conflicts };
  }

  // -------------------------------------------------------------------------------------------
  // Bulk, idempotent ingestion (for tools, scripts and MCP clients)
  // -------------------------------------------------------------------------------------------

  async ingest(
    projectId: string,
    userId: string,
    input: IngestWorkingStatePayload,
    meta: AuthRequestMeta,
  ): Promise<IngestResult> {
    await this.projectAccess.assertAccess(projectId, userId, 'editor');
    const state = await this.store.ensure(projectId, userId);
    const actor = input.actor;
    const origin = input.origin;

    let itemsRecorded = 0;
    let testsRecorded = 0;
    let filesRecorded = 0;
    let noteRecorded = false;
    let conflictsDetected = 0;
    let attempts = 0;

    for (const [index, item] of (input.items ?? []).entries()) {
      attempts += 1;
      const r = await this.recordItem(
        projectId,
        userId,
        state,
        { ...item, taskId: item.taskId ?? input.taskId },
        input.ingestionKey,
        origin,
        actor,
        input.occurredAt,
        index,
      );
      if (!r.duplicate) itemsRecorded += 1;
    }
    for (const [index, test] of (input.tests ?? []).entries()) {
      attempts += 1;
      const r = await this.recordTest(
        projectId,
        userId,
        state,
        { ...test, taskId: test.taskId ?? input.taskId },
        input.ingestionKey,
        origin,
        actor,
        input.occurredAt,
        index,
      );
      if (!r.duplicate) testsRecorded += 1;
    }
    if (input.files && input.files.length > 0) {
      attempts += 1;
      const r = await this.recordFiles(
        projectId,
        userId,
        state,
        { files: input.files, taskId: input.taskId, baseCommit: input.baseCommit },
        input.ingestionKey,
        origin,
        actor,
        input.occurredAt,
        0,
      );
      filesRecorded += r.recorded;
      conflictsDetected += r.conflicts.length;
    }
    if (input.note) {
      attempts += 1;
      const normalized = normalizeActor(actor);
      const key = deriveIngestionKey({
        baseKey: input.ingestionKey,
        origin,
        section: 'note',
        index: 0,
        content: input.note,
        actor: normalized,
        occurredAt: input.occurredAt,
      });
      const event = await this.timeline.record({
        projectId,
        taskId: input.taskId ?? state.activeTaskId,
        eventType: 'state_updated',
        summary: `Progress note${normalized.provider ? ` from ${normalized.provider}` : ''}: ${input.note}`,
        origin,
        actor: normalized,
        ingestionKey: key,
        createdBy: userId,
        ...(input.occurredAt ? { occurredAt: new Date(input.occurredAt) } : {}),
      });
      noteRecorded = event.inserted;
    }

    const anyRecorded = itemsRecorded + testsRecorded + filesRecorded > 0 || noteRecorded;
    const updated = anyRecorded ? await this.store.bump(projectId, userId) : state;

    await this.auditService.record({
      userId,
      projectId,
      action: 'working_state.ingest',
      resourceType: 'project_working_state',
      resourceId: projectId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: { itemsRecorded, testsRecorded, filesRecorded, duplicate: attempts > 0 && !anyRecorded },
    });

    return {
      duplicate: attempts > 0 && !anyRecorded,
      itemsRecorded,
      testsRecorded,
      filesRecorded,
      noteRecorded,
      conflictsDetected,
      stateVersion: updated.version,
    };
  }

  // -------------------------------------------------------------------------------------------
  // Conflicts (a person decides; the engine never resolves)
  // -------------------------------------------------------------------------------------------

  async setConflictStatus(
    projectId: string,
    conflictId: string,
    userId: string,
    input: ResolveConflictPayload,
  ): Promise<ConflictDto> {
    await this.projectAccess.assertAccess(projectId, userId, 'editor');
    const updated = await this.conflicts.setStatus(projectId, conflictId, userId, input);
    await this.store.ensure(projectId, userId);
    await this.store.bump(projectId, userId);
    return updated;
  }

  // -------------------------------------------------------------------------------------------

  private async assertTaskInProject(projectId: string, taskId: string, executor: DbExecutor): Promise<TaskRow> {
    const [row] = await executor
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.projectId, projectId)))
      .limit(1);
    if (!row) throw new NotFoundException({ code: 'TASK_NOT_FOUND', message: 'Task not found in this project' });
    return row;
  }
}

function labelOfKind(kind: string): string {
  switch (kind) {
    case 'subtask':
      return 'Subtask';
    case 'blocker':
      return 'Blocker';
    case 'issue':
      return 'Issue';
    case 'decision':
      return 'Decision';
    default:
      return 'Note';
  }
}

export type { ChangeRow, ItemRow, TestRow, TaskRow };
