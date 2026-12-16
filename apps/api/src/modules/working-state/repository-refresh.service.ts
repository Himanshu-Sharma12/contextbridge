import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, isAbsolute, join, sep } from 'node:path';
import { promisify } from 'node:util';
import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import type {
  FileChangeType,
  RepositoryRefreshResultDto,
  RepositoryRefreshStatus,
  RepositoryStateDto,
} from '@contextbridge/shared-types';
import { AuditService } from '../../common/audit/audit.service';
import { DrizzleService } from '../../database/drizzle.service';
import { projectWorkingStates, workingStateFileChanges } from '../../database/schema';
import type { AuthRequestMeta } from '../auth/auth.service';
import { ProjectDnaAnalyzerService } from '../project-dna/project-dna-analyzer.service';
import { hasSensitiveSegment, isSensitiveFileName } from '../project-dna/sensitive-paths';
import { ProjectAccessService } from '../projects/project-access.service';
import { ConflictsService } from './conflicts.service';
import { TimelineService } from './timeline.service';
import { WORKING_TREE_ACTOR, canonicalJson, sha256 } from './working-state.helpers';
import { type WorkingStateRow, WorkingStateStore } from './working-state.store';

const execFileAsync = promisify(execFile);

const MAX_CHANGED_FILES = 500;
const MAX_HASHED_FILE_BYTES = 2 * 1024 * 1024;
const GIT_TIMEOUT_MS = 8000;

export function repositoryStateOf(row: WorkingStateRow | null): RepositoryStateDto {
  return {
    linked: Boolean(row?.repositoryPath),
    label: row?.repositoryLabel ?? null,
    branch: row?.lastRepoBranch ?? null,
    head: row?.lastRepoHead ?? null,
    dirty: row?.lastRepoDirty ?? null,
    lastRefreshAt: row?.lastRepoRefreshAt ? row.lastRepoRefreshAt.toISOString() : null,
    lastRefreshStatus: (row?.lastRepoRefreshStatus ?? 'never') as RepositoryRefreshStatus,
    note: row?.lastRepoRefreshNote ?? null,
  };
}

interface PorcelainEntry {
  path: string;
  changeType: FileChangeType;
}

/** Parses `git status --porcelain=v1 -z`. Pure, so it can be unit tested without a repository. */
export function parsePorcelainStatus(output: string): PorcelainEntry[] {
  const tokens = output.split('\0');
  const entries: PorcelainEntry[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token || token.length < 4) continue;
    const x = token[0] as string;
    const y = token[1] as string;
    const path = token.slice(3);
    const isRenameOrCopy = x === 'R' || x === 'C' || y === 'R' || y === 'C';
    if (isRenameOrCopy) i += 1; // the next token is the original path
    let changeType: FileChangeType = 'modified';
    if (x === '?' && y === '?') changeType = 'added';
    else if (x === 'D' || y === 'D') changeType = 'deleted';
    else if (x === 'A' || y === 'A') changeType = 'added';
    else if (isRenameOrCopy) changeType = 'renamed';
    entries.push({ path, changeType });
  }
  return entries;
}

@Injectable()
export class RepositoryRefreshService {
  constructor(
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
    @Inject(ProjectAccessService) private readonly projectAccess: ProjectAccessService,
    @Inject(ProjectDnaAnalyzerService) private readonly analyzer: ProjectDnaAnalyzerService,
    @Inject(WorkingStateStore) private readonly store: WorkingStateStore,
    @Inject(ConflictsService) private readonly conflicts: ConflictsService,
    @Inject(TimelineService) private readonly timeline: TimelineService,
    @Inject(AuditService) private readonly auditService: AuditService,
  ) {}

  /** Links a repository folder. It must lie inside the operator-configured PROJECT_SCAN_ROOTS. */
  async link(
    projectId: string,
    userId: string,
    localPath: string,
    meta: AuthRequestMeta,
  ): Promise<RepositoryStateDto> {
    await this.projectAccess.assertAccess(projectId, userId, 'editor');

    let resolved: { canonicalPath: string; label: string };
    try {
      resolved = this.analyzer.resolveAuthorizedDirectory(localPath);
    } catch (err) {
      if (err instanceof ForbiddenException) {
        await this.auditService.record({
          userId,
          projectId,
          action: 'working_state.repository.link',
          resourceType: 'project',
          resourceId: projectId,
          outcome: 'denied',
          requestId: meta.requestId ?? null,
          ipAddress: meta.ipAddress ?? null,
          metadata: { reason: 'local_path_not_authorized' }, // the requested path is never logged
        });
      }
      throw err;
    }

    await this.store.ensure(projectId, userId);
    const row = await this.store.bump(projectId, userId, this.drizzleService.db, {
      repositoryPath: resolved.canonicalPath,
      repositoryLabel: resolved.label.slice(0, 255),
      lastRepoHead: null,
      lastRepoBranch: null,
      lastRepoDirty: null,
      lastRepoRefreshAt: null,
      lastRepoRefreshStatus: 'never',
      lastRepoRefreshNote: existsSync(join(resolved.canonicalPath, '.git'))
        ? null
        : 'This folder has no .git directory: commit and change tracking will be unavailable.',
    });
    await this.timeline.record({
      projectId,
      eventType: 'state_updated',
      summary: `Repository linked: ${resolved.label}`,
      origin: 'manual',
      createdBy: userId,
    });
    return repositoryStateOf(row);
  }

  async unlink(projectId: string, userId: string): Promise<RepositoryStateDto> {
    await this.projectAccess.assertAccess(projectId, userId, 'editor');
    await this.store.ensure(projectId, userId);
    const row = await this.store.bump(projectId, userId, this.drizzleService.db, {
      repositoryPath: null,
      repositoryLabel: null,
      lastRepoHead: null,
      lastRepoBranch: null,
      lastRepoDirty: null,
      lastRepoRefreshAt: null,
      lastRepoRefreshStatus: 'never',
      lastRepoRefreshNote: null,
    });
    await this.timeline.record({
      projectId,
      eventType: 'state_updated',
      summary: 'Repository unlinked',
      origin: 'manual',
      createdBy: userId,
    });
    return repositoryStateOf(row);
  }

  /**
   * Re-reads the linked repository with READ-ONLY git commands (rev-parse, status) and records
   * what changed. It never modifies the repository and never reads secret files.
   */
  async refresh(projectId: string, userId: string): Promise<RepositoryRefreshResultDto> {
    await this.projectAccess.assertAccess(projectId, userId, 'editor');
    const state = await this.store.ensure(projectId, userId);

    const base: RepositoryRefreshResultDto = {
      status: 'skipped',
      reason: null,
      branch: null,
      head: null,
      headChanged: false,
      dirty: null,
      changedFiles: [],
      omittedSensitiveFiles: 0,
      newConflicts: 0,
    };

    if (!state.repositoryPath) {
      return { ...base, reason: 'No repository is linked to this project.' };
    }

    // Authorization is re-checked on every refresh: the operator may have changed PROJECT_SCAN_ROOTS.
    let root: string;
    try {
      root = this.analyzer.resolveAuthorizedDirectory(state.repositoryPath).canonicalPath;
    } catch {
      return this.persistOutcome(state, userId, {
        ...base,
        status: 'failed',
        reason: 'The linked folder is no longer inside an authorized scan root.',
      });
    }

    const git = async (args: string[]): Promise<string | null> => {
      try {
        const { stdout } = await execFileAsync(
          'git',
          [
            '--no-optional-locks',
            '-c',
            'core.fsmonitor=false', // a repository config must never make `git status` run a command
            '-c',
            'core.hooksPath=/dev/null',
            ...args,
          ],
          {
            cwd: root,
            timeout: GIT_TIMEOUT_MS,
            maxBuffer: 8 * 1024 * 1024,
            env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
          },
        );
        return stdout;
      } catch {
        return null;
      }
    };

    if ((await git(['rev-parse', '--is-inside-work-tree']))?.trim() !== 'true') {
      return this.persistOutcome(state, userId, {
        ...base,
        status: 'skipped',
        reason: 'The linked folder is not a git repository (or git is not available).',
      });
    }

    const [headOut, branchOut, statusOut] = await Promise.all([
      git(['rev-parse', 'HEAD']),
      git(['rev-parse', '--abbrev-ref', 'HEAD']),
      git(['status', '--porcelain=v1', '-z', '--untracked-files=all']),
    ]);
    if (statusOut === null) {
      return this.persistOutcome(state, userId, {
        ...base,
        status: 'failed',
        reason: 'git status failed or timed out.',
      });
    }

    const head = headOut?.trim() || null; // null on a repository without commits
    const branch = branchOut?.trim() || null;

    let omittedSensitiveFiles = 0;
    const changed: Array<{ path: string; changeType: FileChangeType; contentHash: string | null }> = [];
    for (const entry of parsePorcelainStatus(statusOut).slice(0, MAX_CHANGED_FILES)) {
      const relative = entry.path;
      const unsafe = isAbsolute(relative) || relative.split('/').includes('..');
      if (unsafe) continue;
      if (isSensitiveFileName(basename(relative)) || hasSensitiveSegment(relative)) {
        omittedSensitiveFiles += 1; // not even recorded: secret files stay out of ContextBridge
        continue;
      }
      changed.push({
        path: relative,
        changeType: entry.changeType,
        contentHash: await this.hashIfSafe(root, relative, entry.changeType),
      });
    }

    const dirty = changed.length > 0 || omittedSensitiveFiles > 0;
    const headChanged = Boolean(state.lastRepoHead && head && state.lastRepoHead !== head);

    // Record only what is new: a path whose latest known state already matches is skipped.
    const recorded: string[] = [];
    for (const file of changed) {
      const [latest] = await this.drizzleService.db
        .select()
        .from(workingStateFileChanges)
        .where(and(eq(workingStateFileChanges.projectId, projectId), eq(workingStateFileChanges.path, file.path)))
        .orderBy(desc(workingStateFileChanges.occurredAt), desc(workingStateFileChanges.createdAt))
        .limit(1);
      if (
        latest &&
        latest.actorKey === WORKING_TREE_ACTOR &&
        latest.contentHash === file.contentHash &&
        latest.changeType === file.changeType
      ) {
        continue;
      }
      await this.drizzleService.db.insert(workingStateFileChanges).values({
        projectId,
        taskId: state.activeTaskId,
        path: file.path,
        changeType: file.changeType,
        contentHash: file.contentHash,
        baseCommit: head,
        origin: 'automatic',
        actorKey: WORKING_TREE_ACTOR,
        actorProvider: WORKING_TREE_ACTOR,
        recordedBy: userId,
      });
      recorded.push(file.path);
    }

    const newConflicts = recorded.length > 0 ? await this.conflicts.detectForPaths(projectId, recorded) : [];

    const result: RepositoryRefreshResultDto = {
      status: 'refreshed',
      reason: null,
      branch,
      head,
      headChanged,
      dirty,
      changedFiles: changed.map((f) => ({ path: f.path, changeType: f.changeType, hashed: f.contentHash !== null })),
      omittedSensitiveFiles,
      newConflicts: newConflicts.length,
    };

    const material =
      headChanged ||
      state.lastRepoBranch !== branch ||
      state.lastRepoDirty !== dirty ||
      state.lastRepoHead !== head ||
      recorded.length > 0;
    await this.persistOutcome(state, userId, result, material);

    const fingerprint = sha256(
      canonicalJson({ head, branch, files: changed.map((f) => [f.path, f.contentHash]) }),
    ).slice(0, 40);
    await this.timeline.record({
      projectId,
      taskId: state.activeTaskId,
      eventType: 'repo_refresh',
      summary: `Repository read: ${branch ?? 'detached'} @ ${head ? head.slice(0, 8) : 'no commits'}, ${changed.length} changed file(s)`,
      origin: 'automatic',
      payload: { head, branch, changedFiles: changed.length, omittedSensitiveFiles },
      ingestionKey: `refresh:${fingerprint}`,
      createdBy: userId,
    });
    if (headChanged) {
      await this.timeline.record({
        projectId,
        taskId: state.activeTaskId,
        eventType: 'repo_head_changed',
        summary: `Repository commit changed: ${state.lastRepoHead?.slice(0, 8)} → ${head?.slice(0, 8)}`,
        origin: 'automatic',
        ingestionKey: `head:${state.lastRepoHead}->${head}`,
        createdBy: userId,
      });
    }
    return result;
  }

  private async persistOutcome(
    state: WorkingStateRow,
    userId: string,
    result: RepositoryRefreshResultDto,
    material = false,
  ): Promise<RepositoryRefreshResultDto> {
    const set: Partial<typeof projectWorkingStates.$inferInsert> = {
      lastRepoRefreshAt: new Date(),
      lastRepoRefreshStatus: result.status,
      lastRepoRefreshNote: result.reason ? result.reason.slice(0, 500) : null,
      ...(result.status === 'refreshed'
        ? { lastRepoHead: result.head, lastRepoBranch: result.branch, lastRepoDirty: result.dirty }
        : {}),
    };
    if (material) {
      await this.store.bump(state.projectId, userId, this.drizzleService.db, set);
    } else {
      // A refresh that found nothing new must not make existing handoffs look stale.
      await this.drizzleService.db
        .update(projectWorkingStates)
        .set(set)
        .where(eq(projectWorkingStates.projectId, state.projectId));
    }
    return result;
  }

  /** SHA-256 of a changed file's content (never stored). Skips deletions, links and big files. */
  private async hashIfSafe(root: string, relative: string, changeType: FileChangeType): Promise<string | null> {
    if (changeType === 'deleted') return null;
    const absolute = join(root, relative);
    if (!absolute.startsWith(root + sep)) return null;
    try {
      const info = lstatSync(absolute);
      if (!info.isFile() || info.size > MAX_HASHED_FILE_BYTES) return null; // symlinks are never followed
      return createHash('sha256').update(await readFile(absolute)).digest('hex');
    } catch {
      return null;
    }
  }
}
