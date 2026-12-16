import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HandoffPackageDto } from '@contextbridge/shared-types';
import { taskHandoffs } from '../src/database/schema';
import {
  type TestApp,
  addMember,
  bootApp,
  client,
  createProject,
  createScanRoot,
  git,
  initGitRepoIn,
  registerUser,
  writeFile,
} from './helpers/working-state-fixtures';

const HASH = (c: string) => c.repeat(64).slice(0, 64);
const SECRET = 'sk_live_abcdefghijklmnopqrstuvwx';
const codes = (pkg: HandoffPackageDto) => pkg.snapshot.warnings.map((w) => w.code);

describe('Step 4: cross-AI handoff packages (real PostgreSQL, contextbridge_test)', () => {
  let t: TestApp;
  let scanRoot = '';
  beforeAll(async () => {
    scanRoot = createScanRoot();
    t = await bootApp({ PROJECT_SCAN_ROOTS: scanRoot });
    t.tempDirs.push(scanRoot);
  });
  afterAll(async () => t.close());

  async function setup(label: string) {
    const u = await registerUser(t, label);
    const api = client(t, u.token);
    const projectId = await createProject(t, u.token, label);
    return { u, api, projectId, state: `/projects/${projectId}/working-state`, pkgs: `/projects/${projectId}/handoff-packages` };
  }

  const prepare = async (s: Awaited<ReturnType<typeof setup>>, body: Record<string, unknown> = {}, status = 201) =>
    (await s.api.post(s.pkgs, { destination: 'claude_code', ...body }).expect(status)).body.data as HandoffPackageDto;

  /** A project with realistic recorded work from two sources. */
  async function seed(s: Awaited<ReturnType<typeof setup>>) {
    const task = (await s.api.post(`${s.state}/tasks`, { title: 'Add rate limiting', objective: 'Protect public endpoints from abuse' }).expect(201)).body.data;
    await s.api.patch(s.state, { currentPhase: 'Implementation', summary: 'Limiter exists; tests are being written.' }).expect(200);
    await s.api.post(`${s.state}/ingest`, {
      actor: { provider: 'codex', model: 'gpt-x' },
      ingestionKey: 'seed-codex-0001',
      note: 'Implemented the limiter service',
      items: [
        { kind: 'subtask', title: 'Write limiter service', status: 'completed' },
        { kind: 'subtask', title: 'Add 429 tests', status: 'in_progress' },
        { kind: 'subtask', title: 'Document the limits', status: 'pending' },
        { kind: 'blocker', title: 'CI cannot reach Redis', status: 'blocked' },
        { kind: 'note', title: 'Chose an in-memory store' },
      ],
      tests: [{ command: 'pnpm test', outcome: 'passed', total: 12, passed: 12, failed: 0 }],
      files: [{ path: 'src/limiter.ts', changeType: 'added' }],
    }).expect(200);
    await s.api.post(`${s.state}/items`, { kind: 'decision', title: 'Fixed-window counters', detail: 'Simple and good enough', origin: 'manual' }).expect(201);
    return task;
  }

  // ---------------------------------------------------------------------------------------
  describe('content and provenance', () => {
    it('lists the destinations and never claims automatic injection', async () => {
      const s = await setup('platforms');
      const platforms = (await s.api.get('/handoff-platforms').expect(200)).body.data as Array<{ platformId: string; automaticInjection: string }>;
      expect(platforms.map((p) => p.platformId)).toEqual(expect.arrayContaining(['claude_code', 'codex', 'gemini', 'antigravity']));
      expect(platforms.every((p) => p.automaticInjection === 'none')).toBe(true);
    });

    it('builds a complete, provider-independent handoff with every item tagged by origin', async () => {
      const s = await setup('content');
      await seed(s);
      await s.api.put('/personal-intelligence/profile', { confirmedInstructions: ['Always run typecheck before finishing.'] }).expect(200);
      await s.api.post(`/projects/${s.projectId}/dna/decisions`, { title: 'Use Postgres', context: 'Need transactions', decision: 'PostgreSQL is the primary store', sourceRefs: [{ filePath: 'package.json', detail: 'pg dependency' }] }).expect(201);
      await s.api.post('/memories', { projectId: s.projectId, memoryType: 'semantic', title: 'Rate limiting design', content: 'Rate limiting uses fixed-window counters keyed by user id.' }).expect(201);
      await s.api.post('/memories', { projectId: s.projectId, memoryType: 'semantic', title: 'Unverified guess about rate limiting', content: 'Rate limiting should use Redis, maybe.', origin: 'ai_inferred' }).expect(201);

      const pkg = await prepare(s, { destination: 'codex', note: 'Please keep the public API stable.' });
      const snap = pkg.snapshot;

      expect(snap.projectName).toContain('content');
      expect(snap.task).toMatchObject({ title: 'Add rate limiting', status: 'in_progress' });
      expect(snap.phase).toEqual({ value: 'Implementation', origin: 'manual' });
      expect(snap.progress.completed.map((i) => i.title)).toEqual(['Write limiter service']);
      expect(snap.progress.inProgress.map((i) => i.title)).toEqual(['Add 429 tests']);
      expect(snap.progress.pending.map((i) => i.title)).toEqual(['Document the limits']);
      expect(snap.progress.completed[0]).toMatchObject({ origin: 'automatic', actor: { provider: 'codex', model: 'gpt-x' } });
      expect(snap.blockers.length + snap.progress.blocked.length).toBeGreaterThanOrEqual(1);
      expect(snap.filesChanged[0]).toMatchObject({ path: 'src/limiter.ts', origin: 'automatic' });
      expect(snap.tests[0]).toMatchObject({ command: 'pnpm test', outcome: 'passed' });
      expect(snap.decisions.map((d) => d.title)).toEqual(expect.arrayContaining(['Fixed-window counters', 'Use Postgres']));
      expect(snap.instructions).toContain('Always run typecheck before finishing.');
      expect(snap.userNote).toBe('Please keep the public API stable.');

      // only approved memories are handed over
      expect(snap.memories.map((m) => m.title)).toContain('Rate limiting design');
      expect(snap.memories.map((m) => m.title)).not.toContain('Unverified guess about rate limiting');

      // the previous AI is identified from tool-reported activity, and labelled automatic
      expect(snap.source).toMatchObject({ provider: 'codex', model: 'gpt-x', origin: 'automatic' });
      expect(snap.provenance.automatic).toBeGreaterThan(0);
      expect(snap.provenance.manual).toBeGreaterThan(0);
      expect(snap.provenance.inferred).toBeGreaterThan(0); // the next action

      expect(pkg).toMatchObject({ version: 1, destination: 'codex', status: 'prepared', suggestedFileName: 'HANDOFF.md', duplicateOfExisting: false });
      expect(pkg.staleness).toEqual({ isStale: false, reasons: [] });
      expect(pkg.renderedMarkdown).toContain('# Project handoff:');
      expect(pkg.renderedMarkdown).toMatch(/\[auto\] Write limiter service/);
      expect(pkg.renderedMarkdown).toMatch(/\[manual\] \*\*Decision:\*\* Fixed-window counters/);
      expect(pkg.estimatedTokens).toBeGreaterThan(100);
    });

    it('lets the user state the previous AI explicitly (labelled manual)', async () => {
      const s = await setup('explicit-source');
      await seed(s);
      const pkg = await prepare(s, { source: { provider: 'Antigravity', model: 'gemini-pro' } });
      expect(pkg.snapshot.source).toMatchObject({ provider: 'antigravity', model: 'gemini-pro', origin: 'manual' });
    });

    it('identifies the previous AI from an imported session when nothing was reported', async () => {
      const s = await setup('session-source');
      await s.api.post(`${s.state}/tasks`, { title: 'Some task', objective: 'Some objective' }).expect(201);
      await s.api.post('/sessions/import', { projectId: s.projectId, platformId: 'generic_markdown', title: 'Earlier session', providerUsed: 'claude_code', rawContent: 'User: Always write tests first.\nAssistant: Understood.' }).expect(201);
      const pkg = await prepare(s);
      expect(pkg.snapshot.source).toMatchObject({ provider: 'claude_code', origin: 'manual' });
      expect(pkg.snapshot.source.basis).toMatch(/imported/i);
    });

    it('only includes the active task’s work, not other tasks’', async () => {
      const s = await setup('scoped');
      const a = (await s.api.post(`${s.state}/tasks`, { title: 'Task A', objective: 'Do task A' }).expect(201)).body.data;
      await s.api.post(`${s.state}/items`, { kind: 'subtask', title: 'Only for A', taskId: a.id }).expect(201);
      const b = (await s.api.post(`${s.state}/tasks`, { title: 'Task B', objective: 'Do task B' }).expect(201)).body.data; // becomes active
      await s.api.post(`${s.state}/items`, { kind: 'subtask', title: 'Only for B', taskId: b.id }).expect(201);

      const forB = await prepare(s);
      expect(JSON.stringify(forB.snapshot.progress)).toContain('Only for B');
      expect(JSON.stringify(forB.snapshot.progress)).not.toContain('Only for A');
      const forA = await prepare(s, { taskId: a.id });
      expect(JSON.stringify(forA.snapshot.progress)).toContain('Only for A');
      expect(JSON.stringify(forA.snapshot.progress)).not.toContain('Only for B');
    });

    it('includes errors and the fixes that were tried, marked unverified', async () => {
      const s = await setup('failures');
      const task = (await s.api.post(`${s.state}/tasks`, { title: 'Fix flaky test', objective: 'Stop the flake' }).expect(201)).body.data;
      await s.api.post('/outcomes', { taskId: task.id, outcome: 'failure', summary: 'Retry did not help', failedApproach: 'Added a retry', errorMessage: 'Timeout after 5000ms', workingSolution: 'Raise the timeout', suggestMemories: false }).expect(201);
      const pkg = await prepare(s);
      expect(pkg.snapshot.errorsAndFixes[0]).toMatchObject({ failedApproach: 'Added a retry', errorMessage: 'Timeout after 5000ms', solutionStatus: 'unverified' });
      expect(pkg.renderedMarkdown).toMatch(/Errors and fixes/);
    });
  });

  // ---------------------------------------------------------------------------------------
  describe('missing information', () => {
    it('still produces an honest handoff for a project with almost nothing recorded', async () => {
      const s = await setup('missing');
      const pkg = await prepare(s);
      expect(codes(pkg)).toEqual(
        expect.arrayContaining(['no_active_task', 'repo_not_linked', 'no_tests_recorded', 'little_recorded', 'previous_ai_unknown']),
      );
      expect(pkg.snapshot.task).toBeNull();
      expect(pkg.snapshot.source.origin).toBe('unknown');
      expect(pkg.snapshot.nextAction.origin).toBe('inferred');
      expect(pkg.snapshot.nextAction.text).toMatch(/Create or select an active task/);
      expect(pkg.renderedMarkdown).toMatch(/Read this first/);
      expect(pkg.renderedMarkdown).toMatch(/No file changes are recorded/);
      expect(pkg.renderedMarkdown).toMatch(/No test or verification results are recorded/);
      expect(pkg.renderedMarkdown).toMatch(/ask the user when information is missing/i);
    });

    it('admits uncertainty instead of inventing a next step', async () => {
      const s = await setup('missing-next');
      await s.api.post(`${s.state}/tasks`, { title: 'Bare task', objective: 'Nothing recorded yet' }).expect(201);
      const pkg = await prepare(s);
      expect(pkg.snapshot.nextAction).toMatchObject({ origin: 'inferred' });
      expect(pkg.snapshot.nextAction.text).toMatch(/ask the user/i);
    });

    it('uses a manually set next action and labels it manual', async () => {
      const s = await setup('manual-next');
      await seed(s);
      await s.api.patch(s.state, { nextAction: 'Run the load test first' }).expect(200);
      const pkg = await prepare(s);
      expect(pkg.snapshot.nextAction).toMatchObject({ text: 'Run the load test first', origin: 'manual' });
    });
  });

  // ---------------------------------------------------------------------------------------
  describe('duplicate prevention and versioning', () => {
    it('returns the existing handoff when nothing changed', async () => {
      const s = await setup('dup');
      await seed(s);
      const first = await prepare(s);
      const second = await prepare(s);
      expect(second.duplicateOfExisting).toBe(true);
      expect(second.id).toBe(first.id);
      expect(second.version).toBe(first.version);
      expect((await s.api.get(s.pkgs).expect(200)).body.data).toHaveLength(1);
    });

    it('creates a new immutable version when the state changed and supersedes the old one', async () => {
      const s = await setup('version');
      await seed(s);
      const v1 = await prepare(s);
      await s.api.post(`${s.state}/items`, { kind: 'subtask', title: 'A new piece of work', status: 'pending' }).expect(201);
      const v2 = await prepare(s);

      expect(v2).toMatchObject({ version: v1.version + 1, duplicateOfExisting: false, supersedesId: v1.id });
      expect(v2.contentHash).not.toBe(v1.contentHash);

      const list = (await s.api.get(s.pkgs).expect(200)).body.data as HandoffPackageDto[];
      expect(list.map((p) => p.version)).toEqual([v2.version, v1.version]); // newest first
      expect(list.find((p) => p.id === v1.id)?.status).toBe('superseded');
      expect(list.find((p) => p.id === v2.id)?.status).toBe('prepared');
      // the old version is preserved unchanged, not deleted or rewritten
      expect(list.find((p) => p.id === v1.id)?.snapshot.progress.pending.map((i) => i.title)).not.toContain('A new piece of work');
    });

    it('keeps one version stream per project and a separate handoff per destination', async () => {
      const s = await setup('multi-dest');
      await seed(s);
      const claude = await prepare(s, { destination: 'claude_code' });
      const codex = await prepare(s, { destination: 'codex' });
      const gemini = await prepare(s, { destination: 'gemini' });
      expect([claude.version, codex.version, gemini.version]).toEqual([1, 2, 3]);
      expect(new Set([claude.contentHash, codex.contentHash, gemini.contentHash]).size).toBe(3);
      // each stays prepared: a different destination does not supersede another
      const list = (await s.api.get(s.pkgs).expect(200)).body.data as HandoffPackageDto[];
      expect(list.every((p) => p.status === 'prepared')).toBe(true);
    });

    it('allocates distinct versions under concurrent preparation', async () => {
      const s = await setup('race');
      await seed(s);
      const destinations = ['claude_code', 'codex', 'gemini', 'antigravity', 'generic_markdown'];
      const results = await Promise.all(destinations.map((destination) => s.api.post(s.pkgs, { destination })));
      expect(results.every((r) => r.status === 201)).toBe(true);
      const versions = results.map((r) => (r.body.data as HandoffPackageDto).version).sort((a, b) => a - b);
      expect(versions).toEqual([1, 2, 3, 4, 5]);
    });

    it('creates exactly one version when identical preparations arrive at the same moment', async () => {
      const s = await setup('race-identical');
      await seed(s);
      const results = await Promise.all(Array.from({ length: 5 }, () => s.api.post(s.pkgs, { destination: 'claude_code' })));
      expect(results.every((r) => r.status === 201)).toBe(true);
      const bodies = results.map((r) => r.body.data as HandoffPackageDto);
      expect(new Set(bodies.map((b) => b.id)).size).toBe(1);
      expect(bodies.filter((b) => !b.duplicateOfExisting)).toHaveLength(1);
      expect((await s.api.get(s.pkgs).expect(200)).body.data).toHaveLength(1);
    });

    it('treats a changed user note as new content', async () => {
      const s = await setup('note-change');
      await seed(s);
      const a = await prepare(s, { note: 'First message' });
      const b = await prepare(s, { note: 'Second message' });
      expect(b.id).not.toBe(a.id);
    });
  });

  // ---------------------------------------------------------------------------------------
  describe('stale context and already-completed tasks', () => {
    it('reports a handoff as stale once the working state moves on', async () => {
      const s = await setup('stale');
      await seed(s);
      const pkg = await prepare(s);
      expect((await s.api.get(`/handoff-packages/${pkg.id}`).expect(200)).body.data.staleness.isStale).toBe(false);

      await s.api.post(`${s.state}/items`, { kind: 'subtask', title: 'Work that happened later' }).expect(201);
      const after = (await s.api.get(`/handoff-packages/${pkg.id}`).expect(200)).body.data as HandoffPackageDto;
      expect(after.staleness.isStale).toBe(true);
      expect(after.staleness.reasons.map((r) => r.code)).toContain('state_changed');
      // and the stored snapshot itself is unchanged
      expect(after.contentHash).toBe(pkg.contentHash);
    });

    it('reports a moved repository commit as a reason for staleness', async () => {
      const repo = initGitRepoIn(scanRoot, 'stale-repo');
      const s = await setup('stale-head');
      await seed(s);
      await s.api.put(`${s.state}/repository`, { localPath: repo }).expect(200);
      const pkg = await prepare(s);
      expect(pkg.repoHead).toMatch(/^[0-9a-f]{40}$/);

      writeFile(repo, 'src/more.ts', 'export const more = 1;\n');
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '-m', 'work done after the handoff');
      await s.api.post(`${s.state}/repository/refresh`).expect(200);

      const after = (await s.api.get(`/handoff-packages/${pkg.id}`).expect(200)).body.data as HandoffPackageDto;
      expect(after.staleness.reasons.map((r) => r.code)).toEqual(expect.arrayContaining(['repo_head_changed', 'state_changed']));
    });

    it('refuses to hand off a completed task unless the user confirms', async () => {
      const s = await setup('completed');
      const task = await seed(s);
      await s.api.patch(`${s.state}/tasks/${task.id}`, { status: 'completed' }).expect(200);

      const refused = await s.api.post(s.pkgs, { destination: 'claude_code' }).expect(409);
      expect(refused.body.error.code).toBe('TASK_ALREADY_COMPLETED');
      expect((await s.api.get(s.pkgs).expect(200)).body.data).toHaveLength(0); // nothing was created

      const pkg = await prepare(s, { acknowledgeCompletedTask: true });
      expect(codes(pkg)).toEqual(expect.arrayContaining(['task_already_completed', 'completed_task_acknowledged']));
      expect(pkg.snapshot.nextAction.text).toMatch(/completed/i);
    });

    it('marks an existing handoff stale when its task is completed afterwards', async () => {
      const s = await setup('completed-later');
      const task = await seed(s);
      const pkg = await prepare(s);
      await s.api.patch(`${s.state}/tasks/${task.id}`, { status: 'completed' }).expect(200);
      const after = (await s.api.get(`/handoff-packages/${pkg.id}`).expect(200)).body.data as HandoffPackageDto;
      expect(after.staleness.reasons.map((r) => r.code)).toContain('task_completed');
    });

    it('notices work that looks finished but is not marked so (as an inference)', async () => {
      const s = await setup('looks-done');
      await s.api.post(`${s.state}/tasks`, { title: 'Nearly done', objective: 'Everything is finished' }).expect(201);
      await s.api.post(`${s.state}/ingest`, {
        actor: { provider: 'codex' },
        ingestionKey: 'looks-done-0001',
        items: [{ kind: 'subtask', title: 'Part one', status: 'completed' }, { kind: 'subtask', title: 'Part two', status: 'completed' }],
        tests: [{ command: 'pnpm test', outcome: 'passed' }],
      }).expect(200);
      const pkg = await prepare(s);
      expect(codes(pkg)).toContain('task_looks_complete');
      expect(pkg.snapshot.warnings.find((w) => w.code === 'task_looks_complete')?.message).toMatch(/inference/i);
      expect(pkg.snapshot.nextAction.origin).toBe('inferred');
    });

    it('flags test results that predate later file changes', async () => {
      const s = await setup('tests-stale');
      await s.api.post(`${s.state}/tasks`, { title: 'Stale tests', objective: 'Check staleness' }).expect(201);
      await s.api.post(`${s.state}/test-results`, { command: 'pnpm test', outcome: 'passed' }).expect(201);
      await new Promise((r) => setTimeout(r, 15));
      await s.api.post(`${s.state}/file-changes`, { files: [{ path: 'src/late.ts', changeType: 'modified' }], actor: { provider: 'codex' } }).expect(201);
      const pkg = await prepare(s);
      expect(pkg.snapshot.tests[0]?.possiblyStale).toBe(true);
      expect(codes(pkg)).toContain('tests_possibly_stale');
      expect(pkg.renderedMarkdown).toMatch(/possibly stale/);
    });
  });

  // ---------------------------------------------------------------------------------------
  describe('conflicting changes', () => {
    it('puts unresolved conflicts first, makes resolving them the next action, and resolves nothing itself', async () => {
      const s = await setup('conflict');
      await seed(s);
      await s.api.post(`${s.state}/file-changes`, { files: [{ path: 'src/shared.ts', changeType: 'modified', baseHash: HASH('0'), contentHash: HASH('a') }], actor: { provider: 'claude_code' }, origin: 'automatic' }).expect(201);
      await s.api.post(`${s.state}/file-changes`, { files: [{ path: 'src/shared.ts', changeType: 'modified', baseHash: HASH('0'), contentHash: HASH('b') }], actor: { provider: 'codex' }, origin: 'automatic' }).expect(201);

      const pkg = await prepare(s);
      expect(pkg.snapshot.conflicts).toEqual([expect.objectContaining({ filePath: 'src/shared.ts', kind: 'divergent_edits', severity: 'confirmed', status: 'open' })]);
      expect(pkg.snapshot.warnings.find((w) => w.code === 'open_conflicts')?.severity).toBe('critical');
      expect(pkg.snapshot.nextAction.text).toMatch(/resolve 1 file conflict/i);
      expect(pkg.renderedMarkdown).toMatch(/Conflicts needing human review/);
      expect(pkg.renderedMarkdown).toMatch(/Do \*\*not\*\* overwrite files listed under conflicts/);

      const conflicts = (await s.api.get(`${s.state}/conflicts`).expect(200)).body.data;
      expect(conflicts[0].status).toBe('open'); // preparing a handoff never resolves anything
    });

    it('makes an existing handoff stale when a conflict appears afterwards', async () => {
      const s = await setup('conflict-later');
      await seed(s);
      const pkg = await prepare(s);
      await s.api.post(`${s.state}/file-changes`, { files: [{ path: 'a.ts', changeType: 'modified' }], actor: { provider: 'claude_code' } }).expect(201);
      await s.api.post(`${s.state}/file-changes`, { files: [{ path: 'a.ts', changeType: 'modified' }], actor: { provider: 'codex' } }).expect(201);
      const after = (await s.api.get(`/handoff-packages/${pkg.id}`).expect(200)).body.data as HandoffPackageDto;
      expect(after.staleness.reasons.map((r) => r.code)).toContain('conflicts_changed');
    });
  });

  // ---------------------------------------------------------------------------------------
  describe('repository refresh before preparing', () => {
    it('re-reads the repository first so the handoff reflects what is on disk now', async () => {
      const repo = initGitRepoIn(scanRoot, 'refresh-first');
      const s = await setup('refresh-first');
      await seed(s);
      await s.api.put(`${s.state}/repository`, { localPath: repo }).expect(200);

      writeFile(repo, 'src/fresh-change.ts', 'export const fresh = true;\n');
      const pkg = await prepare(s);
      expect(pkg.snapshot.repository).toMatchObject({ status: 'refreshed', branch: 'main', dirty: true });
      expect(pkg.snapshot.repository.head).toMatch(/^[0-9a-f]{40}$/);
      expect(pkg.snapshot.filesChanged.map((f) => f.path)).toContain('src/fresh-change.ts');
      expect(pkg.snapshot.filesChanged.find((f) => f.path === 'src/fresh-change.ts')).toMatchObject({ origin: 'automatic' });
      expect(codes(pkg)).toContain('uncommitted_changes');
    });

    it('does not create a new version just because the repository was read again', async () => {
      const repo = initGitRepoIn(scanRoot, 'unchanged-repo');
      const s = await setup('unchanged-repo');
      await seed(s);
      await s.api.put(`${s.state}/repository`, { localPath: repo }).expect(200);
      writeFile(repo, 'src/wip.ts', 'export const wip = 1;\n');

      const first = await prepare(s);
      expect(first.snapshot.repository.status).toBe('refreshed');
      await new Promise((r) => setTimeout(r, 20)); // the refresh timestamp will differ
      const second = await prepare(s); // refreshes the repository again; nothing actually changed

      expect(second.duplicateOfExisting).toBe(true);
      expect(second.id).toBe(first.id);
      expect((await s.api.get(s.pkgs).expect(200)).body.data).toHaveLength(1);

      // ...but a real change in the repository does create a new version
      writeFile(repo, 'src/wip2.ts', 'export const wip2 = 2;\n');
      const third = await prepare(s);
      expect(third.duplicateOfExisting).toBe(false);
      expect(third.version).toBe(first.version + 1);
    });

    it('can skip the refresh on request, and then says the repository was not re-read', async () => {
      const repo = initGitRepoIn(scanRoot, 'no-refresh');
      const s = await setup('no-refresh');
      await seed(s);
      await s.api.put(`${s.state}/repository`, { localPath: repo }).expect(200);
      writeFile(repo, 'src/not-read.ts', 'export const x = 1;\n');
      const pkg = await prepare(s, { refreshRepository: false });
      expect(pkg.snapshot.filesChanged.map((f) => f.path)).not.toContain('src/not-read.ts');
      expect(pkg.snapshot.repository.status).toBe('never');
      expect(codes(pkg)).toContain('repo_never_refreshed');
    });

    it('warns instead of failing when the repository can no longer be read', async () => {
      const repo = initGitRepoIn(scanRoot, 'unreadable');
      const s = await setup('unreadable');
      await seed(s);
      await s.api.put(`${s.state}/repository`, { localPath: repo }).expect(200);
      const otherRoot = createScanRoot();
      const t2 = await bootApp({ PROJECT_SCAN_ROOTS: otherRoot });
      t2.tempDirs.push(otherRoot);
      try {
        const pkg = (await client(t2, s.u.token).post(s.pkgs, { destination: 'claude_code' }).expect(201)).body.data as HandoffPackageDto;
        expect(codes(pkg)).toContain('repo_not_refreshed');
        expect(pkg.snapshot.repository.status).toBe('failed');
      } finally {
        await t2.app.close();
      }
    });

    it('never puts source code into the handoff (paths and summaries only), and leaves secrets out', async () => {
      const repo = initGitRepoIn(scanRoot, 'nosource');
      const s = await setup('nosource');
      await seed(s);
      await s.api.put(`${s.state}/repository`, { localPath: repo }).expect(200);
      writeFile(repo, 'src/secret-logic.ts', 'export const PROPRIETARY_ALGORITHM_MARKER_55555 = () => 42;\n');
      writeFile(repo, '.env', `API_KEY=${SECRET}\n`);
      const pkg = await prepare(s);
      const everything = JSON.stringify(pkg);
      expect(everything).toContain('src/secret-logic.ts'); // the path is useful context
      expect(everything).not.toContain('PROPRIETARY_ALGORITHM_MARKER_55555'); // the code is not
      expect(everything).not.toContain(SECRET);
      expect(everything).not.toContain('.env');
      expect(codes(pkg)).toContain('sensitive_files_omitted');
    });
  });

  // ---------------------------------------------------------------------------------------
  describe('safety', () => {
    it('redacts secrets from notes, summaries and the rendered handoff', async () => {
      const s = await setup('redact');
      await seed(s);
      await s.api.patch(s.state, { summary: `Deploy key is ${SECRET}` }).expect(200);
      const pkg = await prepare(s, { note: `Use token ${SECRET} then DB_PASSWORD=Sup3rS3cretValue99` });
      const everything = JSON.stringify(pkg);
      expect(everything).not.toContain(SECRET);
      expect(everything).not.toContain('Sup3rS3cretValue99');
    });

    it('enforces roles: viewers read, editors prepare, outsiders see nothing', async () => {
      const s = await setup('roles');
      await seed(s);
      const viewer = await registerUser(t, 'roles-viewer');
      const outsider = await registerUser(t, 'roles-out');
      await addMember(t, s.u.token, s.projectId, viewer.id, 'viewer');
      const pkg = await prepare(s);

      const v = client(t, viewer.token);
      expect((await v.get(s.pkgs).expect(200)).body.data).toHaveLength(1);
      await v.get(`/handoff-packages/${pkg.id}`).expect(200);
      await v.post(s.pkgs, { destination: 'codex' }).expect(403);
      await v.post(`/handoff-packages/${pkg.id}/delivered`, { method: 'copied' }).expect(403);
      await v.post(`/handoff-packages/${pkg.id}/dispatch`, { provider: 'ollama' }).expect(403);

      const o = client(t, outsider.token);
      await o.get(s.pkgs).expect(403);
      await o.get(`/handoff-packages/${pkg.id}`).expect(403);
      await o.post(s.pkgs, { destination: 'codex' }).expect(403);
      await o.post(`/handoff-packages/${pkg.id}/dispatch`, { provider: 'ollama' }).expect(403);
    });

    it('returns 404 for an unknown handoff and validates inputs', async () => {
      const s = await setup('validate');
      await s.api.get('/handoff-packages/00000000-0000-4000-8000-000000000000').expect(404);
      await s.api.post(s.pkgs, { destination: 'cursor' }).expect(400);
      await s.api.post(s.pkgs, {}).expect(400);
      await s.api.post(s.pkgs, { destination: 'claude_code', taskId: '00000000-0000-4000-8000-000000000000' }).expect(404);
    });
  });

  // ---------------------------------------------------------------------------------------
  describe('delivery (manual by default; consent for hosted providers)', () => {
    it('records that the user used the handoff, without claiming it was received', async () => {
      const s = await setup('deliver');
      await seed(s);
      const pkg = await prepare(s);
      const done = (await s.api.post(`/handoff-packages/${pkg.id}/delivered`, { method: 'copied' }).expect(200)).body.data as HandoffPackageDto;
      expect(done).toMatchObject({ status: 'delivered_manually', deliveryMethod: 'copied' });
      expect(done.deliveredAt).not.toBeNull();

      const events = (await s.api.get(`${s.state}/timeline?type=handoff_delivered`).expect(200)).body.data.items;
      expect(events[0].origin).toBe('manual');
      expect(events[0].summary).toMatch(/cannot verify/i);
      const prepared = (await s.api.get(`${s.state}/timeline?type=handoff_prepared`).expect(200)).body.data.items;
      expect(prepared).toHaveLength(1);
    });

    it('does not allow using a superseded version', async () => {
      const s = await setup('superseded');
      await seed(s);
      const v1 = await prepare(s);
      await s.api.post(`${s.state}/items`, { kind: 'note', title: 'change' }).expect(201);
      await prepare(s);
      expect((await s.api.post(`/handoff-packages/${v1.id}/delivered`, { method: 'copied' }).expect(409)).body.error.code).toBe('HANDOFF_SUPERSEDED');
      await s.api.post(`/handoff-packages/${v1.id}/dispatch`, { provider: 'ollama' }).expect(409);
    });

    it('refuses to send to a hosted provider without explicit consent, and sends nothing', async () => {
      const s = await setup('consent');
      await seed(s);
      const pkg = await prepare(s);
      const before = await t.db.db.select().from(taskHandoffs).where(eq(taskHandoffs.projectId, s.projectId));

      for (const provider of ['openai', 'gemini']) {
        const res = await s.api.post(`/handoff-packages/${pkg.id}/dispatch`, { provider }).expect(400);
        expect(res.body.error.code).toBe('EXTERNAL_TRANSMISSION_NOT_CONFIRMED');
        expect(res.body.error.message).toMatch(/third-party/);
      }
      const after = await t.db.db.select().from(taskHandoffs).where(eq(taskHandoffs.projectId, s.projectId));
      expect(after).toHaveLength(before.length);
    });

    it('never claims delivery when a provider is unavailable', async () => {
      const s = await setup('dispatch-fail');
      await seed(s);
      const pkg = await prepare(s);

      // hosted provider with consent but no server API key configured
      const hosted = (await s.api.post(`/handoff-packages/${pkg.id}/dispatch`, { provider: 'openai', confirmExternalTransmission: true }).expect(200)).body.data;
      expect(hosted.deliveryStatus).toBe('dispatch_failed');
      expect(hosted.deliveryNote).toMatch(/OPENAI_API_KEY is not configured/);
      expect(hosted.package.status).toBe('prepared');

      // local Ollama needs no consent but the daemon is unreachable in tests
      const local = (await s.api.post(`/handoff-packages/${pkg.id}/dispatch`, { provider: 'ollama' }).expect(200)).body.data;
      expect(local.deliveryStatus).toBe('dispatch_failed');
      expect(local.package.status).toBe('prepared');
      expect(local.package.taskHandoffId).not.toBeNull(); // the attempt is recorded through the existing handoff history
      const rows = await t.db.db.select().from(taskHandoffs).where(and(eq(taskHandoffs.projectId, s.projectId), eq(taskHandoffs.provider, 'ollama')));
      expect(rows.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('rate limiting', () => {
    it('limits how often handoffs can be prepared per user', async () => {
      const limited = await bootApp({ RATE_LIMIT_ENABLED: 'true' });
      try {
        const u = await registerUser(limited, 'rate');
        const api = client(limited, u.token);
        const projectId = await createProject(limited, u.token, 'Rate');
        let last = 0;
        for (let i = 0; i < 22; i++) {
          last = (await api.post(`/projects/${projectId}/handoff-packages`, { destination: 'generic_markdown' })).status;
        }
        expect(last).toBe(429);
      } finally {
        await limited.close();
      }
    });
  });
});
