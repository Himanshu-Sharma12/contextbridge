import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import type {
  AddNodeBlockerPayload,
  CreateWorkflowTaskPayload,
  ManualWorkflowStatus,
  PreviewWorkflowPayload,
  RepositoryRefreshResultDto,
  SaveWorkflowVersionPayload,
  SetNodeDependenciesPayload,
  UpdateWorkflowNodePayload,
  WorkflowDiffDto,
  WorkflowGraphDto,
  WorkflowNodeDetailDto,
  WorkflowNodeDto,
  WorkflowPreviewDto,
  WorkflowVersionDto,
  WorkflowVersionSummaryDto,
} from '@contextbridge/shared-types';
import { AuditService } from '../../common/audit/audit.service';
import { DrizzleService } from '../../database/drizzle.service';
import { workflowNodeStates, workflowVersions, workingStateEvents, workingStateFileChanges } from '../../database/schema';
import type { AuthRequestMeta } from '../auth/auth.service';
import { PersonalIntelligenceService } from '../personal-intelligence/personal-intelligence.service';
import { ProjectDnaService } from '../project-dna/project-dna.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { RepositoryRefreshService } from '../working-state/repository-refresh.service';
import { TimelineService } from '../working-state/timeline.service';
import { toTimelineEventDto } from '../working-state/working-state.helpers';
import { WorkingStateService } from '../working-state/working-state.service';
import { WorkingStateStore } from '../working-state/working-state.store';
import { buildWorkflowGraph, findDependencyCycle } from './workflow-builder';
import { WorkflowDataService } from './workflow-data.service';
import { diffWorkflowGraphs } from './workflow-diff';

type VersionRow = typeof workflowVersions.$inferSelect;

const TASK_STATUS_FOR: Record<ManualWorkflowStatus, 'completed' | 'in_progress' | 'open' | 'blocked'> = {
  completed: 'completed',
  in_progress: 'in_progress',
  pending: 'open',
  blocked: 'blocked',
};

export function toVersionSummary(row: VersionRow): WorkflowVersionSummaryDto {
  return {
    id: row.id,
    version: row.version,
    summary: row.summary,
    nodeCount: row.nodeCount,
    edgeCount: row.edgeCount,
    contentHash: row.contentHash,
    repositoryHead: row.repositoryHead,
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdBy,
  };
}

@Injectable()
export class WorkflowService {
  constructor(
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
    @Inject(ProjectAccessService) private readonly projectAccess: ProjectAccessService,
    @Inject(WorkflowDataService) private readonly data: WorkflowDataService,
    @Inject(WorkingStateService) private readonly workingState: WorkingStateService,
    @Inject(WorkingStateStore) private readonly store: WorkingStateStore,
    @Inject(RepositoryRefreshService) private readonly repository: RepositoryRefreshService,
    @Inject(ProjectDnaService) private readonly projectDna: ProjectDnaService,
    @Inject(PersonalIntelligenceService) private readonly personal: PersonalIntelligenceService,
    @Inject(TimelineService) private readonly timeline: TimelineService,
    @Inject(AuditService) private readonly auditService: AuditService,
  ) {}

  // -------------------------------------------------------------------------------------------
  // Live graph
  // -------------------------------------------------------------------------------------------

  async buildLive(projectId: string, userId: string, role: 'viewer' | 'editor', force = false): Promise<WorkflowGraphDto> {
    const { project } = await this.projectAccess.assertAccess(projectId, userId, role);
    const bundle = await this.data.gather(projectId, project.name, userId, { forceWorkspaceScan: force });
    return buildWorkflowGraph(bundle);
  }

  /** The live workflow: recomputed from current evidence on every call. Never writes. */
  getLive(projectId: string, userId: string): Promise<WorkflowGraphDto> {
    return this.buildLive(projectId, userId, 'viewer');
  }

  // -------------------------------------------------------------------------------------------
  // Regeneration: refresh -> preview diff -> confirm -> new immutable version
  // -------------------------------------------------------------------------------------------

  async preview(projectId: string, userId: string, input: PreviewWorkflowPayload, meta: AuthRequestMeta): Promise<WorkflowPreviewDto> {
    await this.projectAccess.assertAccess(projectId, userId, 'editor');
    const state = await this.store.find(projectId);

    // 1. Refresh the actual repository state (read-only).
    let repository: RepositoryRefreshResultDto | null = null;
    if (input.refreshRepository && state?.repositoryPath) {
      repository = await this.repository.refresh(projectId, userId);
    }
    let analysis = { performed: false, note: 'Repository analysis was not refreshed.' };
    if (input.refreshAnalysis && state?.repositoryPath) {
      try {
        await this.projectDna.analyzeProject(projectId, userId, { mode: 'local_readonly', localPath: state.repositoryPath }, meta);
        analysis = { performed: true, note: 'The read-only repository analysis was re-run on the linked folder.' };
      } catch (err) {
        analysis = {
          performed: false,
          note: `Repository analysis could not be refreshed: ${err instanceof Error ? err.message : 'unknown error'}. The previous analysis is used.`,
        };
      }
    } else if (!state?.repositoryPath) {
      analysis = { performed: false, note: 'No repository is linked, so the analysis could not be refreshed.' };
    }

    // 2. Build the candidate from the freshest evidence and compare with the latest saved version.
    const candidate = await this.buildLive(projectId, userId, 'editor', true);
    const latest = await this.data.latestVersion(projectId);
    const diff = diffWorkflowGraphs(latest?.graph ?? null, candidate, {
      from: latest ? { label: `Saved version ${latest.version}`, version: latest.version } : { label: 'No saved version', version: null },
      to: { label: 'Candidate (not saved)', version: null },
    });

    let saveBlockedReason: string | null = null;
    if (candidate.nodes.length === 0) saveBlockedReason = 'There is no evidence to build a workflow from yet.';
    else if (latest && latest.contentHash === candidate.contentHash) saveBlockedReason = `No changes since version ${latest.version}.`;

    return { candidate, diff, refresh: { repository, analysis }, expectedHash: candidate.contentHash, canSave: saveBlockedReason === null, saveBlockedReason };
  }

  async saveVersion(projectId: string, userId: string, input: SaveWorkflowVersionPayload, meta: AuthRequestMeta): Promise<WorkflowVersionDto> {
    await this.projectAccess.assertAccess(projectId, userId, 'editor');
    const candidate = await this.buildLive(projectId, userId, 'editor');

    // The user confirmed a specific preview. If the data moved on, they must review again.
    if (candidate.contentHash !== input.expectedHash) {
      throw new ConflictException({
        code: 'WORKFLOW_PREVIEW_STALE',
        message: 'The workflow changed after you previewed it. Preview it again to review the new differences before saving.',
      });
    }
    if (candidate.nodes.length === 0) {
      throw new BadRequestException({ code: 'WORKFLOW_EMPTY', message: 'There is no evidence to build a workflow from yet.' });
    }

    const row = await this.drizzleService.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`workflow_version:${projectId}`}))`);
      const [latest] = await tx.select().from(workflowVersions).where(eq(workflowVersions.projectId, projectId)).orderBy(desc(workflowVersions.version)).limit(1);
      if (latest && latest.contentHash === candidate.contentHash) {
        throw new ConflictException({ code: 'WORKFLOW_UNCHANGED', message: `The workflow has not changed since version ${latest.version}.` });
      }
      const version = (latest?.version ?? 0) + 1;
      const graph: WorkflowGraphDto = { ...candidate, basis: { ...candidate.basis, latestSavedVersion: version } };
      const diff = diffWorkflowGraphs(latest?.graph ?? null, graph, {
        from: latest ? { label: `Version ${latest.version}`, version: latest.version } : { label: 'No saved version', version: null },
        to: { label: `Version ${version}`, version },
      });
      const [inserted] = await tx
        .insert(workflowVersions)
        .values({
          projectId,
          version,
          summary: (input.summary?.trim() || diff.summary).slice(0, 500),
          graph,
          diffFromPrevious: diff,
          contentHash: candidate.contentHash,
          nodeCount: graph.nodes.length,
          edgeCount: graph.edges.length,
          repositoryHead: graph.basis.repositoryHead,
          createdBy: userId,
        })
        .returning();
      return inserted!;
    });

    await this.timeline.record({
      projectId,
      eventType: 'workflow_saved',
      summary: `Workflow version ${row.version} saved (${row.nodeCount} nodes): ${row.summary}`,
      origin: 'manual',
      refType: 'workflow_version',
      refId: row.id,
      ingestionKey: `workflow:${row.id}`,
      createdBy: userId,
    });
    await this.auditService.record({
      userId,
      projectId,
      action: 'workflow.version.save',
      resourceType: 'workflow_version',
      resourceId: row.id,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: { version: row.version, nodes: row.nodeCount },
    });
    return { ...toVersionSummary(row), graph: row.graph, diffFromPrevious: row.diffFromPrevious ?? null };
  }

  async listVersions(projectId: string, userId: string): Promise<WorkflowVersionSummaryDto[]> {
    await this.projectAccess.assertAccess(projectId, userId, 'viewer');
    const rows = await this.drizzleService.db.select().from(workflowVersions).where(eq(workflowVersions.projectId, projectId)).orderBy(desc(workflowVersions.version)).limit(50);
    return rows.map(toVersionSummary);
  }

  private async loadVersion(projectId: string, version: number): Promise<VersionRow> {
    const [row] = await this.drizzleService.db.select().from(workflowVersions).where(and(eq(workflowVersions.projectId, projectId), eq(workflowVersions.version, version))).limit(1);
    if (!row) throw new NotFoundException({ code: 'WORKFLOW_VERSION_NOT_FOUND', message: `Workflow version ${version} was not found` });
    return row;
  }

  async getVersion(projectId: string, userId: string, version: number): Promise<WorkflowVersionDto> {
    await this.projectAccess.assertAccess(projectId, userId, 'viewer');
    const row = await this.loadVersion(projectId, version);
    return { ...toVersionSummary(row), graph: row.graph, diffFromPrevious: row.diffFromPrevious ?? null };
  }

  /** Compares a saved version with another saved version, or with the live workflow. */
  async diff(projectId: string, userId: string, from: number, to?: number): Promise<WorkflowDiffDto> {
    await this.projectAccess.assertAccess(projectId, userId, 'viewer');
    const a = await this.loadVersion(projectId, from);
    if (to !== undefined) {
      const b = await this.loadVersion(projectId, to);
      return diffWorkflowGraphs(a.graph, b.graph, { from: { label: `Version ${a.version}`, version: a.version }, to: { label: `Version ${b.version}`, version: b.version } });
    }
    const live = await this.buildLive(projectId, userId, 'viewer');
    return diffWorkflowGraphs(a.graph, live, { from: { label: `Version ${a.version}`, version: a.version }, to: { label: 'Live workflow', version: null } });
  }

  // -------------------------------------------------------------------------------------------
  // Node details and updates
  // -------------------------------------------------------------------------------------------

  private findNode(graph: WorkflowGraphDto, key: string): WorkflowNodeDto {
    const node = graph.nodes.find((n) => n.key === key);
    if (!node) throw new NotFoundException({ code: 'WORKFLOW_NODE_NOT_FOUND', message: 'Workflow node not found' });
    return node;
  }

  async getNodeDetail(projectId: string, userId: string, key: string): Promise<WorkflowNodeDetailDto> {
    const graph = await this.buildLive(projectId, userId, 'viewer');
    const node = this.findNode(graph, key);
    const lite = (k: string) => {
      const n = graph.nodes.find((x) => x.key === k);
      return n ? { key: n.key, title: n.title, status: n.status } : null;
    };
    const dependsOnNodes = node.dependsOn.map(lite).filter((x): x is NonNullable<ReturnType<typeof lite>> => x !== null);
    const dependentNodes = graph.nodes
      .filter((n) => n.dependsOn.includes(key))
      .map((n) => ({ key: n.key, title: n.title, status: n.status }));

    const db = this.drizzleService.db;
    const events = node.taskId
      ? await db.select().from(workingStateEvents).where(and(eq(workingStateEvents.projectId, projectId), eq(workingStateEvents.taskId, node.taskId))).orderBy(desc(workingStateEvents.occurredAt)).limit(15)
      : node.itemId
        ? await db.select().from(workingStateEvents).where(and(eq(workingStateEvents.projectId, projectId), eq(workingStateEvents.refId, node.itemId))).orderBy(desc(workingStateEvents.occurredAt)).limit(15)
        : [];
    const changes = node.taskId
      ? await db.select().from(workingStateFileChanges).where(and(eq(workingStateFileChanges.projectId, projectId), eq(workingStateFileChanges.taskId, node.taskId))).orderBy(desc(workingStateFileChanges.occurredAt)).limit(20)
      : [];

    const gathered = node.taskId ? await this.data.gather(projectId, graph.projectName, userId) : null;
    const dna = gathered?.dna ?? (await this.projectDna.getSnapshot(projectId, userId).catch(() => null));
    const personal = await this.personal.getSnapshot(userId).catch(() => null);

    const suggestions: WorkflowNodeDetailDto['suggestedActions'] = [];
    if (node.nextAction) suggestions.push(node.nextAction);
    if (node.waitingOn.length > 0) {
      suggestions.push({ text: `Complete the dependencies first: ${node.waitingOn.map((k) => lite(k)?.title ?? k).join(', ')}.`, origin: 'inferred', reason: 'This node depends on work that is not completed.' });
    }
    if (node.status === 'needs_verification') {
      suggestions.push({ text: 'Run the relevant checks, record the results in the working state, and then mark this complete.', origin: 'inferred', reason: node.statusBasis });
    }
    if (node.status === 'blocked') {
      suggestions.push({ text: 'Resolve what is blocking this node, or record the blocker so the next person knows.', origin: 'inferred', reason: node.statusBasis });
    }

    return {
      node,
      dependsOnNodes,
      dependentNodes,
      conventions: (dna?.architecture?.conventions ?? []).slice(0, 15),
      instructions: (personal?.identity.confirmedInstructions ?? []).slice(0, 10),
      timeline: events.map(toTimelineEventDto),
      previousImplementation: changes.map((c) => ({
        path: c.path,
        changeType: c.changeType,
        actor: [c.actorProvider, c.actorModel].filter(Boolean).join(' / ') || null,
        occurredAt: c.occurredAt.toISOString(),
        origin: c.origin as 'manual',
      })),
      outcomes: gathered && node.taskId ? gathered.outcomes.filter((o) => o.taskId === node.taskId).map((o) => ({ outcome: o.outcome, summary: o.summary, lessonsLearned: o.lessonsLearned, createdAt: o.createdAt.toISOString() })) : [],
      failures: gathered && node.taskId ? gathered.failures.filter((f) => f.taskId === node.taskId).map((f) => ({ failedApproach: f.failedApproach, errorMessage: f.errorMessage, workingSolution: f.workingSolution, solutionStatus: f.solutionStatus })) : [],
      suggestedActions: suggestions,
    };
  }

  private async upsertNodeState(
    projectId: string,
    userId: string,
    key: string,
    patch: { manualStatus?: ManualWorkflowStatus | null; note?: string | null; dependsOn?: string[]; phaseKey?: string | null; taskId?: string | null },
  ): Promise<void> {
    const set = {
      ...(patch.manualStatus !== undefined ? { manualStatus: patch.manualStatus } : {}),
      ...(patch.note !== undefined ? { note: patch.note } : {}),
      ...(patch.dependsOn !== undefined ? { dependsOn: patch.dependsOn } : {}),
      ...(patch.phaseKey !== undefined ? { phaseKey: patch.phaseKey } : {}),
      ...(patch.taskId !== undefined ? { taskId: patch.taskId } : {}),
      updatedBy: userId,
      updatedAt: new Date(),
    };
    await this.drizzleService.db
      .insert(workflowNodeStates)
      .values({ projectId, nodeKey: key, ...set })
      .onConflictDoUpdate({ target: [workflowNodeStates.projectId, workflowNodeStates.nodeKey], set });
  }

  private async recordNodeEvent(projectId: string, userId: string, node: WorkflowNodeDto, text: string, meta: AuthRequestMeta): Promise<void> {
    await this.timeline.recordSafe({
      projectId,
      taskId: node.taskId,
      eventType: 'workflow_node_updated',
      summary: `Workflow node "${node.title}": ${text}`,
      origin: 'manual',
      refType: 'workflow_node',
      createdBy: userId,
    });
    await this.auditService.record({
      userId,
      projectId,
      action: 'workflow.node.update',
      resourceType: 'workflow_node',
      resourceId: node.key.slice(0, 120),
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });
  }

  async updateNode(projectId: string, userId: string, key: string, input: UpdateWorkflowNodePayload, meta: AuthRequestMeta): Promise<WorkflowNodeDto> {
    const before = this.findNode(await this.buildLive(projectId, userId, 'editor'), key);
    const notEditable = (what: string) =>
      new BadRequestException({ code: 'NODE_NOT_EDITABLE', message: `This node's ${what} cannot be changed here. Only tasks, subtasks, blockers and detected modules/components can be edited.` });

    if (key.startsWith('task:') && before.taskId) {
      if (input.status === null) throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'A task status cannot be cleared; choose a status.' });
      if (input.status) await this.workingState.updateTaskStatus(projectId, before.taskId, userId, { status: TASK_STATUS_FOR[input.status] });
      if (input.title !== undefined || input.objective !== undefined) {
        await this.workingState.updateTaskDetails(projectId, before.taskId, userId, { title: input.title, objective: input.objective });
      }
      if (input.note !== undefined) await this.upsertNodeState(projectId, userId, key, { note: input.note, taskId: before.taskId });
    } else if (key.startsWith('item:') && before.itemId) {
      if (input.title !== undefined || input.objective !== undefined) throw notEditable('title');
      if (input.status === null) throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'An item status cannot be cleared; choose a status.' });
      await this.workingState.updateItem(projectId, before.itemId, userId, {
        ...(input.status ? { status: input.status } : {}),
        ...(input.note !== undefined ? { detail: input.note } : {}),
      });
    } else if (before.editable.status) {
      if (input.title !== undefined || input.objective !== undefined) throw notEditable('title');
      await this.upsertNodeState(projectId, userId, key, {
        ...(input.status !== undefined ? { manualStatus: input.status } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
      });
    } else {
      throw notEditable('status');
    }

    const after = this.findNode(await this.buildLive(projectId, userId, 'editor'), key);
    await this.recordNodeEvent(projectId, userId, after, `${before.status} → ${after.status}`, meta);
    return after;
  }

  async setDependencies(projectId: string, userId: string, key: string, input: SetNodeDependenciesPayload, meta: AuthRequestMeta): Promise<WorkflowNodeDto> {
    const graph = await this.buildLive(projectId, userId, 'editor');
    const node = this.findNode(graph, key);
    if (!node.editable.dependencies) {
      throw new BadRequestException({ code: 'NODE_NOT_EDITABLE', message: 'Dependencies cannot be set on this node.' });
    }
    const requested = [...new Set(input.dependsOn)];
    for (const dep of requested) {
      const target = graph.nodes.find((n) => n.key === dep);
      if (!target) throw new NotFoundException({ code: 'WORKFLOW_NODE_NOT_FOUND', message: `Dependency ${dep} was not found in the workflow` });
      if (dep === key) throw new BadRequestException({ code: 'WORKFLOW_DEPENDENCY_INVALID', message: 'A node cannot depend on itself.' });
      if (target.kind === 'phase') throw new BadRequestException({ code: 'WORKFLOW_DEPENDENCY_INVALID', message: 'Depend on a specific item, not on a whole phase.' });
    }

    // Reject cycles instead of silently ignoring the edge.
    const states = await this.data.getNodeStates(projectId);
    const currentUser = states.find((s) => s.nodeKey === key)?.dependsOn ?? [];
    const derivedPart = node.dependsOn.filter((d) => !currentUser.includes(d));
    const declared: Record<string, string[]> = {};
    for (const n of graph.nodes) if (n.dependsOn.length > 0) declared[n.key] = [...n.dependsOn];
    declared[key] = [...new Set([...derivedPart, ...requested])];
    const cycle = findDependencyCycle(declared);
    if (cycle) {
      throw new BadRequestException({ code: 'WORKFLOW_DEPENDENCY_CYCLE', message: `That would create a dependency cycle involving ${graph.nodes.find((n) => n.key === cycle)?.title ?? cycle}.` });
    }

    await this.upsertNodeState(projectId, userId, key, { dependsOn: requested });
    const after = this.findNode(await this.buildLive(projectId, userId, 'editor'), key);
    await this.recordNodeEvent(projectId, userId, after, `dependencies set (${requested.length})`, meta);
    return after;
  }

  async createTask(projectId: string, userId: string, input: CreateWorkflowTaskPayload, meta: AuthRequestMeta): Promise<WorkflowNodeDto> {
    const graph = await this.buildLive(projectId, userId, 'editor');
    for (const dep of input.dependsOn ?? []) {
      const target = graph.nodes.find((n) => n.key === dep);
      if (!target || target.kind === 'phase') {
        throw new NotFoundException({ code: 'WORKFLOW_NODE_NOT_FOUND', message: `Dependency ${dep} was not found in the workflow` });
      }
    }
    // Tasks live in the Step 4 working state: no second task tracker.
    const task = await this.workingState.createTask(projectId, userId, { title: input.title, objective: input.objective, setActive: false });
    const key = `task:${task.id}`;
    await this.upsertNodeState(projectId, userId, key, {
      taskId: task.id,
      ...(input.phaseKey ? { phaseKey: input.phaseKey } : {}),
      ...(input.dependsOn ? { dependsOn: [...new Set(input.dependsOn)] } : {}),
    });
    const node = this.findNode(await this.buildLive(projectId, userId, 'editor'), key);
    await this.recordNodeEvent(projectId, userId, node, 'task added from the workflow', meta);
    return node;
  }

  async addBlocker(projectId: string, userId: string, key: string, input: AddNodeBlockerPayload, meta: AuthRequestMeta): Promise<WorkflowNodeDto> {
    const node = this.findNode(await this.buildLive(projectId, userId, 'editor'), key);
    if (!key.startsWith('task:') || !node.taskId) {
      throw new BadRequestException({
        code: 'NODE_NOT_EDITABLE',
        message: 'Blockers can be added to tasks. For other nodes, set the status to blocked and add a note.',
      });
    }
    await this.workingState.createItem(projectId, userId, {
      kind: 'blocker',
      title: input.title,
      ...(input.detail ? { detail: input.detail } : {}),
      status: 'blocked',
      taskId: node.taskId,
      origin: 'manual',
    });
    const after = this.findNode(await this.buildLive(projectId, userId, 'editor'), key);
    await this.recordNodeEvent(projectId, userId, after, `blocker added: ${input.title}`, meta);
    return after;
  }
}
