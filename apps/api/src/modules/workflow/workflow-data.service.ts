import { basename, dirname } from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { CaptureOrigin, ManualWorkflowStatus, ProjectDnaSnapshotDto } from '@contextbridge/shared-types';
import { DrizzleService } from '../../database/drizzle.service';
import {
  aiSessions,
  aiUsageEvents,
  documents,
  failureRecords,
  handoffPackages,
  taskHandoffs,
  taskOutcomes,
  tasks,
  workflowNodeStates,
  workflowVersions,
} from '../../database/schema';
import { ProjectDnaAnalyzerService } from '../project-dna/project-dna-analyzer.service';
import { ProjectDnaService } from '../project-dna/project-dna.service';
import { WorkingStateService } from '../working-state/working-state.service';
import { WorkingStateStore } from '../working-state/working-state.store';
import type { BundleWorkspacePackage, WorkflowBundle } from './workflow-builder';

const WORKSPACE_CACHE_TTL_MS = 5 * 60_000;

interface WorkspaceCacheEntry {
  cacheKey: string;
  at: number;
  packages: BundleWorkspacePackage[];
}

/** Pure: extracts workspace packages and their internal dependencies from package.json contents. */
export function parseWorkspacePackages(files: Array<{ path: string; content: string }>): BundleWorkspacePackage[] {
  const raw: Array<{ path: string; name: string | null; deps: string[] }> = [];
  for (const file of files) {
    if (basename(file.path) !== 'package.json') continue;
    try {
      const pkg = JSON.parse(file.content) as {
        name?: string;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
        peerDependencies?: Record<string, string>;
        optionalDependencies?: Record<string, string>;
      };
      const dir = dirname(file.path);
      raw.push({
        path: dir === '.' ? '.' : dir,
        name: typeof pkg.name === 'string' ? pkg.name : null,
        deps: [
          ...Object.keys(pkg.dependencies ?? {}),
          ...Object.keys(pkg.devDependencies ?? {}),
          ...Object.keys(pkg.peerDependencies ?? {}),
          ...Object.keys(pkg.optionalDependencies ?? {}),
        ],
      });
    } catch {
      /* malformed manifest: ignore */
    }
  }
  const names = new Set(raw.map((r) => r.name).filter((n): n is string => Boolean(n)));
  return raw.map((r) => ({
    path: r.path,
    name: r.name,
    internalDeps: [...new Set(r.deps.filter((d) => names.has(d) && d !== r.name))].sort(),
  }));
}

@Injectable()
export class WorkflowDataService {
  private readonly workspaceCache = new Map<string, WorkspaceCacheEntry>();

  constructor(
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
    @Inject(ProjectDnaService) private readonly projectDna: ProjectDnaService,
    @Inject(ProjectDnaAnalyzerService) private readonly analyzer: ProjectDnaAnalyzerService,
    @Inject(WorkingStateService) private readonly workingState: WorkingStateService,
    @Inject(WorkingStateStore) private readonly store: WorkingStateStore,
  ) {}

  /**
   * Reads workspace package manifests from the linked repository (read-only, through the existing
   * analyzer, so .gitignore, dependency folders and secrets are already excluded). Cached briefly.
   */
  private async workspacePackages(projectId: string, repositoryPath: string | null, head: string | null, force: boolean): Promise<BundleWorkspacePackage[]> {
    if (!repositoryPath) return [];
    const cacheKey = `${repositoryPath}|${head ?? ''}`;
    const cached = this.workspaceCache.get(projectId);
    if (!force && cached && cached.cacheKey === cacheKey && Date.now() - cached.at < WORKSPACE_CACHE_TTL_MS) {
      return cached.packages;
    }
    try {
      const scan = await this.analyzer.readLocalDirectoryReadOnly(repositoryPath);
      const packages = parseWorkspacePackages(scan.files);
      this.workspaceCache.set(projectId, { cacheKey, at: Date.now(), packages });
      return packages;
    } catch {
      this.workspaceCache.delete(projectId); // no longer authorized or unreadable: derive nothing
      return [];
    }
  }

  async latestVersion(projectId: string) {
    const [row] = await this.drizzleService.db
      .select()
      .from(workflowVersions)
      .where(eq(workflowVersions.projectId, projectId))
      .orderBy(desc(workflowVersions.version))
      .limit(1);
    return row ?? null;
  }

  async getNodeStates(projectId: string) {
    return this.drizzleService.db.select().from(workflowNodeStates).where(eq(workflowNodeStates.projectId, projectId));
  }

  /** Gathers every input of the workflow. Read-only. */
  async gather(
    projectId: string,
    projectName: string,
    userId: string,
    options: { forceWorkspaceScan?: boolean } = {},
  ): Promise<WorkflowBundle> {
    const db = this.drizzleService.db;
    const state = await this.store.find(projectId);
    const gathered = await this.workingState.gather(projectId, null);
    let dna: ProjectDnaSnapshotDto | null = null;
    try {
      dna = await this.projectDna.getSnapshot(projectId, userId);
    } catch {
      dna = null;
    }

    const [taskRows, failureRows, outcomeRows, packageRows, handoffRows, sessionRows, usageRows, documentRows, nodeStates, latest] =
      await Promise.all([
        db.select().from(tasks).where(eq(tasks.projectId, projectId)).orderBy(desc(tasks.createdAt)).limit(150),
        db.select().from(failureRecords).where(eq(failureRecords.projectId, projectId)).orderBy(desc(failureRecords.createdAt)).limit(50),
        db.select().from(taskOutcomes).where(eq(taskOutcomes.projectId, projectId)).orderBy(desc(taskOutcomes.createdAt)).limit(50),
        db.select().from(handoffPackages).where(eq(handoffPackages.projectId, projectId)).orderBy(desc(handoffPackages.version)).limit(30),
        db.select().from(taskHandoffs).where(eq(taskHandoffs.projectId, projectId)).orderBy(desc(taskHandoffs.createdAt)).limit(60),
        db.select().from(aiSessions).where(eq(aiSessions.projectId, projectId)).orderBy(desc(aiSessions.createdAt)).limit(30),
        db.select().from(aiUsageEvents).where(eq(aiUsageEvents.projectId, projectId)).orderBy(desc(aiUsageEvents.createdAt)).limit(500),
        db.select().from(documents).where(and(eq(documents.projectId, projectId), isNull(documents.deletedAt))).limit(50),
        this.getNodeStates(projectId),
        this.latestVersion(projectId),
      ]);

    const repoLinked = Boolean(state?.repositoryPath);
    const head = state?.lastRepoHead ?? null;
    const workspacePackages = await this.workspacePackages(projectId, state?.repositoryPath ?? null, head, options.forceWorkspaceScan ?? false);

    return {
      project: { id: projectId, name: projectName },
      generatedAt: new Date().toISOString(),
      dna,
      workspacePackages,
      state: {
        version: state?.version ?? 0,
        nextAction: state?.nextAction ?? null,
        activeTaskId: state?.activeTaskId ?? null,
        repo: {
          linked: repoLinked,
          status: repoLinked ? (state?.lastRepoRefreshStatus ?? 'never') : 'not_linked',
          head,
          branch: state?.lastRepoBranch ?? null,
          dirty: state?.lastRepoDirty ?? null,
        },
      },
      tasks: taskRows.map((t) => ({ id: t.id, title: t.title, objective: t.objective, status: t.status, createdAt: t.createdAt, updatedAt: t.updatedAt })),
      items: gathered.items.map((i) => ({
        id: i.id, taskId: i.taskId, parentItemId: i.parentItemId, kind: i.kind, title: i.title, detail: i.detail, status: i.status,
        origin: i.origin as CaptureOrigin, actorProvider: i.actorProvider, actorModel: i.actorModel, createdAt: i.createdAt, completedAt: i.completedAt,
      })),
      tests: gathered.tests.map((t) => ({
        id: t.id, taskId: t.taskId, command: t.command, outcome: t.outcome as 'passed', total: t.total, passed: t.passed, failed: t.failed,
        summary: t.summary, origin: t.origin as CaptureOrigin, actorProvider: t.actorProvider, actorModel: t.actorModel, commitSha: t.commitSha, recordedAt: t.recordedAt,
      })),
      changes: gathered.changes.map((c) => ({
        path: c.path, changeType: c.changeType, taskId: c.taskId, origin: c.origin as CaptureOrigin,
        actorProvider: c.actorProvider, actorModel: c.actorModel, occurredAt: c.occurredAt,
      })),
      conflicts: gathered.conflicts.map((c) => ({ id: c.id, filePath: c.filePath, kind: c.kind, severity: c.severity, summary: c.summary, status: c.status })),
      failures: failureRows.map((f) => ({ id: f.id, taskId: f.taskId, failedApproach: f.failedApproach, errorMessage: f.errorMessage, workingSolution: f.workingSolution, solutionStatus: f.solutionStatus })),
      outcomes: outcomeRows.map((o) => ({ id: o.id, taskId: o.taskId, outcome: o.outcome, summary: o.summary, lessonsLearned: o.lessonsLearned, createdAt: o.createdAt })),
      packages: packageRows.map((p) => ({
        id: p.id, version: p.version, destination: p.destination, status: p.status, taskId: p.taskId, taskHandoffId: p.taskHandoffId,
        sourceProvider: p.sourceProvider, sourceModel: p.sourceModel, createdAt: p.createdAt,
      })),
      sessions: sessionRows.map((s) => ({ id: s.id, title: s.title, platformId: s.platformId, providerUsed: s.providerUsed, modelUsed: s.modelUsed, createdAt: s.createdAt })),
      taskHandoffs: handoffRows.map((h) => ({ id: h.id, taskId: h.taskId, provider: h.provider, model: h.model, deliveryStatus: h.deliveryStatus, createdAt: h.createdAt })),
      usage: usageRows.map((u) => ({
        sessionId: u.sessionId, handoffId: u.handoffId, provider: u.provider, model: u.model, measurementSource: u.measurementSource,
        inputTokens: u.inputTokens, outputTokens: u.outputTokens, estimatedCostUsd: u.estimatedCostUsd,
      })),
      documents: documentRows.map((d) => ({ id: d.id, filename: d.filename, docType: d.docType })),
      nodeStates: nodeStates.map((n) => ({
        nodeKey: n.nodeKey, manualStatus: (n.manualStatus as ManualWorkflowStatus | null) ?? null, note: n.note, dependsOn: n.dependsOn, phaseKey: n.phaseKey, taskId: n.taskId,
      })),
      latestSavedVersion: latest?.version ?? null,
    };
  }
}
