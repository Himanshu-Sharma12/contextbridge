import type {
  CaptureOrigin,
  HandoffStalenessDto,
  ProvenanceCountsDto,
  RepositoryRefreshStatus,
  TestOutcome,
  WorkingStateWarningDto,
} from '@contextbridge/shared-types';

/**
 * Pure analysis of working-state data: warnings, provenance counts, stale-test detection and the
 * next-action inference. No database access, so every rule is directly unit-testable.
 */

export interface AnalysisItem {
  kind: string;
  title: string;
  status: string;
  origin: CaptureOrigin;
}

export interface AnalysisTest {
  command: string;
  outcome: TestOutcome;
  recordedAt: Date;
  commitSha: string | null;
}

export interface AnalysisFileChange {
  path: string;
  occurredAt: Date;
  origin: CaptureOrigin;
}

export interface AnalysisInput {
  task: { id: string; title: string; status: string } | null;
  items: AnalysisItem[];
  /** All recorded tests for the task/project, newest first. */
  tests: AnalysisTest[];
  fileChanges: AnalysisFileChange[];
  openConflicts: number;
  repo: {
    linked: boolean;
    status: RepositoryRefreshStatus | 'not_linked';
    head: string | null;
    dirty: boolean | null;
  };
  hasAnyActivity: boolean;
  sourceKnown: boolean;
  manualNextAction: string | null;
  projectDnaStale: boolean | null;
}

const OPEN_ITEM_STATUSES = new Set(['pending', 'in_progress', 'blocked']);

/** Latest recorded result per command (input is newest first). */
export function latestTestPerCommand(tests: AnalysisTest[]): AnalysisTest[] {
  const seen = new Set<string>();
  const latest: AnalysisTest[] = [];
  for (const test of tests) {
    if (seen.has(test.command)) continue;
    seen.add(test.command);
    latest.push(test);
  }
  return latest;
}

function shaMatches(a: string | null, b: string | null): boolean {
  if (!a || !b) return true; // unknown: do not claim a mismatch
  return a.startsWith(b) || b.startsWith(a);
}

/** A test result is possibly stale if files changed after it, or HEAD moved since it ran. */
export function isTestPossiblyStale(
  test: AnalysisTest,
  fileChanges: AnalysisFileChange[],
  currentHead: string | null,
): boolean {
  if (fileChanges.some((change) => change.occurredAt.getTime() > test.recordedAt.getTime())) {
    return true;
  }
  return !shaMatches(test.commitSha, currentHead);
}

export function countProvenance(origins: CaptureOrigin[]): ProvenanceCountsDto {
  const counts: ProvenanceCountsDto = { automatic: 0, manual: 0, inferred: 0 };
  for (const origin of origins) counts[origin] += 1;
  return counts;
}

export function computeWarnings(input: AnalysisInput): WorkingStateWarningDto[] {
  const warnings: WorkingStateWarningDto[] = [];
  const add = (code: string, severity: WorkingStateWarningDto['severity'], message: string) =>
    warnings.push({ code, severity, message });

  if (input.openConflicts > 0) {
    add(
      'open_conflicts',
      'critical',
      `${input.openConflicts} file conflict(s) between AI tools are unresolved. Review them before continuing; nothing was merged or overwritten automatically.`,
    );
  }

  if (!input.task) {
    add('no_active_task', 'warning', 'No active task is set, so the handoff has no task objective.');
  } else if (input.task.status === 'completed') {
    add('task_already_completed', 'warning', `Task "${input.task.title}" is already marked completed.`);
  }

  if (input.repo.status === 'not_linked') {
    add(
      'repo_not_linked',
      'info',
      'No repository is linked, so changed files and the current commit were not read automatically.',
    );
  } else if (input.repo.status === 'failed' || input.repo.status === 'skipped') {
    add(
      'repo_not_refreshed',
      'warning',
      'The repository could not be refreshed, so file state may be out of date.',
    );
  } else if (input.repo.status === 'never') {
    add('repo_never_refreshed', 'warning', 'The repository has never been refreshed.');
  }
  if (input.repo.dirty) {
    add('uncommitted_changes', 'info', 'The working tree has uncommitted changes.');
  }

  const latestTests = latestTestPerCommand(input.tests);
  if (latestTests.length === 0) {
    add(
      'no_tests_recorded',
      'warning',
      'No test or verification results are recorded. ContextBridge cannot tell whether the work was verified.',
    );
  } else {
    const failing = latestTests.filter((t) => t.outcome === 'failed' || t.outcome === 'error');
    if (failing.length > 0) {
      add(
        'tests_failing',
        'critical',
        `Latest result is failing for: ${failing.map((t) => t.command).join(', ')}.`,
      );
    }
    const stale = latestTests.filter((t) => isTestPossiblyStale(t, input.fileChanges, input.repo.head));
    if (stale.length > 0) {
      add(
        'tests_possibly_stale',
        'warning',
        'Files changed (or the commit moved) after the last recorded test run, so those results may no longer apply.',
      );
    }
  }

  if (!input.hasAnyActivity) {
    add(
      'little_recorded',
      'warning',
      'Very little progress is recorded for this task. The next AI will have limited information; add notes or report progress.',
    );
  }
  if (!input.sourceKnown) {
    add('previous_ai_unknown', 'info', 'The AI tool that did the previous work is not identified.');
  }
  if (input.projectDnaStale) {
    add(
      'project_dna_stale',
      'warning',
      'Project DNA was generated for an older commit. Re-run the repository analysis to refresh it.',
    );
  }
  return warnings;
}

export function inferNextAction(input: AnalysisInput): {
  text: string;
  origin: CaptureOrigin;
  reason: string;
} {
  if (input.manualNextAction) {
    return { text: input.manualNextAction, origin: 'manual', reason: 'Set by a person.' };
  }
  const inferred = (text: string, reason: string) => ({ text, origin: 'inferred' as const, reason });

  if (input.openConflicts > 0) {
    return inferred(
      `Review and resolve ${input.openConflicts} file conflict(s) before making further changes.`,
      'Unresolved conflicts exist.',
    );
  }
  if (!input.task) {
    return inferred('Create or select an active task for this project.', 'No active task is set.');
  }
  if (input.task.status === 'completed') {
    return inferred(
      'This task is marked completed: confirm with the user whether any further work is needed.',
      'Task status is completed.',
    );
  }

  const open = input.items.filter((i) => OPEN_ITEM_STATUSES.has(i.status));
  const blocker = open.find((i) => i.kind === 'blocker' || i.status === 'blocked');
  if (blocker) return inferred(`Resolve the blocker: ${blocker.title}`, 'An unresolved blocker is recorded.');

  const latestTests = latestTestPerCommand(input.tests);
  const failing = latestTests.find((t) => t.outcome === 'failed' || t.outcome === 'error');
  if (failing) return inferred(`Fix the failing check: ${failing.command}`, 'The latest result for it is failing.');

  const subtasks = input.items.filter((i) => i.kind === 'subtask' && i.status !== 'dropped');
  const inProgress = subtasks.find((i) => i.status === 'in_progress');
  if (inProgress) return inferred(`Continue: ${inProgress.title}`, 'This subtask is in progress.');
  const pending = subtasks.find((i) => i.status === 'pending');
  if (pending) return inferred(`Start: ${pending.title}`, 'This is the first pending subtask.');

  if (subtasks.length > 0 && subtasks.every((i) => i.status === 'completed')) {
    const verified = latestTests.length > 0 && !latestTests.some((t) => isTestPossiblyStale(t, input.fileChanges, input.repo.head));
    return inferred(
      verified
        ? 'All subtasks are complete and checks pass: review the result and mark the task complete.'
        : 'All subtasks are complete: run the project checks, record the results, then mark the task complete.',
      'Every recorded subtask is completed.',
    );
  }
  return inferred(
    'No pending work is recorded: ask the user what to do next, or add subtasks.',
    'There are no open subtasks, blockers or failing checks.',
  );
}

/**
 * Detects a task that looks finished even though its status says otherwise: all subtasks are
 * completed and the latest results pass. Reported as an inference, never applied automatically.
 */
export function looksComplete(input: AnalysisInput): boolean {
  if (!input.task || input.task.status === 'completed') return false;
  const subtasks = input.items.filter((i) => i.kind === 'subtask' && i.status !== 'dropped');
  if (subtasks.length === 0 || !subtasks.every((i) => i.status === 'completed')) return false;
  const latest = latestTestPerCommand(input.tests);
  return latest.length > 0 && latest.every((t) => t.outcome === 'passed');
}

export interface StalenessInput {
  packageStateVersion: number;
  packageRepoHead: string | null;
  packageCreatedAt: Date;
  packageTaskId: string | null;
  packageOpenConflictIds: string[];
  currentStateVersion: number;
  currentRepoHead: string | null;
  currentOpenConflictIds: string[];
  taskStatus: string | null;
  now?: Date;
  maxAgeHours?: number;
}

export function computeStaleness(input: StalenessInput): HandoffStalenessDto {
  const reasons: HandoffStalenessDto['reasons'] = [];
  if (input.currentStateVersion > input.packageStateVersion) {
    reasons.push({
      code: 'state_changed',
      message: `The working state changed after this handoff was prepared (v${input.packageStateVersion} → v${input.currentStateVersion}).`,
    });
  }
  if (
    input.packageRepoHead &&
    input.currentRepoHead &&
    !shaMatches(input.packageRepoHead, input.currentRepoHead)
  ) {
    reasons.push({
      code: 'repo_head_changed',
      message: 'The repository commit changed after this handoff was prepared.',
    });
  }
  if (input.packageTaskId && input.taskStatus === 'completed') {
    reasons.push({ code: 'task_completed', message: 'The task in this handoff has since been completed.' });
  }
  const before = new Set(input.packageOpenConflictIds);
  const after = new Set(input.currentOpenConflictIds);
  if (before.size !== after.size || [...before].some((id) => !after.has(id))) {
    reasons.push({ code: 'conflicts_changed', message: 'The set of open file conflicts has changed.' });
  }
  const ageHours =
    ((input.now ?? new Date()).getTime() - input.packageCreatedAt.getTime()) / 3_600_000;
  if (ageHours > (input.maxAgeHours ?? 24)) {
    reasons.push({ code: 'aged', message: `This handoff is ${Math.floor(ageHours)} hours old.` });
  }
  return { isStale: reasons.length > 0, reasons };
}
