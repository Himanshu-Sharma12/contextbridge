import { describe, expect, it } from 'vitest';
import type { PersonalIntelligenceSnapshotDto, ProjectDnaSnapshotDto, WorkflowGraphDto } from '@contextbridge/shared-types';
import {
  type BundleItem,
  type BundleTest,
  type BundleUsage,
  type WorkflowBundle,
  assessVerification,
  buildWorkflowGraph,
  commandTargets,
  findDependencyCycle,
  summarizeUsage,
} from '../src/modules/workflow/workflow-builder';
import { parseWorkspacePackages } from '../src/modules/workflow/workflow-data.service';
import { diffWorkflowGraphs } from '../src/modules/workflow/workflow-diff';
import {
  type ExportContext,
  EXPORT_FILE_NAMES,
  renderExportFile,
  renderPersonalCodingDna,
  renderTokenUsageJson,
  renderTokenUsageMarkdown,
  renderWorkflowJson,
  renderWorkflowMarkdown,
} from '../src/modules/workflow/workflow-export-render';

const T0 = new Date('2026-12-02T09:00:00.000Z');
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function dnaOf(opts: {
  backend?: string[]; frontend?: string[]; shared?: string[]; routes?: Array<{ method: string; path: string; filePath: string }>;
  db?: { engines?: string[]; orms?: string[]; tables?: string[]; migrations?: number }; tests?: string[]; ci?: string[]; findings?: number;
  decisions?: Array<{ id: string; title: string; status: 'accepted' | 'proposed' | 'superseded' }>; components?: string[]; head?: string;
} = {}): ProjectDnaSnapshotDto {
  const hasRepo = Boolean(opts.backend || opts.frontend || opts.shared || opts.routes || opts.db || opts.tests || opts.ci);
  return {
    projectId: 'p', latestScan: null,
    technologyProfile: { id: 't', projectId: 'p', scanId: 's', languages: ['TypeScript'], frameworks: [], databases: [], dependencies: [], evidenceRefs: [], updatedAt: T0.toISOString() },
    architecture: { id: 'a', projectId: 'p', scanId: 's', summary: 'A sample project.', components: opts.components ?? [], conventions: ['Strict TypeScript'], evidenceRefs: [{ filePath: 'README.md', detail: 'Documented sections: Overview' }], updatedAt: T0.toISOString() },
    repositoryIntelligence: hasRepo ? {
      id: 'r', projectId: 'p', scanId: 'scan-1',
      gitInfo: { isGitRepo: true, currentBranch: 'main', branches: ['main'], remotes: [], recentCommits: opts.head ? [{ hash: opts.head, author: 'a', date: '', subject: 's' }] : [] },
      classification: { primaryType: 'full-stack', tags: ['typescript'], confidence: 0.9, reasons: ['Has frontend and backend modules'] },
      architectureLayers: { frontendModules: opts.frontend ?? [], backendModules: opts.backend ?? [], sharedModules: opts.shared ?? [] },
      apiRoutes: (opts.routes ?? []).map((r) => ({ ...r, framework: 'NestJS', confidence: 0.9 })),
      databaseInfo: { engines: opts.db?.engines ?? [], orms: opts.db?.orms ?? [], tablesOrModels: opts.db?.tables ?? [], migrationFilesCount: opts.db?.migrations ?? 0, evidenceRefs: [] },
      toolingAndCi: { testFiles: opts.tests ?? [], scripts: ['test'], buildTools: ['TypeScript (tsc)'], ciWorkflows: (opts.ci ?? []).map((f) => ({ filePath: f, name: 'CI' })) },
      securityFindings: Array.from({ length: opts.findings ?? 0 }, (_, i) => ({ category: 'potential_issue' as const, severity: 'medium' as const, title: `Finding ${i}`, detail: 'd', filePath: 'apps/api/src/x.ts' })),
      incrementalStats: { totalFiles: 1, reusedUnchangedFiles: 0, newlyAnalyzedFiles: 1 },
      evidenceRefs: [{ filePath: 'apps/api/src/main.ts', detail: 'Entry point' }], updatedAt: T0.toISOString(),
    } : null,
    decisions: (opts.decisions ?? []).map((d) => ({ id: d.id, projectId: 'p', title: d.title, context: 'ctx', decision: 'we chose it', consequences: null, status: d.status, verificationStatus: 'verified' as const, sourceRefs: [], createdAt: T0.toISOString(), updatedAt: T0.toISOString() })),
    scans: [],
  };
}

function bundleOf(o: Partial<WorkflowBundle> = {}): WorkflowBundle {
  return {
    project: { id: 'proj-1', name: 'Sample Shop' }, generatedAt: T0.toISOString(), dna: null, workspacePackages: [],
    state: { version: 1, nextAction: null, activeTaskId: null, repo: { linked: false, status: 'not_linked', head: null, branch: null, dirty: null } },
    tasks: [], items: [], tests: [], changes: [], conflicts: [], failures: [], outcomes: [], packages: [], sessions: [], taskHandoffs: [], usage: [], documents: [], nodeStates: [], latestSavedVersion: null,
    ...o,
  };
}

const task = (n: number, status = 'in_progress', title = `Task ${n}`) => ({ id: ID(n), title, objective: `Objective of ${title}`, status, createdAt: at(0), updatedAt: at(0) });
const item = (n: number, taskN: number | null, o: Partial<BundleItem> = {}): BundleItem => ({
  id: ID(100 + n), taskId: taskN === null ? null : ID(taskN), parentItemId: null, kind: 'subtask', title: `Item ${n}`, detail: null, status: 'pending',
  origin: 'manual', actorProvider: null, actorModel: null, createdAt: at(1), completedAt: null, ...o,
});
const test = (n: number, o: Partial<BundleTest> = {}): BundleTest => ({
  id: ID(200 + n), taskId: null, command: 'pnpm test', outcome: 'passed', total: 10, passed: 10, failed: 0, summary: null, origin: 'automatic',
  actorProvider: 'codex', actorModel: 'gpt-x', commitSha: null, recordedAt: at(10), ...o,
});
const usage = (o: Partial<BundleUsage> = {}): BundleUsage => ({ sessionId: null, handoffId: null, provider: 'ollama', model: 'llama3.2:1b', measurementSource: 'tokenizer_estimate', inputTokens: 100, outputTokens: 50, estimatedCostUsd: null, ...o });
const node = (g: WorkflowGraphDto, key: string) => g.nodes.find((n) => n.key === key)!;
const byKind = (g: WorkflowGraphDto, kind: string) => g.nodes.filter((n) => n.kind === kind);

// --- fixtures for the strict verification rules ---
const HEAD = 'abc1234def5678';
const repoState = (o: Partial<WorkflowBundle['state']['repo']> = {}): WorkflowBundle['state'] => ({ version: 1, nextAction: null, activeTaskId: null, repo: { linked: true, status: 'refreshed', head: HEAD, branch: 'main', dirty: false, ...o } });
const API_PKG = [{ path: 'apps/api', name: '@shop/api', internalDeps: [] as string[] }];
/** A run that meets EVERY condition for independent verification of module apps/api. */
const scopedRun = (n: number, o: Partial<BundleTest> = {}): BundleTest => test(n, { command: 'pnpm --filter @shop/api test', commitSha: HEAD, total: 10, passed: 10, origin: 'automatic', ...o });
const verifiedBundle = (o: Partial<WorkflowBundle> = {}): WorkflowBundle => bundleOf({
  dna: dnaOf({ backend: ['apps/api'], tests: ['apps/api/test/a.test.ts'], head: HEAD }), workspacePackages: API_PKG, state: repoState(), tests: [scopedRun(1)], ...o,
});
const completedMark = (key: string) => [{ nodeKey: key, manualStatus: 'completed' as const, note: null, dependsOn: [], phaseKey: null, taskId: null }];
const change = (path: string, minutes: number, taskId: string | null = null) => ({ path, changeType: 'modified', taskId, origin: 'manual' as const, actorProvider: null, actorModel: null, occurredAt: at(minutes) });

describe('workflow builder: nothing is invented', () => {
  it('builds an empty workflow with honest gaps when there is no evidence', () => {
    const g = buildWorkflowGraph(bundleOf());
    expect(g.nodes).toEqual([]);
    expect(g.edges).toEqual([]);
    expect(g.progress.totalNodes).toBe(0);
    expect(g.gaps.map((x) => x.code)).toEqual(expect.arrayContaining(['no_evidence', 'no_repository_analysis', 'repository_not_linked', 'no_tasks', 'no_tests_recorded', 'no_usage_recorded']));
  });

  it('derives modules, routes, database, CI and security ONLY from repository analysis', () => {
    const g = buildWorkflowGraph(bundleOf({
      dna: dnaOf({
        backend: ['apps/api'], frontend: ['apps/web'], shared: ['packages/shared-types'],
        routes: [{ method: 'GET', path: '/users', filePath: 'apps/api/src/users.ts' }, { method: 'POST', path: '/users', filePath: 'apps/api/src/users.ts' }],
        db: { engines: ['PostgreSQL'], orms: ['Drizzle ORM'], tables: ['users', 'orders'], migrations: 4 }, ci: ['.github/workflows/ci.yml'], findings: 2,
      }),
    }));
    expect(byKind(g, 'module').map((n) => n.title).sort()).toEqual(['apps/api', 'apps/web', 'packages/shared-types']);
    expect(node(g, 'module:apps/api').phaseKey).toBe('phase:backend');
    expect(node(g, 'module:apps/web').phaseKey).toBe('phase:frontend');
    expect(node(g, 'api:routes')).toMatchObject({ title: 'API routes (2)', kind: 'api' });
    expect(node(g, 'api:routes').evidence.map((e) => e.ref)).toEqual(['GET /users', 'POST /users']);
    expect(node(g, 'db:schema').evidence.map((e) => e.ref)).toEqual(expect.arrayContaining(['PostgreSQL', 'users', 'orders']));
    expect(node(g, 'db:migrations').title).toMatch(/4 files/);
    expect(node(g, 'integration:ci').files).toEqual(['.github/workflows/ci.yml']);
    expect(node(g, 'verification:security').title).toMatch(/2 potential issues/);
    // phases exist only where there are items
    expect(byKind(g, 'phase').map((n) => n.key)).toEqual(['phase:setup', 'phase:backend', 'phase:frontend', 'phase:database', 'phase:integrations', 'phase:verification']);
  });

  it('creates no API, database or CI nodes when analysis found none', () => {
    const g = buildWorkflowGraph(bundleOf({ dna: dnaOf({ backend: ['apps/api'] }) }));
    expect(g.nodes.map((n) => n.key)).toEqual(expect.not.arrayContaining(['api:routes', 'db:schema', 'db:migrations', 'integration:ci', 'verification:security']));
  });

  it('never marks detected code as completed without verification (completed work is never invented)', () => {
    const g = buildWorkflowGraph(bundleOf({ dna: dnaOf({ backend: ['apps/api'], frontend: ['apps/web'], routes: [{ method: 'GET', path: '/a', filePath: 'apps/api/a.ts' }], db: { engines: ['PostgreSQL'], migrations: 2 }, ci: ['ci.yml'] }) }));
    const implementation = g.nodes.filter((n) => ['module', 'api', 'database', 'integration'].includes(n.kind));
    expect(implementation.length).toBeGreaterThan(0);
    for (const n of implementation) {
      expect(n.status, n.key).toBe('needs_verification');
      expect(n.verification.state).toBe('detected');
      expect(n.statusBasis).toMatch(/Detected|detected/);
    }
    expect(g.progress.completed).toBe(0);
    expect(g.progress.percentComplete).toBe(0);
  });

  it('works from working state alone when there is no repository analysis, and says so', () => {
    const g = buildWorkflowGraph(bundleOf({ tasks: [task(1, 'in_progress', 'Add login')] }));
    expect(byKind(g, 'task')).toHaveLength(1);
    expect(byKind(g, 'module')).toHaveLength(0);
    expect(g.gaps.map((x) => x.code)).toContain('no_repository_analysis');
  });

  it('flags an analysis that belongs to an older commit', () => {
    const g = buildWorkflowGraph(bundleOf({
      dna: dnaOf({ backend: ['apps/api'], head: 'aaaaaaa' }),
      state: { version: 1, nextAction: null, activeTaskId: null, repo: { linked: true, status: 'refreshed', head: 'bbbbbbb1234', branch: 'main', dirty: false } },
    }));
    expect(g.gaps.map((x) => x.code)).toContain('analysis_out_of_date');
  });
});

describe('workflow builder: verification accuracy (detected / manual / tests passing / independent / needs verification / failed)', () => {
  const apiNode = (g: WorkflowGraphDto) => node(g, 'module:apps/api');
  const dnaWithTests = dnaOf({ backend: ['apps/api'], tests: ['apps/api/test/a.test.ts'], head: HEAD });

  it('test files existing is NEVER enough: with no recorded run the module is only detected', () => {
    const g = buildWorkflowGraph(verifiedBundle({ tests: [] }));
    expect(apiNode(g)).toMatchObject({ status: 'needs_verification', verification: { state: 'detected', tested: [] } });
    expect(apiNode(g).verification.remaining).toEqual(expect.arrayContaining([expect.stringMatching(/No test run is recorded/)]));
    expect(g.progress.independentlyVerified).toBe(0);
  });

  it('a passing PROJECT-WIDE run is only "tests passing", not independent verification of the module', () => {
    const g = buildWorkflowGraph(verifiedBundle({ tests: [test(1, { command: 'pnpm test', commitSha: HEAD })] }));
    const n = apiNode(g);
    expect(n).toMatchObject({ status: 'needs_verification', verification: { state: 'tests_passing' } });
    expect(n.verification.tested[0]).toMatch(/pnpm test .*\[project-wide\]/);
    expect(n.verification.remaining.join(' ')).toMatch(/No recorded run is scoped to module apps\/api/);
    expect(g.progress).toMatchObject({ independentlyVerified: 0 });
  });

  it('a module with NO test files does not inherit "tests passing" from a project-wide run', () => {
    const g = buildWorkflowGraph(verifiedBundle({ dna: dnaOf({ backend: ['apps/api'], tests: ['apps/web/test/x.test.ts'], head: HEAD }), tests: [test(1, { command: 'pnpm test', commitSha: HEAD })] }));
    expect(apiNode(g)).toMatchObject({ status: 'needs_verification', verification: { state: 'detected', tested: [] } });
    expect(apiNode(g).verification.remaining.join(' ')).toMatch(/No test files were found for module apps\/api/);
  });

  it('a scoped, tool-reported, commit-bound passing run on a clean tree IS independently verified, and says what was tested', () => {
    const g = buildWorkflowGraph(verifiedBundle());
    const n = apiNode(g);
    expect(n).toMatchObject({ status: 'completed', verification: { state: 'independently_verified', remaining: [] } });
    expect(n.verification.tested).toEqual([expect.stringContaining('pnpm --filter @shop/api test — passed (10 of 10)')]);
    expect(n.verification.tested[0]).toContain('by a tool');
    expect(n.verification.tested[0]).toContain('commit abc1234');
    expect(g.progress).toMatchObject({ completed: 1, independentlyVerified: 1, testsPassingCompleted: 0, manuallyCompleted: 0 });
    expect(g.progress.percentIndependentlyVerified).toBeGreaterThan(0);
    expect(g.progress.percentIndependentlyVerified).toBeLessThan(100); // the detected build tooling is not verified
    expect(g.edges.some((e) => e.kind === 'verified_by' && e.from === 'module:apps/api')).toBe(true);
  });

  it.each([
    ['the result was typed by hand', { tests: [scopedRun(1, { origin: 'manual' })] }, /entered by hand/],
    ['the run is not tied to a commit', { tests: [scopedRun(1, { commitSha: null })] }, /not tied to a commit/],
    ['the run did not report how many tests executed', { tests: [scopedRun(1, { total: null, passed: null })] }, /did not report how many tests/],
    ['the run executed zero tests', { tests: [scopedRun(1, { total: 0, passed: 0 })] }, /did not report how many tests/],
    ['the working tree has uncommitted changes', { state: repoState({ dirty: true }) }, /uncommitted changes/],
    ['working-tree cleanliness is unknown', { state: repoState({ dirty: null }) }, /cleanliness is unknown/],
    ['the current commit is unknown', { state: repoState({ head: null }) }, /commit is unknown/],
    ['a project-wide run is failing', { tests: [scopedRun(1), test(2, { command: 'pnpm lint', outcome: 'failed', commitSha: HEAD })] }, /project-wide run is currently failing/],
    ['the module has no test files', { dna: dnaOf({ backend: ['apps/api'], tests: ['apps/web/test/x.test.ts'], head: HEAD }) }, /No test files were found/],
  ] as const)('is NOT independent when %s', (_name, override, reason) => {
    const g = buildWorkflowGraph(verifiedBundle(override as Partial<WorkflowBundle>));
    const n = apiNode(g);
    expect(n.verification.state).not.toBe('independently_verified');
    expect(n.status).toBe('needs_verification');
    expect(n.verification.remaining.join(' ')).toMatch(reason);
    expect(g.progress.independentlyVerified).toBe(0);
  });

  it('only a run that NAMES the module (directory or workspace package) is scoped to it', () => {
    expect(commandTargets('pnpm --filter @shop/api test', 'apps/api', '@shop/api')).toBe(true);
    expect(commandTargets('cd apps/api && vitest run', 'apps/api', null)).toBe(true);
    expect(commandTargets('vitest run apps/api/test/users.test.ts', 'apps/api', null)).toBe(true);
    expect(commandTargets('pnpm -F @shop/api test', 'apps/api', '@shop/api')).toBe(true);
    expect(commandTargets('pnpm test', 'apps/api', '@shop/api')).toBe(false);
    expect(commandTargets('vitest run apps/api-gateway', 'apps/api', null)).toBe(false);
    expect(commandTargets('pnpm --filter @shop/apix test', 'apps/api', '@shop/api')).toBe(false);
    expect(commandTargets('npm test', '.', null)).toBe(false);
  });

  describe('a failing or stale result can never leave an old verified state in place', () => {
    it('a FAILING scoped run makes the module "failed" and revokes completion', () => {
      const g = buildWorkflowGraph(verifiedBundle({ tests: [scopedRun(1, { recordedAt: at(5) }), scopedRun(2, { outcome: 'failed', passed: 8, failed: 2, recordedAt: at(20) })] }));
      expect(apiNode(g)).toMatchObject({ status: 'needs_verification', verification: { state: 'failed', tested: [] } });
      expect(apiNode(g).verification.remaining[0]).toMatch(/^Failing: pnpm --filter @shop\/api test — failed/);
      expect(g.progress.independentlyVerified).toBe(0);
    });

    it('a file change under the module AFTER the run makes it stale, so it is no longer verified', () => {
      const fresh = buildWorkflowGraph(verifiedBundle({ tests: [scopedRun(1, { recordedAt: at(10) })] }));
      expect(apiNode(fresh).verification.state).toBe('independently_verified');
      const stale = buildWorkflowGraph(verifiedBundle({ tests: [scopedRun(1, { recordedAt: at(10) })], changes: [change('apps/api/src/users.ts', 20)] }));
      expect(apiNode(stale)).toMatchObject({ status: 'needs_verification', verification: { state: 'needs_verification' } });
      expect(apiNode(stale).verification.remaining.join(' ')).toMatch(/possibly stale/);
    });

    it('a change in ANOTHER module does not stale this one', () => {
      const g = buildWorkflowGraph(verifiedBundle({ tests: [scopedRun(1, { recordedAt: at(10) })], changes: [change('apps/web/src/App.tsx', 20)] }));
      expect(apiNode(g).verification.state).toBe('independently_verified');
    });

    it('a run recorded for an OLDER commit is stale once HEAD moves', () => {
      const g = buildWorkflowGraph(verifiedBundle({ tests: [scopedRun(1, { commitSha: 'aaaaaaa1111111' })] }));
      expect(apiNode(g)).toMatchObject({ status: 'needs_verification', verification: { state: 'needs_verification' } });
    });

    it('is recomputed from evidence: verified -> failing -> fixed, with the diff reporting lost verification', () => {
      const before = buildWorkflowGraph(verifiedBundle());
      const failing = buildWorkflowGraph(verifiedBundle({ tests: [scopedRun(1, { recordedAt: at(10) }), scopedRun(2, { outcome: 'failed', passed: 9, failed: 1, recordedAt: at(30) })] }));
      const labels = { from: { label: 'v1', version: 1 }, to: { label: 'Candidate', version: null } };
      const d = diffWorkflowGraphs(before, failing, labels);
      expect(d.lostVerification.map((c) => c.title)).toEqual(['apps/api']);
      expect(d.lostVerification[0]).toMatchObject({ verificationFrom: 'independently_verified', verificationTo: 'failed' });
      expect(d.summary).toMatch(/1 lost independent verification/);
      const fixed = buildWorkflowGraph(verifiedBundle({ tests: [scopedRun(1, { recordedAt: at(10) }), scopedRun(2, { outcome: 'failed', recordedAt: at(30) }), scopedRun(3, { recordedAt: at(40) })] }));
      expect(apiNode(fixed).verification.state).toBe('independently_verified');
    });

    it('a failing PROJECT-WIDE run with no scoped run cannot leave a module looking verified', () => {
      const g = buildWorkflowGraph(verifiedBundle({ tests: [test(1, { command: 'pnpm test', outcome: 'failed', commitSha: HEAD })] }));
      expect(apiNode(g)).toMatchObject({ status: 'needs_verification', verification: { state: 'needs_verification' } });
      expect(apiNode(g).verification.remaining.join(' ')).toMatch(/Failing: pnpm test/);
    });
  });

  describe('manual completion is its own, weaker state', () => {
    it('a detected module marked completed by a person is "manually completed", NOT verified', () => {
      const g = buildWorkflowGraph(bundleOf({ dna: dnaWithTests, nodeStates: [{ nodeKey: 'module:apps/api', manualStatus: 'completed', note: 'Reviewed by me', dependsOn: [], phaseKey: null, taskId: null }] }));
      expect(apiNode(g)).toMatchObject({ status: 'completed', manualStatus: 'completed', note: 'Reviewed by me', verification: { state: 'manually_marked' } });
      expect(g.progress).toMatchObject({ completed: 1, manuallyCompleted: 1, independentlyVerified: 0 });
    });

    it('is upgraded to independently verified only when ALL conditions hold', () => {
      const g = buildWorkflowGraph(verifiedBundle({ nodeStates: completedMark('module:apps/api') }));
      expect(apiNode(g)).toMatchObject({ status: 'completed', manualStatus: 'completed', verification: { state: 'independently_verified' } });
    });

    it('with only a project-wide passing run it is "tests passing" (completed), still not independent', () => {
      const g = buildWorkflowGraph(verifiedBundle({ tests: [test(1, { command: 'pnpm test', commitSha: HEAD })], nodeStates: completedMark('module:apps/api') }));
      expect(apiNode(g)).toMatchObject({ status: 'completed', verification: { state: 'tests_passing' } });
      expect(g.progress).toMatchObject({ testsPassingCompleted: 1, independentlyVerified: 0 });
    });

    it('with a stale scoped run it stays manually completed and says why', () => {
      const g = buildWorkflowGraph(verifiedBundle({ tests: [scopedRun(1, { recordedAt: at(5) })], changes: [change('apps/api/x.ts', 30)], nodeStates: completedMark('module:apps/api') }));
      expect(apiNode(g)).toMatchObject({ status: 'completed', verification: { state: 'manually_marked' } });
      expect(apiNode(g).verification.remaining.join(' ')).toMatch(/stale/);
    });

    it('does not silently accept a manual completion that a failing run contradicts', () => {
      const g = buildWorkflowGraph(verifiedBundle({ tests: [scopedRun(1, { outcome: 'failed' })], nodeStates: completedMark('module:apps/api') }));
      const n = apiNode(g);
      expect(n).toMatchObject({ status: 'needs_verification', manualStatus: 'completed', verification: { state: 'failed' } });
      expect(n.statusBasis).toMatch(/failing/);
    });

    it.each([['blocked'], ['in_progress'], ['pending']] as const)('honours a manual %s status on a derived node', (st) => {
      const g = buildWorkflowGraph(bundleOf({ dna: dnaWithTests, nodeStates: [{ nodeKey: 'module:apps/api', manualStatus: st, note: null, dependsOn: [], phaseKey: null, taskId: null }] }));
      expect(apiNode(g).status).toBe(st);
    });
  });

  it('API routes are only as verified as the weakest module that contains them', () => {
    const dna = dnaOf({ backend: ['apps/api'], tests: ['apps/api/test/a.test.ts'], routes: [{ method: 'GET', path: '/x', filePath: 'apps/api/src/x.ts' }], head: HEAD });
    const ok = buildWorkflowGraph(verifiedBundle({ dna }));
    expect(node(ok, 'api:routes')).toMatchObject({ status: 'completed', verification: { state: 'independently_verified' } });
    const wide = buildWorkflowGraph(verifiedBundle({ dna, tests: [test(1, { command: 'pnpm test', commitSha: HEAD })] }));
    expect(node(wide, 'api:routes')).toMatchObject({ status: 'needs_verification', verification: { state: 'tests_passing' } });
    const failing = buildWorkflowGraph(verifiedBundle({ dna, tests: [scopedRun(1, { outcome: 'failed' })] }));
    expect(node(failing, 'api:routes').verification.state).toBe('failed');
  });

  it('assessVerification is pure: the same inputs give the same answer', () => {
    const input = { runs: [scopedRun(1)], scoped: () => true, hasTestFiles: true, noun: 'x', changes: [], head: HEAD, dirty: false as boolean | null };
    expect(assessVerification(input)).toEqual(assessVerification(input));
    expect(assessVerification({ ...input, runs: [] }).state).toBe('detected');
  });
});

describe('workflow builder: tasks, subtasks and blockers (Step 4 working state)', () => {
  const status = (g: WorkflowGraphDto, n = 1) => node(g, `task:${ID(n)}`);

  it.each([
    ['pending when nothing is recorded', { tasks: [task(1, 'open')] }, 'pending'],
    ['in progress when marked so', { tasks: [task(1, 'in_progress')] }, 'in_progress'],
    ['blocked when marked blocked', { tasks: [task(1, 'blocked')] }, 'blocked'],
    ['blocked when failed', { tasks: [task(1, 'failed')] }, 'blocked'],
    ['blocked by an unresolved blocker item', { tasks: [task(1, 'in_progress')], items: [item(1, 1, { kind: 'blocker', status: 'blocked' })] }, 'blocked'],
    ['in progress once work is recorded on an open task', { tasks: [task(1, 'open')], items: [item(1, 1, { status: 'in_progress' })] }, 'in_progress'],
  ])('is %s', (_name, o, expected) => {
    expect(status(buildWorkflowGraph(bundleOf(o as Partial<WorkflowBundle>))).status).toBe(expected);
  });

  it('shows a manually completed task as completed but manually marked', () => {
    const t = status(buildWorkflowGraph(bundleOf({ tasks: [task(1, 'completed')] })));
    expect(t).toMatchObject({ status: 'completed', verification: { state: 'manually_marked' } });
  });

  it('shows a completed task as INDEPENDENTLY verified only with a task-linked, tool-reported, commit-bound passing run and recorded changes', () => {
    const base = { tasks: [task(1, 'completed')], state: repoState(), changes: [change('apps/api/src/a.ts', 2, ID(1))] };
    const g = buildWorkflowGraph(bundleOf({ ...base, tests: [test(1, { taskId: ID(1), commitSha: HEAD })] }));
    expect(status(g)).toMatchObject({ status: 'completed', verification: { state: 'independently_verified', remaining: [] } });
    expect(g.progress).toMatchObject({ independentlyVerified: 1, manuallyCompleted: 0 });
    // each missing condition downgrades it
    const noCommit = buildWorkflowGraph(bundleOf({ ...base, tests: [test(1, { taskId: ID(1) })] }));
    expect(status(noCommit)).toMatchObject({ status: 'completed', verification: { state: 'tests_passing' } });
    const noChanges = buildWorkflowGraph(bundleOf({ ...base, changes: [], tests: [test(1, { taskId: ID(1), commitSha: HEAD })] }));
    expect(status(noChanges).verification.state).toBe('tests_passing');
    expect(status(noChanges).verification.remaining.join(' ')).toMatch(/No file changes are recorded/);
    const projectWide = buildWorkflowGraph(bundleOf({ ...base, tests: [test(1, { taskId: null, commitSha: HEAD })] }));
    expect(status(projectWide)).toMatchObject({ status: 'completed', verification: { state: 'tests_passing' } });
    const dirty = buildWorkflowGraph(bundleOf({ ...base, state: repoState({ dirty: true }), tests: [test(1, { taskId: ID(1), commitSha: HEAD })] }));
    expect(status(dirty).verification.state).toBe('tests_passing');
  });

  it('flags a completed task whose latest result fails', () => {
    const t = status(buildWorkflowGraph(bundleOf({ tasks: [task(1, 'completed')], tests: [test(1, { taskId: ID(1), outcome: 'failed' })] })));
    expect(t.status).toBe('needs_verification');
    expect(t.statusBasis).toMatch(/failing/);
  });

  it('keeps a manually completed task completed (manual) when its tests are possibly stale', () => {
    const g = buildWorkflowGraph(bundleOf({
      tasks: [task(1, 'completed')], tests: [test(1, { taskId: ID(1), recordedAt: at(5) })],
      changes: [{ path: 'a.ts', changeType: 'modified', taskId: ID(1), origin: 'manual', actorProvider: null, actorModel: null, occurredAt: at(30) }],
    }));
    expect(status(g)).toMatchObject({ status: 'completed', verification: { state: 'manually_marked' } });
    expect(status(g).statusBasis).toMatch(/stale/);
  });

  it('suggests verification (not completion) when all subtasks are done but the task is not marked', () => {
    const g = buildWorkflowGraph(bundleOf({ tasks: [task(1, 'in_progress')], items: [item(1, 1, { status: 'completed' }), item(2, 1, { status: 'completed' })], tests: [test(1, { taskId: ID(1) })] }));
    expect(status(g).status).toBe('needs_verification');
    expect(status(g).statusBasis).toMatch(/not marked complete/);
  });

  it('distinguishes tool-reported from manually marked subtasks', () => {
    const g = buildWorkflowGraph(bundleOf({ tasks: [task(1)], items: [item(1, 1, { status: 'completed', origin: 'automatic', actorProvider: 'codex' }), item(2, 1, { status: 'completed', origin: 'manual' })] }));
    expect(node(g, `item:${ID(101)}`).verification.state).toBe('tool_reported');
    expect(node(g, `item:${ID(102)}`).verification.state).toBe('manually_marked');
    expect(g.progress).toMatchObject({ toolReportedCompleted: 1, manuallyCompleted: 1, independentlyVerified: 0 });
  });

  it('connects tasks to subtasks (contains), blockers (blocks) and checks (verified_by)', () => {
    const g = buildWorkflowGraph(bundleOf({ tasks: [task(1)], items: [item(1, 1), item(2, 1, { kind: 'blocker', status: 'blocked' })], tests: [test(1, { taskId: ID(1) })] }));
    const has = (kind: string, from: string, to: string) => g.edges.some((e) => e.kind === kind && e.from === from && e.to === to);
    expect(has('contains', `task:${ID(1)}`, `item:${ID(101)}`)).toBe(true);
    expect(has('blocks', `item:${ID(102)}`, `task:${ID(1)}`)).toBe(true);
    expect(g.edges.some((e) => e.kind === 'verified_by' && e.from === `task:${ID(1)}`)).toBe(true);
    expect(node(g, `item:${ID(102)}`)).toMatchObject({ kind: 'blocker', status: 'blocked' });
  });

  it('places a task under the module whose files it changed, and honours an explicit phase', () => {
    const base = { dna: dnaOf({ backend: ['apps/api'] }), tasks: [task(1)], changes: [{ path: 'apps/api/src/a.ts', changeType: 'modified', taskId: ID(1), origin: 'manual' as const, actorProvider: null, actorModel: null, occurredAt: at(2) }] };
    expect(node(buildWorkflowGraph(bundleOf(base)), `task:${ID(1)}`)).toMatchObject({ phaseKey: 'phase:backend', module: 'apps/api' });
    const moved = buildWorkflowGraph(bundleOf({ ...base, nodeStates: [{ nodeKey: `task:${ID(1)}`, manualStatus: null, note: null, dependsOn: [], phaseKey: 'phase:frontend', taskId: ID(1) }] }));
    expect(node(moved, `task:${ID(1)}`).phaseKey).toBe('phase:frontend');
    expect(node(buildWorkflowGraph(bundleOf({ tasks: [task(1)] })), `task:${ID(1)}`).phaseKey).toBe('phase:work');
  });

  it('suggests a next action for open work, labelled as inferred, and none for completed work', () => {
    const g = buildWorkflowGraph(bundleOf({ tasks: [task(1), task(2, 'completed')], items: [item(1, 1, { status: 'in_progress', title: 'Wire the guard' })] }));
    expect(status(g).nextAction).toMatchObject({ origin: 'inferred' });
    expect(status(g).nextAction?.text).toMatch(/Wire the guard/);
    expect(status(g, 2).nextAction).toBeNull();
  });

  it('turns conflicts into blockers linked to the tasks that changed the file', () => {
    const g = buildWorkflowGraph(bundleOf({
      tasks: [task(1)], changes: [{ path: 'src/a.ts', changeType: 'modified', taskId: ID(1), origin: 'manual', actorProvider: null, actorModel: null, occurredAt: at(2) }],
      conflicts: [{ id: 'c1', filePath: 'src/a.ts', kind: 'divergent_edits', severity: 'confirmed', summary: 'both edited', status: 'open' }],
    }));
    expect(node(g, 'conflict:c1')).toMatchObject({ kind: 'conflict', status: 'blocked' });
    expect(g.edges.some((e) => e.kind === 'blocks' && e.from === 'conflict:c1' && e.to === `task:${ID(1)}`)).toBe(true);
  });

  it('turns failures and lessons into knowledge nodes linked to their task', () => {
    const g = buildWorkflowGraph(bundleOf({
      tasks: [task(1)],
      failures: [{ id: 'f1', taskId: ID(1), failedApproach: 'Retry loop', errorMessage: 'Timeout', workingSolution: 'Raise timeout', solutionStatus: 'unverified' }],
      outcomes: [{ id: 'o1', taskId: ID(1), outcome: 'partial', summary: 'half done', lessonsLearned: 'Always set timeouts', createdAt: at(3) }],
    }));
    expect(node(g, 'failure:f1')).toMatchObject({ kind: 'failure', status: 'needs_verification' });
    expect(node(g, 'lesson:o1')).toMatchObject({ kind: 'lesson', status: 'completed', verification: { state: 'not_applicable' } });
    expect(node(g, 'failure:f1').phaseKey).toBe('phase:knowledge');
  });

  it('includes accepted decisions and skips superseded ones', () => {
    const g = buildWorkflowGraph(bundleOf({ dna: dnaOf({ decisions: [{ id: 'd1', title: 'Use Postgres', status: 'accepted' }, { id: 'd2', title: 'Old choice', status: 'superseded' }, { id: 'd3', title: 'Maybe Redis', status: 'proposed' }] }) }));
    expect(byKind(g, 'decision').map((n) => `${n.title}:${n.status}`).sort()).toEqual(['Maybe Redis:pending', 'Use Postgres:completed']);
  });
});

describe('workflow builder: verification nodes', () => {
  it('creates one node per command from the latest result, with honest status', () => {
    const g = buildWorkflowGraph(bundleOf({ tests: [test(1, { command: 'pnpm test', outcome: 'failed', recordedAt: at(5) }), test(2, { command: 'pnpm test', outcome: 'passed', recordedAt: at(50) }), test(3, { command: 'pnpm lint', outcome: 'failed', recordedAt: at(6) }), test(4, { command: 'pnpm e2e', outcome: 'skipped', recordedAt: at(7) })] }));
    const nodes = byKind(g, 'verification');
    expect(nodes.map((n) => `${n.title}:${n.status}`).sort()).toEqual(['pnpm e2e:pending', 'pnpm lint:blocked', 'pnpm test:completed']);
    expect(nodes.find((n) => n.title === 'pnpm test')?.verification.basis).toMatch(/ContextBridge did not run it/);
  });

  it('marks a passing run as needing verification when files changed after it', () => {
    const g = buildWorkflowGraph(bundleOf({ tests: [test(1, { recordedAt: at(5) })], changes: [{ path: 'a.ts', changeType: 'modified', taskId: null, origin: 'manual', actorProvider: null, actorModel: null, occurredAt: at(9) }] }));
    expect(byKind(g, 'verification')[0]).toMatchObject({ status: 'needs_verification' });
  });
});

describe('workflow builder: dependencies', () => {
  const two = { tasks: [task(1, 'in_progress', 'Schema'), task(2, 'open', 'API')] };
  const dep = (from: number, to: number) => ({ nodeKey: `task:${ID(to)}`, manualStatus: null, note: null, dependsOn: [`task:${ID(from)}`], phaseKey: null, taskId: ID(to) });

  it('records user-defined dependencies as edges and computes what each node is waiting on', () => {
    const g = buildWorkflowGraph(bundleOf({ ...two, nodeStates: [dep(1, 2)] }));
    const api = node(g, `task:${ID(2)}`);
    expect(api.dependsOn).toEqual([`task:${ID(1)}`]);
    expect(api.waitingOn).toEqual([`task:${ID(1)}`]);
    expect(g.edges.find((e) => e.kind === 'depends_on')).toMatchObject({ from: `task:${ID(1)}`, to: `task:${ID(2)}`, origin: 'user' });
  });

  it('stops waiting once the dependency is completed', () => {
    const g = buildWorkflowGraph(bundleOf({ tasks: [task(1, 'completed', 'Schema'), task(2, 'open', 'API')], nodeStates: [dep(1, 2)] }));
    expect(node(g, `task:${ID(2)}`).waitingOn).toEqual([]);
  });

  it('reports a dependency on something that no longer exists and keeps working', () => {
    const g = buildWorkflowGraph(bundleOf({ ...two, nodeStates: [{ ...dep(1, 2), dependsOn: ['task:does-not-exist'] }] }));
    expect(g.gaps.map((x) => x.code)).toContain('unresolved_dependency');
    expect(node(g, `task:${ID(2)}`).dependsOn).toEqual([]);
  });

  it('ignores every dependency edge and warns when a cycle exists', () => {
    const g = buildWorkflowGraph(bundleOf({ ...two, nodeStates: [dep(1, 2), dep(2, 1)] }));
    expect(g.gaps.map((x) => x.code)).toContain('dependency_cycle_ignored');
    expect(g.edges.filter((e) => e.kind === 'depends_on')).toHaveLength(0);
  });

  it('detects cycles directly', () => {
    expect(findDependencyCycle({ a: ['b'], b: ['c'], c: [] })).toBeNull();
    expect(findDependencyCycle({ a: ['b'], b: ['a'] })).not.toBeNull();
    expect(findDependencyCycle({ a: ['a'] })).not.toBeNull();
    expect(findDependencyCycle({ a: ['b', 'c'], b: ['d'], c: ['d'], d: [] })).toBeNull();
  });

  it('derives module dependencies from real workspace package.json files only', () => {
    const files = [
      { path: 'package.json', content: JSON.stringify({ name: 'root' }) },
      { path: 'apps/api/package.json', content: JSON.stringify({ name: '@x/api', dependencies: { '@x/shared': 'workspace:*', express: '^4' } }) },
      { path: 'apps/web/package.json', content: JSON.stringify({ name: '@x/web', devDependencies: { '@x/shared': '*' } }) },
      { path: 'packages/shared/package.json', content: JSON.stringify({ name: '@x/shared' }) },
      { path: 'apps/broken/package.json', content: '{ not json' },
    ];
    const workspacePackages = parseWorkspacePackages(files);
    expect(workspacePackages.find((p) => p.path === 'apps/api')?.internalDeps).toEqual(['@x/shared']);
    expect(workspacePackages.find((p) => p.path === 'packages/shared')?.internalDeps).toEqual([]);

    const g = buildWorkflowGraph(bundleOf({ dna: dnaOf({ backend: ['apps/api'], frontend: ['apps/web'], shared: ['packages/shared'] }), workspacePackages }));
    expect(node(g, 'module:apps/api').dependsOn).toEqual(['module:packages/shared']);
    expect(node(g, 'module:apps/web').dependsOn).toEqual(['module:packages/shared']);
    expect(node(g, 'module:packages/shared').dependsOn).toEqual([]);
    expect(g.edges.filter((e) => e.kind === 'workspace_dependency').map((e) => `${e.from}->${e.to}`).sort()).toEqual(['module:packages/shared->module:apps/api', 'module:packages/shared->module:apps/web']);
    expect(node(g, 'module:apps/api').waitingOn).toEqual(['module:packages/shared']); // shared is not completed yet
  });
});

describe('workflow builder: AI activity and usage (never invented)', () => {
  it('shows no usage when none was recorded, and never fabricates AI activity', () => {
    const g = buildWorkflowGraph(bundleOf({ tasks: [task(1)] }));
    expect(g.usage).toBeNull();
    expect(node(g, `task:${ID(1)}`).usage).toBeNull();
    expect(byKind(g, 'ai_activity')).toHaveLength(0);
    expect(g.providers).toEqual([]);
  });

  it('attaches usage only to the sessions and handoffs it was recorded for', () => {
    const g = buildWorkflowGraph(bundleOf({
      tasks: [task(1)],
      sessions: [{ id: 's1', title: 'Claude session', platformId: 'claude_code', providerUsed: 'claude_code', modelUsed: 'sonnet', createdAt: at(1) }, { id: 's2', title: 'Other', platformId: 'generic_markdown', providerUsed: null, modelUsed: null, createdAt: at(2) }],
      usage: [usage({ sessionId: 's1', measurementSource: 'provider_reported', inputTokens: 1000, outputTokens: 400, estimatedCostUsd: 0.12 })],
    }));
    expect(node(g, 'ai:session:s1').usage).toMatchObject({ totalTokens: 1400, suppliedCostUsd: 0.12, measurement: 'provider_reported', eventCount: 1 });
    expect(node(g, 'ai:session:s2').usage).toBeNull();
    expect(g.usage?.totalTokens).toBe(1400);
  });

  it('links a task to its handoff usage and AI providers, and a handoff package to the task', () => {
    const g = buildWorkflowGraph(bundleOf({
      tasks: [task(1)],
      taskHandoffs: [{ id: 'th1', taskId: ID(1), provider: 'ollama', model: 'llama3.2:1b', deliveryStatus: 'dispatched_confirmed', createdAt: at(2) }],
      packages: [{ id: 'pk1', version: 2, destination: 'codex', status: 'delivered_manually', taskId: ID(1), taskHandoffId: 'th1', sourceProvider: 'claude_code', sourceModel: 'sonnet', createdAt: at(3) }],
      usage: [usage({ handoffId: 'th1', inputTokens: 200, outputTokens: 100 })],
    }));
    const t = node(g, `task:${ID(1)}`);
    expect(t.usage?.totalTokens).toBe(300);
    expect(t.ai.map((a) => a.provider).sort()).toEqual(['claude_code', 'ollama']);
    expect(node(g, 'ai:handoff:pk1')).toMatchObject({ status: 'completed', title: 'Handoff v2 → codex' });
    expect(g.edges.some((e) => e.from === 'ai:handoff:pk1' && e.to === `task:${ID(1)}` && e.kind === 'informs')).toBe(true);
  });

  it('summarises usage honestly: nulls stay null, estimates are labelled, mixed sources are flagged', () => {
    expect(summarizeUsage([])).toBeNull();
    const none = summarizeUsage([usage({ inputTokens: null, outputTokens: null, measurementSource: 'subscription_unmetered' })])!;
    expect(none).toMatchObject({ inputTokens: null, outputTokens: null, totalTokens: null, suppliedCostUsd: null });
    expect(none.note).toMatch(/unmetered/);
    const est = summarizeUsage([usage()])!;
    expect(est.measurement).toBe('tokenizer_estimate');
    expect(est.note).toMatch(/ESTIMATED/);
    const mixed = summarizeUsage([usage(), usage({ measurementSource: 'provider_reported', estimatedCostUsd: 0.5 })])!;
    expect(mixed).toMatchObject({ measurement: 'mixed', inputTokens: 200, outputTokens: 100, suppliedCostUsd: 0.5 });
    expect(mixed.note).toMatch(/no prices|calculates no prices/);
  });
});

describe('workflow builder: phases, progress and determinism', () => {
  it('derives phase status from its items', () => {
    const blocked = buildWorkflowGraph(bundleOf({ dna: dnaOf({ backend: ['apps/api'] }), nodeStates: [{ nodeKey: 'module:apps/api', manualStatus: 'blocked', note: null, dependsOn: [], phaseKey: null, taskId: null }] }));
    expect(node(blocked, 'phase:backend').status).toBe('blocked');
    const done = buildWorkflowGraph(bundleOf({ dna: dnaOf({ backend: ['apps/api'] }), nodeStates: [{ nodeKey: 'module:apps/api', manualStatus: 'completed', note: null, dependsOn: [], phaseKey: null, taskId: null }] }));
    expect(node(done, 'phase:backend').status).toBe('completed');
    const mixed = buildWorkflowGraph(bundleOf({ tasks: [task(1, 'completed'), task(2, 'open')] }));
    expect(node(mixed, 'phase:work').status).toBe('in_progress');
  });

  it('computes progress with independently verified, tests-passing and manual completion counted separately', () => {
    const g = buildWorkflowGraph(bundleOf({
      tasks: [task(1, 'completed'), task(2, 'completed'), task(3, 'in_progress'), task(4, 'blocked'), task(5, 'completed')],
      state: repoState(),
      changes: [change('a.ts', 1, ID(1)), change('b.ts', 1, ID(2))],
      tests: [test(1, { taskId: ID(1), commitSha: HEAD }), test(2, { command: 'pnpm lint', taskId: ID(2) })],
    }));
    expect(g.progress).toMatchObject({ completed: 3, independentlyVerified: 1, testsPassingCompleted: 1, manuallyCompleted: 1, inProgress: 1, blocked: 1 });
    expect(g.progress.percentComplete).toBeGreaterThan(g.progress.percentIndependentlyVerified);
  });

  it('is deterministic: identical evidence gives an identical hash, regardless of generation time', () => {
    const a = buildWorkflowGraph(bundleOf({ tasks: [task(1), task(2)], dna: dnaOf({ backend: ['apps/api'] }) }));
    const b = buildWorkflowGraph(bundleOf({ tasks: [task(2), task(1)], dna: dnaOf({ backend: ['apps/api'] }), generatedAt: '2030-01-01T00:00:00.000Z' }));
    expect(a.contentHash).toBe(b.contentHash);
    expect(a.nodes.map((n) => n.key)).toEqual(b.nodes.map((n) => n.key));
  });

  it('changes the hash when a status changes', () => {
    const a = buildWorkflowGraph(bundleOf({ tasks: [task(1, 'in_progress')] }));
    const b = buildWorkflowGraph(bundleOf({ tasks: [task(1, 'completed')] }));
    expect(a.contentHash).not.toBe(b.contentHash);
  });

  it('keeps node keys stable across regenerations', () => {
    const a = buildWorkflowGraph(bundleOf({ tasks: [task(1)], dna: dnaOf({ backend: ['apps/api'], routes: [{ method: 'GET', path: '/a', filePath: 'apps/api/a.ts' }] }) }));
    const b = buildWorkflowGraph(bundleOf({ tasks: [task(1)], dna: dnaOf({ backend: ['apps/api'], routes: [{ method: 'GET', path: '/a', filePath: 'apps/api/a.ts' }, { method: 'POST', path: '/b', filePath: 'apps/api/a.ts' }] }) }));
    expect(b.nodes.map((n) => n.key).sort()).toEqual(a.nodes.map((n) => n.key).sort());
    expect(node(b, 'api:routes').title).toBe('API routes (2)');
  });
});

describe('workflow diff (regeneration preview)', () => {
  const before = () => buildWorkflowGraph(bundleOf({ tasks: [task(1, 'in_progress', 'Schema'), task(2, 'open', 'API')], dna: dnaOf({ backend: ['apps/api'] }), items: [item(1, 1, { kind: 'blocker', status: 'blocked' })] }));
  const labels = { from: { label: 'Version 1', version: 1 }, to: { label: 'Candidate', version: null } };

  it('treats everything as added when there is no previous version', () => {
    const d = diffWorkflowGraphs(null, before(), { from: { label: 'No saved version', version: null }, to: labels.to });
    expect(d.added.length).toBe(before().nodes.length);
    expect(d.removed).toEqual([]);
    expect(d.hasChanges).toBe(true);
  });

  it('reports no changes for identical graphs', () => {
    const d = diffWorkflowGraphs(before(), before(), labels);
    expect(d).toMatchObject({ hasChanges: false, summary: 'No changes since the previous workflow', added: [], removed: [], statusChanges: [] });
    expect(d.unchanged).toBe(before().nodes.length);
  });

  it('identifies newly discovered tasks, completed, blocked and unblocked work', () => {
    const next = buildWorkflowGraph(bundleOf({
      tasks: [task(1, 'completed', 'Schema'), task(2, 'blocked', 'API'), task(3, 'open', 'Brand new task')],
      dna: dnaOf({ backend: ['apps/api'] }), items: [item(1, 1, { kind: 'blocker', status: 'completed' })],
    }));
    const d = diffWorkflowGraphs(before(), next, labels);
    expect(d.added.map((n) => n.title)).toContain('Brand new task');
    expect(d.newlyCompleted.map((c) => c.title)).toEqual(expect.arrayContaining(['Schema']));
    expect(d.newlyBlocked.map((c) => c.title)).toContain('API');
    expect(d.unblocked.map((c) => c.title)).toEqual(expect.arrayContaining(['Schema']));
    const schema = d.statusChanges.find((c) => c.title === 'Schema')!;
    expect(schema).toMatchObject({ from: 'blocked', to: 'completed', verificationTo: 'manually_marked' });
    expect(d.summary).toMatch(/added/);
  });

  it('lists derived nodes that are no longer detected, but never user tasks', () => {
    const prev = buildWorkflowGraph(bundleOf({ tasks: [task(1)], dna: dnaOf({ backend: ['apps/api'], routes: [{ method: 'GET', path: '/a', filePath: 'apps/api/a.ts' }] }) }));
    const next = buildWorkflowGraph(bundleOf({ tasks: [task(1)], dna: dnaOf({ backend: ['apps/api'] }) }));
    const d = diffWorkflowGraphs(prev, next, labels);
    expect(d.removed.map((n) => n.key)).toEqual(['api:routes']);
    expect(d.removed.every((n) => n.source === 'derived')).toBe(true);
    expect(next.nodes.some((n) => n.key === `task:${ID(1)}`)).toBe(true);
    expect(d.userNodesPreserved).toBe(next.nodes.filter((n) => n.source !== 'derived').length);
  });

  it('reports dependency and evidence changes', () => {
    const a = buildWorkflowGraph(bundleOf({ tasks: [task(1), task(2)] }));
    const b = buildWorkflowGraph(bundleOf({ tasks: [task(1), task(2)], nodeStates: [{ nodeKey: `task:${ID(2)}`, manualStatus: null, note: null, dependsOn: [`task:${ID(1)}`], phaseKey: null, taskId: ID(2) }] }));
    const d = diffWorkflowGraphs(a, b, labels);
    expect(d.dependencyChanges).toEqual([{ key: `task:${ID(2)}`, title: 'Task 2', added: [`task:${ID(1)}`], removed: [] }]);
    expect(d.hasChanges).toBe(true);
  });
});

describe('exported reports', () => {
  const graph = buildWorkflowGraph(bundleOf({
    tasks: [task(1, 'completed', 'Add login'), task(2, 'in_progress', 'Add billing')],
    dna: dnaOf({ backend: ['apps/api'], tests: ['apps/api/test/a.test.ts'], routes: [{ method: 'GET', path: '/x', filePath: 'apps/api/x.ts' }], db: { engines: ['PostgreSQL'], tables: ['users'], migrations: 2 } }),
    state: repoState(),
    changes: [change('apps/api/src/a.ts', 2, ID(1))],
    tests: [test(1, { taskId: ID(1), commitSha: HEAD })],
    sessions: [{ id: 's1', title: 'Session', platformId: 'claude_code', providerUsed: 'claude_code', modelUsed: 'sonnet', createdAt: at(1) }],
    usage: [usage({ sessionId: 's1', measurementSource: 'provider_reported', inputTokens: 1200, outputTokens: 300, estimatedCostUsd: 0.05 })],
  }));
  const personal: PersonalIntelligenceSnapshotDto = {
    identity: { id: 'i', userId: 'u', displayName: 'Dev', roleTitle: 'Staff Engineer', summary: 'Builds reliable systems', primaryLanguages: ['TypeScript'], preferredStack: ['NestJS'], tools: ['Vitest'], confirmedInstructions: ['Always run typecheck.'], updatedAt: T0.toISOString() },
    workstyle: { id: 'w', userId: 'u', codingStyle: 'Strict TS', communicationStyle: 'Concise', reviewPreferences: 'Small PRs', updatedAt: T0.toISOString() },
    observations: [
      { id: 'o1', userId: 'u', signalType: 'x', observation: 'Prefers early returns', sourceRef: null, status: 'approved', classification: 'confirmed_preference', occurrenceCount: 3, confidence: 0.9, createdAt: T0.toISOString(), updatedAt: T0.toISOString() },
      { id: 'o2', userId: 'u', signalType: 'x', observation: 'UNREVIEWED GUESS SHOULD NOT APPEAR', sourceRef: null, status: 'pending_review', classification: 'ai_assumption', occurrenceCount: 1, confidence: 0.5, createdAt: T0.toISOString(), updatedAt: T0.toISOString() },
    ],
    goals: [],
  };
  const ctx = (o: Partial<ExportContext> = {}): ExportContext => ({
    graph, version: 3, dna: dnaOf({ backend: ['apps/api'], routes: [{ method: 'GET', path: '/x', filePath: 'apps/api/x.ts' }] }), personal,
    usage: [{ ...usage({ sessionId: 's1', measurementSource: 'provider_reported', inputTokens: 1200, outputTokens: 300, estimatedCostUsd: 0.05 }), createdAt: T0.toISOString() }],
    state: { currentPhase: 'Implementation', summary: 'Billing underway.', activeTaskTitle: 'Add billing' }, ...o,
  });

  it('renders all six files deterministically, without timestamps or absolute paths', () => {
    for (const name of EXPORT_FILE_NAMES) {
      const a = renderExportFile(name, ctx());
      expect(a, name).toBe(renderExportFile(name, ctx()));
      expect(a, name).not.toMatch(/\/Users\/|\/home\/|\/private\/|C:\\\\/);
      expect(a.endsWith('\n')).toBe(true);
    }
  });

  it('workflow.json carries node ids, relationships, dependencies, statuses, evidence, version and usage metadata', () => {
    const json = JSON.parse(renderWorkflowJson(ctx()));
    expect(json).toMatchObject({ schemaVersion: 1, exportKind: 'contextbridge.workflow', version: { number: 3, live: false, contentHash: graph.contentHash } });
    const n = json.nodes.find((x: { key: string }) => x.key === `task:${ID(1)}`);
    expect(n).toMatchObject({ key: `task:${ID(1)}`, kind: 'task', status: 'completed', verification: { state: 'independently_verified' } });
    expect(Array.isArray(n.evidence)).toBe(true);
    expect(json.edges.length).toBe(graph.edges.length);
    expect(json.edges[0]).toHaveProperty('from');
    expect(json.nodes.some((x: { usage: unknown }) => x.usage)).toBe(true);
    expect(json.usage).toMatchObject({ totalTokens: 1500 });
    expect(JSON.parse(renderWorkflowJson(ctx({ version: null }))).version).toMatchObject({ number: null, live: true });
  });

  it('the workflow markdown states progress honestly and explains how to read statuses', () => {
    const md = renderWorkflowMarkdown(ctx());
    expect(md).toMatch(/Workflow version: v3/);
    expect(md).toMatch(/completed \*\*and independently verified\*\*/);
    expect(md).toMatch(/Test files existing is never enough/);
    expect(md).toMatch(/Test results are \*reported\* to ContextBridge; it never runs tests itself/);
    expect(md).toMatch(/\[x\] \*\*Add login\*\* \(task\) — Completed — independently verified/);
    expect(md).toMatch(/Tested: pnpm test — passed/);
    expect(md).toMatch(/\[~\] \*\*Add billing\*\*/);
  });

  it('personal coding DNA includes only approved information and warns about privacy', () => {
    const md = renderPersonalCodingDna(ctx());
    expect(md).toMatch(/personal workstyle profile/);
    expect(md).toContain('Prefers early returns');
    expect(md).not.toContain('UNREVIEWED GUESS SHOULD NOT APPEAR');
    expect(md).toMatch(/1 observation\(s\) are still pending your review and are not included/);
    expect(md).toContain('Always run typecheck.');
    expect(md).toMatch(/does not analyse your source code/);
  });

  it('token usage reports exact vs estimated honestly and marks everything else unavailable', () => {
    const md = renderTokenUsageMarkdown(ctx());
    expect(md).toMatch(/exact: reported by the provider/);
    expect(md).toMatch(/Cost supplied with events \(USD\): 0\.0500/);
    expect(md).toMatch(/Duration, retries and success\/failure are not part of the recorded usage events/);
    const est = renderTokenUsageMarkdown(ctx({ usage: [{ ...usage(), createdAt: T0.toISOString() }] }));
    expect(est).toMatch(/ESTIMATE from text length, not exact/);
    expect(est).toMatch(/Cost supplied with events \(USD\): unavailable/);
    const json = JSON.parse(renderTokenUsageJson(ctx()));
    expect(json).toMatchObject({ recorded: true, totals: { totalTokens: 1500 } });
    expect(json.events[0]).toMatchObject({ measurementSource: 'provider_reported', suppliedCostUsd: 0.05 });
  });

  it('says "unavailable" instead of inventing numbers when there is no usage', () => {
    const md = renderTokenUsageMarkdown(ctx({ usage: [] }));
    expect(md).toMatch(/No AI usage has been recorded/);
    expect(md).toMatch(/unavailable/);
    expect(md).not.toMatch(/\| \d/);
    const json = JSON.parse(renderTokenUsageJson(ctx({ usage: [] })));
    expect(json).toMatchObject({ recorded: false, totals: null, events: [] });
  });

  it('project intelligence reports what analysis found, and says plainly when there is none', () => {
    const md = renderExportFile('PROJECT_INTELLIGENCE.md', ctx());
    expect(md).toMatch(/Classification/);
    expect(md).toMatch(/\| GET \| `\/x` \|/);
    const empty = renderExportFile('PROJECT_INTELLIGENCE.md', ctx({ dna: null }));
    expect(empty).toMatch(/No repository analysis exists yet/);
  });

  it('redacts secrets that reach any report', () => {
    const leaky = buildWorkflowGraph(bundleOf({ tasks: [{ ...task(1), objective: 'Use key sk_live_abcdefghijklmnopqrstuvwx to deploy' }] }));
    for (const name of EXPORT_FILE_NAMES) {
      expect(renderExportFile(name, ctx({ graph: leaky })), name).not.toContain('sk_live_abcdefghijklmnopqrstuvwx');
    }
  });
});
