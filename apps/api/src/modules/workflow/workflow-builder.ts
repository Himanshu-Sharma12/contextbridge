import type {
  CaptureOrigin,
  ManualWorkflowStatus,
  ProjectDnaSnapshotDto,
  WorkflowEdgeDto,
  WorkflowEdgeKind,
  WorkflowEvidenceDto,
  WorkflowGapDto,
  WorkflowGraphDto,
  WorkflowMeasurement,
  WorkflowNodeDto,
  WorkflowNodeKind,
  WorkflowProgressDto,
  WorkflowStatus,
  WorkflowTestRefDto,
  WorkflowUsageDto,
  WorkflowVerificationState,
} from '@contextbridge/shared-types';
import { WORKFLOW_PHASE_KEYS } from '@contextbridge/shared-types';
import {
  type AnalysisInput,
  type AnalysisTest,
  inferNextAction,
  isTestPossiblyStale,
  latestTestPerCommand,
} from '../working-state/working-state-analysis';
import { WORKING_TREE_ACTOR, canonicalJson, sha256 } from '../working-state/working-state.helpers';

// ---------------------------------------------------------------------------------------------
// Input bundle: plain data, so the builder has no database or filesystem access of its own.
// ---------------------------------------------------------------------------------------------

export interface BundleTask { id: string; title: string; objective: string; status: string; createdAt: Date; updatedAt: Date }
export interface BundleItem {
  id: string; taskId: string | null; parentItemId: string | null; kind: string; title: string; detail: string | null;
  status: string; origin: CaptureOrigin; actorProvider: string | null; actorModel: string | null; createdAt: Date; completedAt: Date | null;
}
export interface BundleTest {
  id: string; taskId: string | null; command: string; outcome: 'passed' | 'failed' | 'error' | 'skipped';
  total: number | null; passed: number | null; failed: number | null; summary: string | null; origin: CaptureOrigin;
  actorProvider: string | null; actorModel: string | null; commitSha: string | null; recordedAt: Date;
}
export interface BundleChange {
  path: string; changeType: string; taskId: string | null; origin: CaptureOrigin;
  actorProvider: string | null; actorModel: string | null; occurredAt: Date;
}
export interface BundleConflict { id: string; filePath: string; kind: string; severity: string; summary: string; status: string }
export interface BundleFailure { id: string; taskId: string; failedApproach: string; errorMessage: string; workingSolution: string | null; solutionStatus: string }
export interface BundleOutcome { id: string; taskId: string; outcome: string; summary: string; lessonsLearned: string | null; createdAt: Date }
export interface BundlePackage {
  id: string; version: number; destination: string; status: string; taskId: string | null; taskHandoffId: string | null;
  sourceProvider: string | null; sourceModel: string | null; createdAt: Date;
}
export interface BundleSession { id: string; title: string; platformId: string; providerUsed: string | null; modelUsed: string | null; createdAt: Date }
export interface BundleTaskHandoff { id: string; taskId: string; provider: string; model: string | null; deliveryStatus: string; createdAt: Date }
export interface BundleUsage {
  sessionId: string | null; handoffId: string | null; provider: string; model: string;
  measurementSource: WorkflowMeasurement | string; inputTokens: number | null; outputTokens: number | null; estimatedCostUsd: number | null;
}
export interface BundleDocument { id: string; filename: string; docType: string }
export interface BundleNodeState {
  nodeKey: string; manualStatus: ManualWorkflowStatus | null; note: string | null; dependsOn: string[]; phaseKey: string | null; taskId: string | null;
}
export interface BundleWorkspacePackage { path: string; name: string | null; internalDeps: string[] }

export interface WorkflowBundle {
  project: { id: string; name: string };
  generatedAt: string;
  dna: ProjectDnaSnapshotDto | null;
  workspacePackages: BundleWorkspacePackage[];
  state: {
    version: number; nextAction: string | null; activeTaskId: string | null;
    repo: { linked: boolean; status: string; head: string | null; branch: string | null; dirty: boolean | null };
  };
  tasks: BundleTask[];
  items: BundleItem[];
  tests: BundleTest[];
  changes: BundleChange[];
  conflicts: BundleConflict[];
  failures: BundleFailure[];
  outcomes: BundleOutcome[];
  packages: BundlePackage[];
  sessions: BundleSession[];
  taskHandoffs: BundleTaskHandoff[];
  usage: BundleUsage[];
  documents: BundleDocument[];
  nodeStates: BundleNodeState[];
  latestSavedVersion: number | null;
}

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

const PHASE_TITLES: Record<string, string> = {
  'phase:setup': 'Project setup & architecture',
  'phase:backend': 'Backend',
  'phase:frontend': 'Frontend',
  'phase:database': 'Database',
  'phase:integrations': 'Integrations & tooling',
  'phase:work': 'Tasks & implementation',
  'phase:verification': 'Testing & verification',
  'phase:ai': 'AI-assisted work',
  'phase:knowledge': 'Decisions & lessons',
};
const KIND_ORDER: WorkflowNodeKind[] = [
  'phase', 'module', 'api', 'database', 'integration', 'documentation', 'task', 'subtask', 'blocker',
  'conflict', 'verification', 'ai_activity', 'decision', 'lesson', 'failure',
];
/** Kinds that count toward overall progress; the rest are informational. */
const COUNTED_KINDS = new Set<WorkflowNodeKind>(['module', 'api', 'database', 'integration', 'task', 'subtask', 'blocker', 'conflict']);
const MAX_EVIDENCE = 30;
const MAX_FILES = 25;
const MAX_SUBTASKS = 200;
const MAX_AI_NODES = 15;

const short = (text: string, max = 200) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const uniq = <T,>(values: T[]) => [...new Set(values)];

// ---------------------------------------------------------------------------------------------
// Pure helpers (exported for direct unit tests)
// ---------------------------------------------------------------------------------------------

export function summarizeUsage(events: BundleUsage[]): WorkflowUsageDto | null {
  if (events.length === 0) return null;
  const sources = uniq(events.map((e) => e.measurementSource));
  const sum = (pick: (e: BundleUsage) => number | null): number | null => {
    const values = events.map(pick).filter((v): v is number => v !== null);
    return values.length === 0 ? null : values.reduce((a, b) => a + b, 0);
  };
  const input = sum((e) => e.inputTokens);
  const output = sum((e) => e.outputTokens);
  const measurement = (sources.length === 1 ? sources[0] : 'mixed') as WorkflowMeasurement;
  const label: Record<string, string> = {
    provider_reported: 'reported by the provider',
    imported_metadata: 'taken from imported session metadata',
    tokenizer_estimate: 'ESTIMATED from text length (not exact)',
    subscription_unmetered: 'unmetered (subscription): no exact counts exist',
    mixed: 'from more than one measurement source: see each event',
  };
  return {
    measurement,
    eventCount: events.length,
    inputTokens: input,
    outputTokens: output,
    totalTokens: input === null && output === null ? null : (input ?? 0) + (output ?? 0),
    suppliedCostUsd: sum((e) => e.estimatedCostUsd),
    note: `${events.length} recorded event(s); token counts ${label[measurement] ?? 'as recorded'}. Cost is only the value supplied with each event; ContextBridge calculates no prices.`,
  };
}

interface TestEvaluation {
  latest: AnalysisTest[];
  hasTests: boolean;
  allPassing: boolean;
  anyFailing: boolean;
  anyStale: boolean;
}

function evaluateTests(tests: BundleTest[], changes: BundleChange[], head: string | null): TestEvaluation {
  const sorted = [...tests].sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime());
  const analysisTests: AnalysisTest[] = sorted.map((t) => ({ command: t.command, outcome: t.outcome, recordedAt: t.recordedAt, commitSha: t.commitSha }));
  const latest = latestTestPerCommand(analysisTests);
  const fileChanges = changes.map((c) => ({ path: c.path, occurredAt: c.occurredAt, origin: c.origin }));
  const failing = latest.some((t) => t.outcome === 'failed' || t.outcome === 'error');
  const stale = latest.some((t) => isTestPossiblyStale(t, fileChanges, head));
  const passing = latest.length > 0 && latest.every((t) => t.outcome === 'passed' || t.outcome === 'skipped') && latest.some((t) => t.outcome === 'passed');
  return { latest, hasTests: latest.length > 0, allPassing: passing, anyFailing: failing, anyStale: stale };
}

export interface VerificationAssessment {
  state: 'detected' | 'tests_passing' | 'independently_verified' | 'needs_verification' | 'failed';
  basis: string;
  /** What the recorded runs actually covered. */
  tested: string[];
  /** Everything that is still unverified, and why this is not independent verification. */
  remaining: string[];
  independent: boolean;
  /** A passing, non-stale scoped run is recorded (independent or not). */
  passing: boolean;
  /** The latest relevant run failed (or, with no scoped run, the project-wide run failed). */
  failing: boolean;
  stale: boolean;
}

export interface AssessInput {
  runs: BundleTest[];
  /** Does this run's command target the node (module path / workspace package / linked task)? */
  scoped: (t: BundleTest) => boolean;
  hasTestFiles: boolean;
  noun: string;
  changes: BundleChange[];
  head: string | null;
  dirty: boolean | null;
  extraRemaining?: string[];
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** True when a recorded test command names the module's directory or its workspace package. */
export function commandTargets(command: string, dir: string, packageName: string | null): boolean {
  const names = [dir, ...(packageName ? [packageName] : [])].filter((n) => n && n !== '.');
  return names.some((n) => new RegExp(`(^|[\\s"'=:/@])${escapeRe(n)}($|[\\s"'/])`).test(command));
}

const describeRun = (t: BundleTest, wide = false): string =>
  `${t.command} — ${t.outcome}${t.total !== null ? ` (${t.passed ?? '?'} of ${t.total})` : ''}, reported ${t.origin === 'automatic' ? 'by a tool' : 'by hand'}${t.commitSha ? ` at commit ${t.commitSha.slice(0, 7)}` : ''}${wide ? ' [project-wide]' : ''}`;

/**
 * Decides how much a set of recorded test runs really proves about ONE node. ContextBridge never
 * runs tests; everything here is a judgement about reported results.
 *
 * Independent verification needs ALL of: a run scoped to the node, test files for it, a passing
 * run that reports tests executing, reported by a tool (not typed by hand), tied to the current
 * commit, a clean working tree, and nothing changed since. Anything less is reported as what it is
 * (tests passing / needs verification / failed / detected) with the reasons listed in `remaining`.
 * Pure and recomputed on every build, so a failing or stale result can never leave an old
 * "verified" state in place.
 */
export function assessVerification(i: AssessInput): VerificationAssessment {
  const sorted = [...i.runs].sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime());
  const seen = new Set<string>();
  const latest = sorted.filter((t) => (seen.has(t.command) ? false : (seen.add(t.command), true)));
  const relevant = latest.filter(i.scoped);
  const wide = latest.filter((t) => !i.scoped(t));
  const fileChanges = i.changes.map((c) => ({ path: c.path, occurredAt: c.occurredAt, origin: c.origin }));
  const isStale = (t: BundleTest) => isTestPossiblyStale({ command: t.command, outcome: t.outcome, recordedAt: t.recordedAt, commitSha: t.commitSha }, fileChanges, i.head);
  const isFail = (t: BundleTest) => t.outcome === 'failed' || t.outcome === 'error';

  const remaining = [...(i.extraRemaining ?? [])];
  if (!i.hasTestFiles) remaining.push(`No test files were found for ${i.noun}.`);
  const base = { independent: false, passing: false, failing: false, stale: false, tested: [] as string[] };

  const failedRelevant = relevant.filter(isFail);
  if (failedRelevant.length > 0) {
    return { ...base, state: 'failed', failing: true, basis: `The latest test run scoped to ${i.noun} failed.`, remaining: [...failedRelevant.map((t) => `Failing: ${describeRun(t)}`), ...remaining] };
  }

  const passedRelevant = relevant.filter((t) => t.outcome === 'passed');
  const failedWide = wide.filter(isFail);
  const passedWide = wide.filter((t) => t.outcome === 'passed');

  if (passedRelevant.length === 0) {
    if (failedWide.length > 0) {
      return { ...base, state: 'needs_verification', failing: true, basis: `The latest project-wide test run failed, and no run is scoped to ${i.noun}, so it cannot be shown to be unaffected.`, remaining: [...failedWide.map((t) => `Failing: ${describeRun(t, true)}`), `No recorded run is scoped to ${i.noun}.`, ...remaining] };
    }
    if (passedWide.length > 0 && i.hasTestFiles) {
      const stale = passedWide.some(isStale);
      return {
        ...base, state: stale ? 'needs_verification' : 'tests_passing', passing: !stale, stale,
        basis: stale
          ? `A project-wide run passed, but files changed or the commit moved since, and no run is scoped to ${i.noun}.`
          : `A project-wide run passed, but no recorded run is scoped to ${i.noun}, so it is not independent verification.`,
        tested: passedWide.map((t) => describeRun(t, true)),
        remaining: [`No recorded run is scoped to ${i.noun} (a run that names its directory or package). ContextBridge cannot tell whether the project-wide run exercised it.`, ...(stale ? ['The project-wide result is possibly stale.'] : []), ...remaining],
      };
    }
    return { ...base, state: 'detected', basis: `No test run is recorded for ${i.noun}.`, remaining: [`No test run is recorded for ${i.noun}.`, ...remaining] };
  }

  const newest = passedRelevant[0]!;
  const stale = passedRelevant.some(isStale);
  const problems: string[] = [];
  if (stale) problems.push('Files changed, or the commit moved, after this run: the result is possibly stale.');
  if (!(newest.total !== null && newest.total > 0 && (newest.passed ?? 0) > 0)) problems.push('The run did not report how many tests actually executed.');
  if (newest.origin !== 'automatic') problems.push('The result was entered by hand, not reported by a tool.');
  if (!newest.commitSha) problems.push('The run is not tied to a commit, so it cannot be matched to this code.');
  if (!i.head) problems.push('The current commit is unknown (no repository is linked or refreshed).');
  if (i.dirty === true) problems.push('The working tree has uncommitted changes.');
  else if (i.dirty === null) problems.push('Working-tree cleanliness is unknown.');
  if (failedWide.length > 0) problems.push(`A project-wide run is currently failing (${failedWide.map((t) => t.command).join(', ')}).`);
  const allRemaining = [...problems, ...remaining];
  const independent = allRemaining.length === 0;
  return {
    state: independent ? 'independently_verified' : stale ? 'needs_verification' : 'tests_passing',
    basis: independent
      ? `A tool-reported run scoped to ${i.noun} passed at the current commit with a clean tree and nothing changed since. ContextBridge did not run it.`
      : stale
        ? `A run scoped to ${i.noun} passed, but it is possibly stale.`
        : `A run scoped to ${i.noun} passed, but it does not meet every condition for independent verification.`,
    tested: passedRelevant.map((t) => describeRun(t)),
    remaining: allRemaining,
    independent, passing: !stale, failing: false, stale,
  };
}

function testRefs(tests: BundleTest[], changes: BundleChange[], head: string | null): WorkflowTestRefDto[] {
  const sorted = [...tests].sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime());
  const fileChanges = changes.map((c) => ({ path: c.path, occurredAt: c.occurredAt, origin: c.origin }));
  const seen = new Set<string>();
  const refs: WorkflowTestRefDto[] = [];
  for (const t of sorted) {
    if (seen.has(t.command)) continue;
    seen.add(t.command);
    refs.push({
      command: t.command,
      outcome: t.outcome,
      recordedAt: t.recordedAt.toISOString(),
      origin: t.origin,
      possiblyStale: isTestPossiblyStale({ command: t.command, outcome: t.outcome, recordedAt: t.recordedAt, commitSha: t.commitSha }, fileChanges, head),
      summary: t.summary,
    });
  }
  return refs.slice(0, 10);
}

/** Detects a cycle among dependency edges (dependency -> dependent). Returns a key on the cycle, or null. */
export function findDependencyCycle(dependsOn: Record<string, string[]>): string | null {
  const WHITE = 0, GREY = 1, BLACK = 2;
  const color = new Map<string, number>();
  const visit = (key: string): string | null => {
    color.set(key, GREY);
    for (const dep of dependsOn[key] ?? []) {
      const c = color.get(dep) ?? WHITE;
      if (c === GREY) return dep;
      if (c === WHITE) {
        const found = visit(dep);
        if (found) return found;
      }
    }
    color.set(key, BLACK);
    return null;
  };
  for (const key of Object.keys(dependsOn)) {
    if ((color.get(key) ?? WHITE) === WHITE) {
      const found = visit(key);
      if (found) return found;
    }
  }
  return null;
}

function phaseStatus(children: WorkflowStatus[]): WorkflowStatus {
  if (children.length === 0) return 'pending';
  if (children.includes('blocked')) return 'blocked';
  if (children.every((s) => s === 'completed')) return 'completed';
  if (children.includes('in_progress') || children.includes('completed')) return 'in_progress';
  if (children.includes('needs_verification')) return 'needs_verification';
  return 'pending';
}

// ---------------------------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------------------------

type DraftVerification = { state: WorkflowVerificationState; basis: string; tested?: string[]; remaining?: string[] };
type DraftNode = Omit<WorkflowNodeDto, 'waitingOn' | 'childCount' | 'dependsOn' | 'verification'> & { dependsOn: string[]; verification: DraftVerification };

export function buildWorkflowGraph(bundle: WorkflowBundle): WorkflowGraphDto {
  const head = bundle.state.repo.head;
  const stateByKey = new Map(bundle.nodeStates.map((s) => [s.nodeKey, s]));
  const nodes = new Map<string, DraftNode>();
  const edges = new Map<string, WorkflowEdgeDto>();
  const gaps: WorkflowGapDto[] = [];

  const addEdge = (from: string, to: string, kind: WorkflowEdgeKind, origin: 'derived' | 'user', label: string) => {
    if (from === to) return;
    const id = `${kind}:${from}->${to}`;
    if (!edges.has(id)) edges.set(id, { id, from, to, kind, origin, label });
  };
  const addNode = (n: Partial<DraftNode> & Pick<DraftNode, 'key' | 'kind' | 'title' | 'status' | 'source'>): DraftNode => {
    const node: DraftNode = {
      phaseKey: null, summary: '', statusBasis: '', manualStatus: null, verification: { state: 'not_applicable', basis: '' },
      module: null, dependsOn: [], evidence: [], files: [], ai: [], usage: null, tests: [], nextAction: null, note: null,
      taskId: null, itemId: null, editable: { status: false, details: false, dependencies: false },
      ...n,
    };
    node.evidence = node.evidence.slice(0, MAX_EVIDENCE);
    node.files = node.files.slice(0, MAX_FILES);
    nodes.set(node.key, node);
    return node;
  };

  const dna = bundle.dna;
  const repo = dna?.repositoryIntelligence ?? null;
  const arch = dna?.architecture ?? null;
  const projectEval = evaluateTests(bundle.tests, bundle.changes, head);
  const testFiles = repo?.toolingAndCi.testFiles ?? [];

  const verification = (state: WorkflowVerificationState, basis: string, a?: VerificationAssessment | null) => ({
    state, basis, tested: a?.tested ?? [], remaining: a?.remaining ?? [],
  });

  /** Applies a person's manual override (if any) to a derived node, keeping the evidence visible. */
  const resolveDerived = (key: string, args: { assessment: VerificationAssessment | null; detectedBasis: string }): Pick<DraftNode, 'status' | 'statusBasis' | 'verification' | 'manualStatus' | 'note'> => {
    const manual = stateByKey.get(key);
    const manualStatus = manual?.manualStatus ?? null;
    const note = manual?.note ?? null;
    const a = args.assessment;
    if (manualStatus === 'completed') {
      if (a?.failing) {
        return { status: 'needs_verification', statusBasis: `Marked completed by a person, but the latest relevant test result is failing. ${a.basis}`, verification: verification(a.state === 'failed' ? 'failed' : 'needs_verification', 'Manually marked completed; contradicted by failing test evidence.', a), manualStatus, note };
      }
      if (a?.independent) {
        return { status: 'completed', statusBasis: 'Marked completed by a person and independently verified by relevant test evidence.', verification: verification('independently_verified', a.basis, a), manualStatus, note };
      }
      if (a?.state === 'tests_passing') {
        return { status: 'completed', statusBasis: 'Marked completed by a person. A passing run is recorded, but it is not independent verification.', verification: verification('tests_passing', a.basis, a), manualStatus, note };
      }
      return { status: 'completed', statusBasis: 'Marked completed by a person.', verification: verification('manually_marked', `Manually marked. ${a ? a.basis : 'No test evidence applies to this node.'}`, a), manualStatus, note };
    }
    if (manualStatus) {
      return { status: manualStatus, statusBasis: `Set to ${manualStatus.replace('_', ' ')} by a person.`, verification: verification('not_applicable', 'Not completed.'), manualStatus, note };
    }
    if (a?.independent) {
      return { status: 'completed', statusBasis: `${args.detectedBasis} ${a.basis}`, verification: verification('independently_verified', a.basis, a), manualStatus, note };
    }
    if (!a) {
      return { status: 'needs_verification', statusBasis: `${args.detectedBasis} Nothing verifies it.`, verification: verification('detected', 'Detected only. No test evidence applies to this kind of node.'), manualStatus, note };
    }
    return { status: 'needs_verification', statusBasis: `${args.detectedBasis} ${a.basis}`, verification: verification(a.state, a.basis, a), manualStatus, note };
  };

  const pkgNameByPath = new Map(bundle.workspacePackages.map((p) => [p.path, p.name]));
  const assessModule = (name: string, moduleTestFiles: string[]): VerificationAssessment =>
    assessVerification({
      runs: bundle.tests,
      scoped: (t) => commandTargets(t.command, name, pkgNameByPath.get(name) ?? null),
      hasTestFiles: moduleTestFiles.length > 0,
      noun: `module ${name}`,
      changes: bundle.changes.filter((c) => c.path.startsWith(`${name}/`)),
      head, dirty: bundle.state.repo.dirty,
    });
  const moduleAssessments = new Map<string, VerificationAssessment>();

  // ---- 1. Modules (from Project DNA / repository intelligence) --------------------------------
  const layers = repo?.architectureLayers;
  const moduleLayer = new Map<string, string>();
  for (const m of layers?.backendModules ?? []) moduleLayer.set(m, 'phase:backend');
  for (const m of layers?.frontendModules ?? []) moduleLayer.set(m, 'phase:frontend');
  for (const m of layers?.sharedModules ?? []) moduleLayer.set(m, 'phase:setup');
  for (const c of arch?.components ?? []) if (!moduleLayer.has(c)) moduleLayer.set(c, 'phase:setup');

  const repoEvidence = repo?.evidenceRefs ?? [];
  for (const [name, phase] of moduleLayer) {
    const key = `module:${name}`;
    const moduleTestFiles = testFiles.filter((f) => f.startsWith(`${name}/`));
    const files = uniq(repoEvidence.filter((e) => e.filePath.startsWith(`${name}/`)).map((e) => e.filePath));
    const verifiable = moduleTestFiles.length > 0;
    const assessment = assessModule(name, moduleTestFiles);
    moduleAssessments.set(name, assessment);
    const label = phase === 'phase:backend' ? 'Backend module' : phase === 'phase:frontend' ? 'Frontend module' : 'Module';
    addNode({
      key, kind: 'module', phaseKey: phase, title: name,
      summary: `${label} detected in the repository${verifiable ? ` with ${moduleTestFiles.length} test file(s) under it` : ' (no test files found under it)'}.`,
      source: 'derived', module: name, files: [...files, ...moduleTestFiles].slice(0, MAX_FILES),
      evidence: [
        { type: 'file', ref: name, detail: `Detected as ${label.toLowerCase()} by repository analysis` },
        ...moduleTestFiles.slice(0, 5).map((f) => ({ type: 'file' as const, ref: f, detail: 'Test file' })),
        ...files.slice(0, 8).map((f) => ({ type: 'file' as const, ref: f, detail: 'Repository evidence' })),
      ],
      editable: { status: true, details: false, dependencies: true },
      ...resolveDerived(key, { assessment, detectedBasis: 'Detected in the repository.' }),
    });
  }

  // ---- 2. API routes --------------------------------------------------------------------------
  if (repo && repo.apiRoutes.length > 0) {
    const key = 'api:routes';
    const files = uniq(repo.apiRoutes.map((r) => r.filePath));
    const owners = [...moduleAssessments.entries()].filter(([name]) => files.some((f) => f.startsWith(`${name}/`)));
    const rank: Record<VerificationAssessment['state'], number> = { failed: 0, needs_verification: 1, detected: 2, tests_passing: 3, independently_verified: 4 };
    const weakest = owners.length === 0 ? null : owners.map(([, a]) => a).sort((x, y) => rank[x.state] - rank[y.state])[0]!;
    const assessment: VerificationAssessment | null = weakest && {
      ...weakest,
      independent: owners.every(([, a]) => a.independent),
      basis: `Routes are only as verified as the module(s) that contain them (${owners.map(([n]) => n).join(', ')}). Weakest: ${weakest.basis}`,
      tested: owners.flatMap(([n, a]) => a.tested.map((t) => `${n}: ${t}`)),
      remaining: owners.flatMap(([n, a]) => a.remaining.map((t) => `${n}: ${t}`)),
    };
    const frameworks = uniq(repo.apiRoutes.map((r) => r.framework));
    addNode({
      key, kind: 'api', phaseKey: 'phase:backend', title: `API routes (${repo.apiRoutes.length})`,
      summary: `${repo.apiRoutes.length} endpoint(s) detected${frameworks.length ? ` (${frameworks.join(', ')})` : ''}.`,
      source: 'derived', files,
      evidence: repo.apiRoutes.slice(0, MAX_EVIDENCE).map((r) => ({ type: 'route' as const, ref: `${r.method} ${r.path}`, detail: `${r.filePath} (${r.framework}, confidence ${r.confidence})` })),
      editable: { status: true, details: false, dependencies: true },
      ...resolveDerived(key, { assessment, detectedBasis: 'Endpoints detected in source files.' }),
    });
    for (const name of moduleLayer.keys()) {
      if (files.some((f) => f.startsWith(`${name}/`))) addEdge(`module:${name}`, key, 'contains', 'derived', 'module contains these routes');
    }
  }

  // ---- 3. Database ----------------------------------------------------------------------------
  const db = repo?.databaseInfo;
  if (db && (db.engines.length > 0 || db.orms.length > 0 || db.tablesOrModels.length > 0)) {
    const key = 'db:schema';
    addNode({
      key, kind: 'database', phaseKey: 'phase:database',
      title: `Database schema${db.engines.length ? `: ${db.engines.join(', ')}` : ''}`,
      summary: `${db.tablesOrModels.length} table/model(s) detected${db.orms.length ? ` via ${db.orms.join(', ')}` : ''}.`,
      source: 'derived',
      evidence: [
        ...db.engines.map((e) => ({ type: 'table' as const, ref: e, detail: 'Database engine detected' })),
        ...db.tablesOrModels.slice(0, 25).map((t) => ({ type: 'table' as const, ref: t, detail: 'Table or model detected' })),
        ...db.evidenceRefs.slice(0, 5).map((e) => ({ type: 'file' as const, ref: e.filePath, detail: e.detail })),
      ],
      files: db.evidenceRefs.map((e) => e.filePath),
      editable: { status: true, details: false, dependencies: true },
      ...resolveDerived(key, { assessment: null, detectedBasis: 'Schema detected in the repository.' }),
    });
  }
  if (db && db.migrationFilesCount > 0) {
    const key = 'db:migrations';
    addNode({
      key, kind: 'database', phaseKey: 'phase:database', title: `Migrations (${db.migrationFilesCount} file${db.migrationFilesCount === 1 ? '' : 's'})`,
      summary: 'Versioned schema migration files detected. ContextBridge has not applied or verified them.',
      source: 'derived', evidence: [{ type: 'migration', ref: `${db.migrationFilesCount} migration file(s)`, detail: 'Counted by repository analysis' }],
      editable: { status: true, details: false, dependencies: true },
      ...resolveDerived(key, { assessment: null, detectedBasis: 'Migration files detected.' }),
    });
  }

  // ---- 4. Tooling, CI, security, documentation -------------------------------------------------
  const tooling = repo?.toolingAndCi;
  if (tooling && tooling.ciWorkflows.length > 0) {
    const key = 'integration:ci';
    addNode({
      key, kind: 'integration', phaseKey: 'phase:integrations', title: `CI workflows (${tooling.ciWorkflows.length})`,
      summary: 'Continuous-integration workflow files detected. Whether they pass is not known to ContextBridge.',
      source: 'derived', files: tooling.ciWorkflows.map((w) => w.filePath),
      evidence: tooling.ciWorkflows.map((w) => ({ type: 'ci' as const, ref: w.filePath, detail: w.name })),
      editable: { status: true, details: false, dependencies: true },
      ...resolveDerived(key, { assessment: null, detectedBasis: 'Workflow files detected.' }),
    });
  }
  if (tooling && (tooling.buildTools.length > 0 || tooling.scripts.length > 0)) {
    const key = 'integration:build';
    addNode({
      key, kind: 'integration', phaseKey: 'phase:integrations', title: 'Build & tooling',
      summary: `Build tools: ${tooling.buildTools.join(', ') || 'none detected'}. Scripts: ${tooling.scripts.slice(0, 12).join(', ') || 'none'}.`,
      source: 'derived',
      evidence: [...tooling.buildTools.map((t) => ({ type: 'repository' as const, ref: t, detail: 'Build tool detected' })), ...tooling.scripts.slice(0, 15).map((s) => ({ type: 'repository' as const, ref: s, detail: 'package script' }))],
      editable: { status: true, details: false, dependencies: true },
      ...resolveDerived(key, { assessment: null, detectedBasis: 'Tooling detected.' }),
    });
  }
  const potentialIssues = (repo?.securityFindings ?? []).filter((f) => f.category === 'potential_issue');
  if (potentialIssues.length > 0) {
    const key = 'verification:security';
    addNode({
      key, kind: 'verification', phaseKey: 'phase:verification', title: `Security review (${potentialIssues.length} potential issue${potentialIssues.length === 1 ? '' : 's'})`,
      summary: 'Potential issues were found by static pattern checks. They are not confirmed vulnerabilities.',
      source: 'derived', files: uniq(potentialIssues.map((f) => f.filePath)),
      evidence: potentialIssues.slice(0, MAX_EVIDENCE).map((f) => ({ type: 'finding' as const, ref: f.filePath, detail: `${f.severity}: ${f.title}` })),
      editable: { status: true, details: false, dependencies: true },
      ...resolveDerived(key, { assessment: null, detectedBasis: 'Potential issues flagged by repository analysis.' }),
      verification: { state: 'detected', basis: 'Findings need human review.' },
    });
  }
  if (bundle.documents.length > 0 || (arch?.evidenceRefs.length ?? 0) > 0) {
    addNode({
      key: 'docs:project', kind: 'documentation', phaseKey: 'phase:setup', title: `Project documentation (${bundle.documents.length} stored document${bundle.documents.length === 1 ? '' : 's'})`,
      summary: arch?.summary ?? 'Documents attached to this project.', source: 'derived',
      status: 'completed', statusBasis: 'Documentation exists. Its accuracy is not assessed.',
      verification: { state: 'not_applicable', basis: 'Documentation is not verified by tests.' },
      evidence: [
        ...bundle.documents.slice(0, 15).map((d) => ({ type: 'document' as const, ref: d.filename, detail: d.docType })),
        ...(arch?.evidenceRefs ?? []).slice(0, 10).map((e) => ({ type: 'file' as const, ref: e.filePath, detail: e.detail })),
      ],
      files: (arch?.evidenceRefs ?? []).map((e) => e.filePath),
    });
  }

  // ---- 5. Working-state tasks, subtasks, blockers ----------------------------------------------
  const itemsByTask = new Map<string | null, BundleItem[]>();
  for (const item of bundle.items) {
    const list = itemsByTask.get(item.taskId) ?? [];
    list.push(item);
    itemsByTask.set(item.taskId, list);
  }
  const testsByTask = (taskId: string) => {
    const scoped = bundle.tests.filter((t) => t.taskId === taskId);
    return scoped.length > 0 ? scoped : bundle.tests.filter((t) => t.taskId === null);
  };
  const moduleNames = [...moduleLayer.keys()];
  const taskFiles = new Map<string, string[]>();

  for (const task of bundle.tasks) {
    const key = `task:${task.id}`;
    const stored = stateByKey.get(key);
    const taskItems = (itemsByTask.get(task.id) ?? []).filter((i) => i.status !== 'dropped');
    const subtasks = taskItems.filter((i) => i.kind === 'subtask').slice(0, MAX_SUBTASKS);
    const openBlockers = taskItems.filter((i) => (i.kind === 'blocker' || i.kind === 'issue') && i.status !== 'completed');
    const changes = bundle.changes.filter((c) => c.taskId === task.id);
    const files = uniq(changes.map((c) => c.path));
    taskFiles.set(task.id, files);
    const allSubDone = subtasks.length > 0 && subtasks.every((s) => s.status === 'completed');
    const subtasksOk = subtasks.length === 0 || allSubDone;
    const taskRemaining: string[] = [];
    if (changes.length === 0) taskRemaining.push('No file changes are recorded for this task, so the tested code cannot be tied to it.');
    if (!subtasksOk) taskRemaining.push('Not all subtasks are completed.');
    const assessment = assessVerification({
      runs: bundle.tests.filter((t) => t.taskId === task.id || t.taskId === null),
      scoped: (t) => t.taskId === task.id,
      hasTestFiles: true,
      noun: `task "${short(task.title, 60)}"`,
      changes, head, dirty: bundle.state.repo.dirty,
      extraRemaining: taskRemaining,
    });

    let status: WorkflowStatus;
    let statusBasis: string;
    let taskVerification: DraftVerification;
    const notCompleted = (basis: string) => verification('not_applicable', basis);
    if (task.status === 'failed') {
      status = 'blocked'; statusBasis = 'The task is marked failed.'; taskVerification = notCompleted('Task failed.');
    } else if (task.status === 'blocked' || openBlockers.length > 0) {
      status = 'blocked';
      statusBasis = openBlockers.length > 0 ? `${openBlockers.length} unresolved blocker(s)/issue(s) are recorded.` : 'The task is marked blocked.';
      taskVerification = notCompleted('Blocked.');
    } else if (task.status === 'completed') {
      if (assessment.failing) {
        status = 'needs_verification'; statusBasis = `Marked completed, but the latest relevant test result is failing. ${assessment.basis}`;
        taskVerification = verification(assessment.state === 'failed' ? 'failed' : 'needs_verification', 'Manually marked completed; contradicted by failing test evidence.', assessment);
      } else if (assessment.independent) {
        status = 'completed'; statusBasis = 'Marked completed and independently verified by relevant, up-to-date test evidence.';
        taskVerification = verification('independently_verified', assessment.basis, assessment);
      } else if (assessment.state === 'tests_passing') {
        status = 'completed'; statusBasis = 'Marked completed. A passing run is recorded, but it is not independent verification.';
        taskVerification = verification('tests_passing', assessment.basis, assessment);
      } else {
        status = 'completed';
        statusBasis = assessment.stale ? 'Marked completed. The recorded test result is possibly stale.' : assessment.state === 'detected' ? 'Marked completed. No test result is recorded.' : 'Marked completed. The recorded test evidence does not apply to this task.';
        taskVerification = verification('manually_marked', `Manually marked. ${assessment.basis}`, assessment);
      }
    } else if (allSubDone) {
      status = 'needs_verification';
      statusBasis = assessment.passing ? 'All subtasks are done and a passing run is recorded, but the task is not marked complete. Confirm and mark it.' : 'All subtasks are done, but no passing verification is recorded.';
      taskVerification = verification(assessment.state === 'independently_verified' ? 'tests_passing' : assessment.state, 'Evidence may suggest completion; awaiting confirmation.', assessment);
    } else if (task.status === 'in_progress' || subtasks.some((s) => s.status === 'in_progress' || s.status === 'completed') || changes.length > 0) {
      status = 'in_progress'; statusBasis = task.status === 'in_progress' ? 'The task is marked in progress.' : 'Work has been recorded for this task.'; taskVerification = notCompleted('Not completed.');
    } else {
      status = 'pending'; statusBasis = 'Nothing has been recorded for this task yet.'; taskVerification = notCompleted('Not started.');
    }

    const analysis: AnalysisInput = {
      task: { id: task.id, title: task.title, status: task.status },
      items: taskItems.map((i) => ({ kind: i.kind, title: i.title, status: i.status, origin: i.origin })),
      tests: [...testsByTask(task.id)].sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime()).map((t) => ({ command: t.command, outcome: t.outcome, recordedAt: t.recordedAt, commitSha: t.commitSha })),
      fileChanges: changes.map((c) => ({ path: c.path, occurredAt: c.occurredAt, origin: c.origin })),
      openConflicts: bundle.conflicts.filter((c) => c.status === 'open' && files.includes(c.filePath)).length,
      repo: { linked: bundle.state.repo.linked, status: 'refreshed', head, dirty: bundle.state.repo.dirty },
      hasAnyActivity: taskItems.length + changes.length > 0, sourceKnown: true,
      manualNextAction: bundle.state.activeTaskId === task.id ? bundle.state.nextAction : null, projectDnaStale: null,
    };

    const actors = [
      ...taskItems.map((i) => ({ provider: i.actorProvider, model: i.actorModel })),
      ...testsByTask(task.id).map((t) => ({ provider: t.actorProvider, model: t.actorModel })),
      ...changes.map((c) => ({ provider: c.actorProvider, model: c.actorModel })),
      ...bundle.taskHandoffs.filter((h) => h.taskId === task.id && h.provider !== 'manual_copy').map((h) => ({ provider: h.provider, model: h.model })),
      ...bundle.packages.filter((p) => p.taskId === task.id).map((p) => ({ provider: p.sourceProvider, model: p.sourceModel })),
    ].filter((a): a is { provider: string; model: string | null } => Boolean(a.provider) && a.provider !== WORKING_TREE_ACTOR);
    const ai = uniq(actors.map((a) => `${a.provider}\u0000${a.model ?? ''}`)).map((s) => { const [provider, model] = s.split('\u0000'); return { provider: provider as string, model: model || null }; });

    const handoffIds = new Set(bundle.taskHandoffs.filter((h) => h.taskId === task.id).map((h) => h.id));
    const usage = summarizeUsage(bundle.usage.filter((u) => u.handoffId !== null && handoffIds.has(u.handoffId)));

    const module = moduleNames
      .map((m) => ({ m, n: files.filter((f) => f.startsWith(`${m}/`)).length }))
      .filter((x) => x.n > 0)
      .sort((a, b) => b.n - a.n)[0]?.m ?? null;
    const requested = stored?.phaseKey && (WORKFLOW_PHASE_KEYS as readonly string[]).includes(stored.phaseKey) ? stored.phaseKey : null;
    const phaseKey = requested ?? (module ? (moduleLayer.get(module) ?? 'phase:work') : 'phase:work');

    addNode({
      key, kind: 'task', phaseKey, title: task.title, summary: short(task.objective, 400), source: 'working_state',
      status, statusBasis, verification: taskVerification, module, taskId: task.id, files,
      manualStatus: null, note: stored?.note ?? null, ai, usage,
      evidence: [
        { type: 'task', ref: task.id, detail: `Task status recorded as "${task.status}"`, origin: 'manual' },
        ...subtasks.slice(0, 10).map((s) => ({ type: 'item' as const, ref: s.id, detail: `${s.status}: ${s.title}`, origin: s.origin })),
        ...changes.slice(0, 8).map((c) => ({ type: 'file' as const, ref: c.path, detail: `${c.changeType} (${c.origin})`, origin: c.origin })),
      ],
      tests: testRefs(testsByTask(task.id), changes, head),
      nextAction: status === 'completed' ? null : inferNextAction(analysis),
      editable: { status: true, details: true, dependencies: true },
    });

    // subtasks
    for (const sub of subtasks) {
      const subKey = `item:${sub.id}`;
      const completed = sub.status === 'completed';
      const subVerification: { state: WorkflowVerificationState; basis: string } = completed
        ? sub.origin === 'automatic'
          ? { state: 'tool_reported', basis: `Reported completed by ${sub.actorProvider ?? 'a tool'}. Not independently verified.` }
          : { state: 'manually_marked', basis: 'Marked completed by a person. Not independently verified.' }
        : { state: 'not_applicable', basis: 'Not completed.' };
      addNode({
        key: subKey, kind: 'subtask', phaseKey: null, title: sub.title, summary: short(sub.detail ?? '', 300), source: 'working_state',
        status: sub.status === 'completed' ? 'completed' : sub.status === 'in_progress' ? 'in_progress' : sub.status === 'blocked' ? 'blocked' : 'pending',
        statusBasis: `Recorded as ${sub.status.replace('_', ' ')} (${sub.origin}).`, verification: subVerification,
        itemId: sub.id, taskId: task.id, module,
        ai: sub.actorProvider ? [{ provider: sub.actorProvider, model: sub.actorModel }] : [],
        evidence: [{ type: 'item', ref: sub.id, detail: `${sub.origin} subtask`, origin: sub.origin }],
        editable: { status: true, details: false, dependencies: false },
      });
      addEdge(key, subKey, 'contains', 'derived', 'task contains subtask');
    }
    // blockers / issues
    for (const b of taskItems.filter((i) => i.kind === 'blocker' || i.kind === 'issue')) {
      const bKey = `item:${b.id}`;
      const resolved = b.status === 'completed';
      addNode({
        key: bKey, kind: 'blocker', phaseKey: null, title: b.title, summary: short(b.detail ?? '', 300), source: 'working_state',
        status: resolved ? 'completed' : 'blocked', statusBasis: resolved ? 'Marked resolved.' : `Unresolved ${b.kind} (${b.origin}).`,
        verification: resolved ? { state: b.origin === 'automatic' ? 'tool_reported' : 'manually_marked', basis: 'Marked resolved; not independently verified.' } : { state: 'not_applicable', basis: 'Unresolved.' },
        itemId: b.id, taskId: task.id, module, evidence: [{ type: 'item', ref: b.id, detail: `${b.origin} ${b.kind}`, origin: b.origin }],
        editable: { status: true, details: false, dependencies: false },
      });
      addEdge(bKey, key, 'blocks', 'derived', resolved ? 'was blocking' : 'blocks the task');
    }
    // decisions recorded in working state
    for (const d of taskItems.filter((i) => i.kind === 'decision')) {
      addNode({
        key: `item:${d.id}`, kind: 'decision', phaseKey: 'phase:knowledge', title: d.title, summary: short(d.detail ?? '', 300), source: 'working_state',
        status: 'completed', statusBasis: 'Decision recorded.', verification: { state: 'not_applicable', basis: 'A decision is not verified by tests.' },
        itemId: d.id, taskId: task.id, evidence: [{ type: 'decision', ref: d.id, detail: `${d.origin} decision`, origin: d.origin }],
      });
      addEdge(`item:${d.id}`, key, 'informs', 'derived', 'decision informs the task');
    }
  }
  // project-level (no task) blockers/issues
  for (const b of (itemsByTask.get(null) ?? []).filter((i) => (i.kind === 'blocker' || i.kind === 'issue') && i.status !== 'dropped')) {
    const resolved = b.status === 'completed';
    addNode({
      key: `item:${b.id}`, kind: 'blocker', phaseKey: 'phase:work', title: b.title, summary: short(b.detail ?? '', 300), source: 'working_state',
      status: resolved ? 'completed' : 'blocked', statusBasis: resolved ? 'Marked resolved.' : `Unresolved ${b.kind} (${b.origin}).`,
      verification: resolved ? { state: 'manually_marked', basis: 'Marked resolved; not independently verified.' } : { state: 'not_applicable', basis: 'Unresolved.' },
      itemId: b.id, evidence: [{ type: 'item', ref: b.id, detail: `${b.origin} ${b.kind}`, origin: b.origin }],
      editable: { status: true, details: false, dependencies: false },
    });
  }

  // ---- 6. Verification nodes (latest reported result per command) ------------------------------
  for (const ref of projectEval.latest) {
    const source = [...bundle.tests].sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime()).find((t) => t.command === ref.command && t.recordedAt.getTime() === ref.recordedAt.getTime());
    if (!source) continue;
    const stale = isTestPossiblyStale(ref, bundle.changes.map((c) => ({ path: c.path, occurredAt: c.occurredAt, origin: c.origin })), head);
    const key = `verification:${sha256(source.command).slice(0, 10)}`;
    const status: WorkflowStatus = source.outcome === 'failed' || source.outcome === 'error' ? 'blocked' : source.outcome === 'skipped' ? 'pending' : stale ? 'needs_verification' : 'completed';
    const counts = source.total !== null ? ` ${source.passed ?? '?'} of ${source.total} passed.` : '';
    addNode({
      key, kind: 'verification', phaseKey: 'phase:verification', title: source.command, source: 'working_state',
      summary: `Latest reported result: ${source.outcome}.${counts}${source.summary ? ` ${short(source.summary, 200)}` : ''}`,
      status, statusBasis: stale && status === 'needs_verification' ? 'Passed, but files changed (or the commit moved) after this run.' : `Reported ${source.outcome} (${source.origin}). ContextBridge did not run it.`,
      verification: source.outcome === 'failed' || source.outcome === 'error'
        ? { state: 'failed', basis: 'The latest reported run failed.', tested: [], remaining: ['Fix the failure and report a new run.'] }
        : status === 'completed'
          ? { state: 'tests_passing', basis: `Reported passing result (${source.origin}); ContextBridge did not run it.`, tested: [`${source.command} — passed${source.total !== null ? ` (${source.passed ?? '?'} of ${source.total})` : ''}`], remaining: ['A recorded result is not independent verification of any module or task by itself.'] }
          : { state: source.outcome === 'skipped' ? 'not_applicable' : 'needs_verification', basis: stale ? 'Result may be stale.' : 'Result is not a pass.', tested: [], remaining: stale ? ['Files changed, or the commit moved, after this run.'] : [] },
      taskId: source.taskId, ai: source.actorProvider && source.actorProvider !== WORKING_TREE_ACTOR ? [{ provider: source.actorProvider, model: source.actorModel }] : [],
      tests: testRefs([source], bundle.changes, head),
      evidence: [{ type: 'test', ref: source.command, detail: `${source.outcome} at ${source.recordedAt.toISOString()}`, origin: source.origin }],
    });
    if (source.taskId && nodes.has(`task:${source.taskId}`)) addEdge(`task:${source.taskId}`, key, 'verified_by', 'derived', 'verified by this check');
    for (const m of moduleNames) {
      if (commandTargets(source.command, m, pkgNameByPath.get(m) ?? null)) addEdge(`module:${m}`, key, 'verified_by', 'derived', 'this run is scoped to the module');
    }
  }

  // ---- 7. Conflicts ----------------------------------------------------------------------------
  for (const c of bundle.conflicts.filter((x) => x.status === 'open' || x.status === 'acknowledged')) {
    const key = `conflict:${c.id}`;
    addNode({
      key, kind: 'conflict', phaseKey: 'phase:work', title: `Conflict: ${c.filePath}`, summary: c.summary, source: 'working_state',
      status: 'blocked', statusBasis: `${c.severity} ${c.kind.replace('_', ' ')} conflict, ${c.status}. Only a person can resolve it.`,
      verification: { state: 'not_applicable', basis: 'Unresolved.' }, files: [c.filePath],
      evidence: [{ type: 'conflict', ref: c.filePath, detail: `${c.severity} / ${c.kind}` }],
    });
    for (const [taskId, files] of taskFiles) if (files.includes(c.filePath)) addEdge(key, `task:${taskId}`, 'blocks', 'derived', 'conflict on a file this task changed');
  }

  // ---- 8. Failures, lessons ----------------------------------------------------------------------
  for (const f of bundle.failures.slice(0, 25)) {
    const key = `failure:${f.id}`;
    const confirmed = f.solutionStatus === 'confirmed';
    addNode({
      key, kind: 'failure', phaseKey: 'phase:knowledge', title: `Failed attempt: ${short(f.failedApproach, 80)}`, summary: `Error: ${short(f.errorMessage, 200)}`, source: 'working_state',
      status: confirmed ? 'completed' : 'needs_verification', statusBasis: confirmed ? 'A fix was confirmed.' : f.workingSolution ? 'A fix was tried but is not confirmed.' : 'No fix is recorded.',
      verification: confirmed ? { state: 'manually_marked', basis: 'Fix confirmed by a person.' } : { state: 'needs_verification', basis: 'Fix not confirmed.' },
      taskId: f.taskId, evidence: [{ type: 'failure', ref: f.id, detail: short(`${f.failedApproach} → ${f.errorMessage}`, 200) }],
    });
    if (nodes.has(`task:${f.taskId}`)) addEdge(key, `task:${f.taskId}`, 'informs', 'derived', 'failed attempt on this task');
  }
  for (const o of bundle.outcomes.filter((x) => x.lessonsLearned).slice(0, 25)) {
    const key = `lesson:${o.id}`;
    addNode({
      key, kind: 'lesson', phaseKey: 'phase:knowledge', title: `Lesson: ${short(o.lessonsLearned ?? '', 80)}`, summary: short(o.lessonsLearned ?? '', 400), source: 'working_state',
      status: 'completed', statusBasis: `Recorded with a ${o.outcome} outcome.`, verification: { state: 'not_applicable', basis: 'A lesson is not verified by tests.' },
      taskId: o.taskId, evidence: [{ type: 'outcome', ref: o.id, detail: `${o.outcome}: ${short(o.summary, 160)}` }],
    });
    if (nodes.has(`task:${o.taskId}`)) addEdge(key, `task:${o.taskId}`, 'informs', 'derived', 'lesson from this task');
  }
  for (const d of (dna?.decisions ?? []).filter((x) => x.status !== 'superseded').slice(0, 25)) {
    addNode({
      key: `decision:${d.id}`, kind: 'decision', phaseKey: 'phase:knowledge', title: d.title, summary: short(d.decision, 400), source: 'derived',
      status: d.status === 'accepted' ? 'completed' : 'pending', statusBasis: `Project decision, ${d.status}.`,
      verification: { state: 'not_applicable', basis: 'A decision is not verified by tests.' },
      evidence: [{ type: 'decision', ref: d.id, detail: short(`${d.context} → ${d.decision}`, 200) }, ...d.sourceRefs.slice(0, 4).map((r) => ({ type: 'file' as const, ref: r.filePath, detail: r.detail }))],
      files: d.sourceRefs.map((r) => r.filePath),
    });
  }

  // ---- 9. AI activity (handoffs and imported sessions) -------------------------------------------
  const aiNodes: DraftNode[] = [];
  for (const p of [...bundle.packages].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, MAX_AI_NODES)) {
    const key = `ai:handoff:${p.id}`;
    const used = p.status === 'delivered_manually' || p.status === 'dispatched';
    const usage = summarizeUsage(bundle.usage.filter((u) => u.handoffId !== null && u.handoffId === p.taskHandoffId));
    aiNodes.push(addNode({
      key, kind: 'ai_activity', phaseKey: 'phase:ai', title: `Handoff v${p.version} → ${p.destination.replace('_', ' ')}`,
      summary: `Prepared handoff${p.sourceProvider ? ` from ${[p.sourceProvider, p.sourceModel].filter(Boolean).join(' / ')}` : ''}.`, source: 'working_state',
      status: used ? 'completed' : p.status === 'superseded' ? 'completed' : 'pending',
      statusBasis: used ? (p.status === 'dispatched' ? 'Dispatched through a provider.' : 'A person reported using it. Not verified.') : p.status === 'superseded' ? 'Superseded by a newer handoff.' : 'Prepared, not reported as used.',
      verification: { state: 'not_applicable', basis: 'Handoffs are not verified by tests.' }, taskId: p.taskId,
      ai: p.sourceProvider ? [{ provider: p.sourceProvider, model: p.sourceModel }] : [], usage,
      evidence: [{ type: 'handoff', ref: p.id, detail: `v${p.version}, ${p.status}` }],
    }));
    if (p.taskId && nodes.has(`task:${p.taskId}`)) addEdge(key, `task:${p.taskId}`, 'informs', 'derived', 'handoff for this task');
  }
  for (const s of [...bundle.sessions].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, MAX_AI_NODES)) {
    const usage = summarizeUsage(bundle.usage.filter((u) => u.sessionId === s.id));
    addNode({
      key: `ai:session:${s.id}`, kind: 'ai_activity', phaseKey: 'phase:ai', title: `AI session: ${short(s.title, 70)}`,
      summary: `Imported transcript from ${s.providerUsed ?? s.platformId}${s.modelUsed ? ` (${s.modelUsed})` : ''}.`, source: 'working_state',
      status: 'completed', statusBasis: 'Transcript imported by a person.', verification: { state: 'not_applicable', basis: 'An imported transcript is not verified.' },
      ai: [{ provider: s.providerUsed ?? s.platformId, model: s.modelUsed }], usage, evidence: [{ type: 'session', ref: s.id, detail: s.platformId }],
    });
  }

  // ---- 10. Phases -------------------------------------------------------------------------------
  const topChildren = new Map<string, DraftNode[]>();
  for (const n of nodes.values()) {
    if (!n.phaseKey) continue;
    const list = topChildren.get(n.phaseKey) ?? [];
    list.push(n);
    topChildren.set(n.phaseKey, list);
  }
  for (const key of WORKFLOW_PHASE_KEYS) {
    const kids = topChildren.get(key);
    if (!kids || kids.length === 0) continue;
    addNode({
      key, kind: 'phase', phaseKey: null, title: PHASE_TITLES[key] ?? key, summary: `${kids.length} item(s) in this phase.`, source: 'derived',
      status: phaseStatus(kids.filter((k) => COUNTED_KINDS.has(k.kind)).map((k) => k.status)), statusBasis: 'Derived from the items in this phase.',
      verification: { state: 'not_applicable', basis: 'Phases summarise their items.' },
    });
    for (const k of kids) addEdge(key, k.key, 'contains', 'derived', 'phase contains item');
  }

  // ---- 11. Dependencies (user-defined + workspace packages) -----------------------------------------
  const declared: Record<string, string[]> = {};
  const origins = new Map<string, 'derived' | 'user'>();
  for (const s of bundle.nodeStates) {
    const owner = nodes.get(s.nodeKey);
    if (!owner) continue;
    for (const dep of s.dependsOn) {
      if (!nodes.has(dep)) {
        gaps.push({ code: 'unresolved_dependency', severity: 'info', message: `"${owner.title}" depends on ${dep}, which no longer exists in the workflow.` });
        continue;
      }
      (declared[s.nodeKey] ??= []).push(dep);
      origins.set(`${dep}->${s.nodeKey}`, 'user');
    }
  }
  const byPackageName = new Map<string, string>();
  const moduleByPath = new Map<string, string>();
  for (const name of moduleLayer.keys()) moduleByPath.set(name, `module:${name}`);
  for (const pkg of bundle.workspacePackages) {
    const key = moduleByPath.get(pkg.path);
    if (key && pkg.name) byPackageName.set(pkg.name, key);
  }
  for (const pkg of bundle.workspacePackages) {
    const key = moduleByPath.get(pkg.path);
    if (!key) continue;
    for (const depName of pkg.internalDeps) {
      const depKey = byPackageName.get(depName);
      if (!depKey || depKey === key) continue;
      (declared[key] ??= []).push(depKey);
      if (!origins.has(`${depKey}->${key}`)) origins.set(`${depKey}->${key}`, 'derived');
    }
  }
  const cycle = findDependencyCycle(declared);
  if (cycle) {
    gaps.push({ code: 'dependency_cycle_ignored', severity: 'warning', message: `A dependency cycle involving ${cycle} was found; all dependency edges were ignored until it is fixed.` });
    for (const k of Object.keys(declared)) delete declared[k];
  }
  for (const [dependent, deps] of Object.entries(declared)) {
    const node = nodes.get(dependent);
    if (!node) continue;
    node.dependsOn = uniq(deps).sort();
    for (const dep of node.dependsOn) {
      const origin = origins.get(`${dep}->${dependent}`) ?? 'derived';
      const workspace = origin === 'derived' && dep.startsWith('module:') && dependent.startsWith('module:');
      addEdge(dep, dependent, workspace ? 'workspace_dependency' : 'depends_on', origin, workspace ? 'imports this workspace package (package.json)' : 'depends on');
    }
  }

  // ---- 12. Finalise: waitingOn, counts, ordering ----------------------------------------------------
  const out: WorkflowNodeDto[] = [];
  const childCounts = new Map<string, number>();
  for (const e of edges.values()) if (e.kind === 'contains') childCounts.set(e.from, (childCounts.get(e.from) ?? 0) + 1);
  for (const n of nodes.values()) {
    const waitingOn = n.dependsOn.filter((d) => nodes.get(d) && nodes.get(d)!.status !== 'completed');
    out.push({ ...n, verification: { ...n.verification, tested: n.verification.tested ?? [], remaining: n.verification.remaining ?? [] }, waitingOn, childCount: childCounts.get(n.key) ?? 0 });
  }
  const phaseRank = (n: WorkflowNodeDto) => (n.kind === 'phase' ? WORKFLOW_PHASE_KEYS.indexOf(n.key as never) : WORKFLOW_PHASE_KEYS.indexOf((n.phaseKey ?? 'phase:work') as never));
  out.sort((a, b) =>
    phaseRank(a) - phaseRank(b) ||
    KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
    a.title.localeCompare(b.title) ||
    a.key.localeCompare(b.key),
  );
  const sortedEdges = [...edges.values()].sort((a, b) => a.id.localeCompare(b.id));

  // ---- 13. Gaps -------------------------------------------------------------------------------------
  if (!repo) {
    gaps.push({ code: 'no_repository_analysis', severity: 'warning', message: 'No repository analysis exists for this project, so modules, API routes, database and tooling could not be derived. Link a repository and run the read-only analysis.' });
  } else if (head && repo.gitInfo.recentCommits[0]?.hash && !(repo.gitInfo.recentCommits[0].hash.startsWith(head) || head.startsWith(repo.gitInfo.recentCommits[0].hash))) {
    gaps.push({ code: 'analysis_out_of_date', severity: 'warning', message: 'The repository analysis was made for an older commit than the current HEAD. Refresh the workflow to re-analyse.' });
  }
  if (!bundle.state.repo.linked) gaps.push({ code: 'repository_not_linked', severity: 'info', message: 'No repository is linked: changed files and the current commit could not be read.' });
  if (bundle.tasks.length === 0) gaps.push({ code: 'no_tasks', severity: 'info', message: 'No tasks are recorded. Add tasks to track implementation work; none were invented.' });
  if (bundle.tests.length === 0) gaps.push({ code: 'no_tests_recorded', severity: 'info', message: 'No test results are recorded, so nothing can be marked verified.' });
  if (bundle.usage.length === 0) gaps.push({ code: 'no_usage_recorded', severity: 'info', message: 'No AI token usage is recorded for this project. Usage is never estimated here.' });
  if (out.length === 0) gaps.push({ code: 'no_evidence', severity: 'warning', message: 'There is no evidence to build a workflow from yet: no repository analysis and no working-state tasks.' });

  // ---- 14. Progress and hash ---------------------------------------------------------------------------
  const counted = out.filter((n) => COUNTED_KINDS.has(n.kind));
  const count = (pred: (n: WorkflowNodeDto) => boolean) => counted.filter(pred).length;
  const completed = count((n) => n.status === 'completed');
  const progress: WorkflowProgressDto = {
    totalNodes: counted.length,
    completed,
    independentlyVerified: count((n) => n.status === 'completed' && n.verification.state === 'independently_verified'),
    testsPassingCompleted: count((n) => n.status === 'completed' && n.verification.state === 'tests_passing'),
    manuallyCompleted: count((n) => n.status === 'completed' && n.verification.state === 'manually_marked'),
    toolReportedCompleted: count((n) => n.status === 'completed' && n.verification.state === 'tool_reported'),
    inProgress: count((n) => n.status === 'in_progress'),
    pending: count((n) => n.status === 'pending'),
    blocked: count((n) => n.status === 'blocked'),
    needsVerification: count((n) => n.status === 'needs_verification'),
    percentComplete: counted.length === 0 ? 0 : Math.round((completed / counted.length) * 100),
    percentIndependentlyVerified: counted.length === 0 ? 0 : Math.round((count((n) => n.status === 'completed' && n.verification.state === 'independently_verified') / counted.length) * 100),
  };

  const providers = uniq(out.flatMap((n) => n.ai.map((a) => a.provider))).sort();
  const contentHash = sha256(canonicalJson({ projectId: bundle.project.id, nodes: out, edges: sortedEdges }));
  return {
    schemaVersion: 1,
    projectId: bundle.project.id,
    projectName: bundle.project.name,
    generatedAt: bundle.generatedAt,
    contentHash,
    basis: {
      repositoryHead: head,
      branch: bundle.state.repo.branch,
      workingStateVersion: bundle.state.version,
      analysisScanId: repo?.scanId ?? null,
      latestSavedVersion: bundle.latestSavedVersion,
    },
    nodes: out,
    edges: sortedEdges,
    progress,
    gaps,
    modules: [...moduleLayer.keys()].sort(),
    providers,
    usage: summarizeUsage(bundle.usage),
  };
}

