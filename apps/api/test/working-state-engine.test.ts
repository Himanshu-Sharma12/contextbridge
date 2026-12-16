import { eq, and } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { workingStateConflicts, workingStateEvents, workingStateItems } from '../src/database/schema';
import {
  type TestApp,
  addMember,
  bootApp,
  client,
  createProject,
  expectConnectedToTestDatabase,
  registerUser,
} from './helpers/working-state-fixtures';

const HASH = (c: string) => c.repeat(64).slice(0, 64);
const SECRET = 'sk_live_abcdefghijklmnopqrstuvwx';

describe('Step 4: Project Working State Engine (real PostgreSQL)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootApp();
  });
  afterAll(async () => t.close());

  it('runs against the dedicated test database, never the development one', async () => {
    await expectConnectedToTestDatabase(t);
  });

  // ---------------------------------------------------------------------------------------
  describe('access control', () => {
    it('lets viewers read but not write, and keeps outsiders out entirely', async () => {
      const owner = await registerUser(t, 'acl-owner');
      const viewer = await registerUser(t, 'acl-viewer');
      const outsider = await registerUser(t, 'acl-out');
      const projectId = await createProject(t, owner.token, 'ACL');
      await addMember(t, owner.token, projectId, viewer.id, 'viewer');

      await client(t, owner.token).get(`/projects/${projectId}/working-state`).expect(200);
      await client(t, viewer.token).get(`/projects/${projectId}/working-state`).expect(200);
      await client(t, viewer.token).get(`/projects/${projectId}/working-state/timeline`).expect(200);

      await client(t, viewer.token).patch(`/projects/${projectId}/working-state`, { summary: 'nope' }).expect(403);
      await client(t, viewer.token)
        .post(`/projects/${projectId}/working-state/items`, { kind: 'note', title: 'nope' })
        .expect(403);
      await client(t, viewer.token)
        .post(`/projects/${projectId}/working-state/ingest`, { note: 'nope', actor: { provider: 'codex' } })
        .expect(403);
      await client(t, viewer.token).post(`/projects/${projectId}/working-state/repository/refresh`).expect(403);

      await client(t, outsider.token).get(`/projects/${projectId}/working-state`).expect(403);
      await client(t, outsider.token).get(`/projects/${projectId}/working-state/timeline`).expect(403);
      await client(t, outsider.token).get(`/projects/${projectId}/handoff-packages`).expect(403);
      await client(t, outsider.token).patch(`/projects/${projectId}/working-state`, { summary: 'x' }).expect(403);
    });

    it('requires authentication', async () => {
      const owner = await registerUser(t, 'noauth');
      const projectId = await createProject(t, owner.token, 'NoAuth');
      const request = (await import('supertest')).default;
      await request(t.app.getHttpServer()).get(`/api/v1/projects/${projectId}/working-state`).expect(401);
      await request(t.app.getHttpServer()).get('/api/v1/handoff-platforms').expect(401);
    });
  });

  // ---------------------------------------------------------------------------------------
  describe('state, tasks and versions', () => {
    it('returns an empty, honest state for a new project', async () => {
      const u = await registerUser(t, 'empty');
      const projectId = await createProject(t, u.token, 'Empty');
      const view = (await client(t, u.token).get(`/projects/${projectId}/working-state`).expect(200)).body.data;
      expect(view).toMatchObject({ version: 0, currentPhase: null, summary: '', activeTask: null, items: [], recentTests: [] });
      expect(view.repository).toMatchObject({ linked: false, lastRefreshStatus: 'never' });
      expect(view.warnings.map((w: { code: string }) => w.code)).toEqual(
        expect.arrayContaining(['no_active_task', 'repo_not_linked', 'no_tests_recorded']),
      );
    });

    it('creates tasks, tracks the active task, and bumps the version on every change', async () => {
      const u = await registerUser(t, 'state');
      const api = client(t, u.token);
      const projectId = await createProject(t, u.token, 'State');
      const base = `/projects/${projectId}/working-state`;

      const task = (await api.post(`${base}/tasks`, { title: 'Add rate limiting', objective: 'Protect public endpoints' }).expect(201)).body.data;
      expect(task.status).toBe('in_progress');

      let view = (await api.get(base).expect(200)).body.data;
      expect(view.activeTask.id).toBe(task.id);
      const v1 = view.version;

      await api.patch(base, { currentPhase: 'Implementation', summary: 'Limiter written; tests pending.', nextAction: 'Write the 429 tests' }).expect(200);
      view = (await api.get(base).expect(200)).body.data;
      expect(view).toMatchObject({ currentPhase: 'Implementation', nextAction: 'Write the 429 tests' });
      expect(view.version).toBeGreaterThan(v1);

      await api.patch(`${base}/tasks/${task.id}`, { status: 'blocked', note: 'Waiting for the DB' }).expect(200);
      view = (await api.get(base).expect(200)).body.data;
      expect(view.activeTask.status).toBe('blocked');
    });

    it('refuses to overwrite a state that changed since it was read (optimistic concurrency)', async () => {
      const u = await registerUser(t, 'occ');
      const api = client(t, u.token);
      const projectId = await createProject(t, u.token, 'OCC');
      const base = `/projects/${projectId}/working-state`;
      await api.patch(base, { summary: 'first' }).expect(200);
      const seen = (await api.get(base)).body.data.version;

      await api.patch(base, { summary: 'second, written by another tool' }).expect(200); // moves the version on
      const stale = await api.patch(base, { summary: 'my stale edit', expectedVersion: seen }).expect(409);
      expect(stale.body.error.code).toBe('STATE_VERSION_CONFLICT');

      const current = (await api.get(base)).body.data;
      expect(current.summary).toBe('second, written by another tool');
      await api.patch(base, { summary: 'now on purpose', expectedVersion: current.version }).expect(200);
    });

    it('validates that the active task and parents belong to the same project', async () => {
      const u = await registerUser(t, 'cross');
      const api = client(t, u.token);
      const p1 = await createProject(t, u.token, 'P1');
      const p2 = await createProject(t, u.token, 'P2');
      const otherTask = (await api.post(`/projects/${p2}/working-state/tasks`, { title: 'Other', objective: 'Other project task' })).body.data;
      await api.patch(`/projects/${p1}/working-state`, { activeTaskId: otherTask.id }).expect(404);
      await api.post(`/projects/${p1}/working-state/items`, { kind: 'subtask', title: 'x1', taskId: otherTask.id }).expect(404);
      const foreignItem = (await api.post(`/projects/${p2}/working-state/items`, { kind: 'subtask', title: 'child of p2' })).body.data.item;
      await api.post(`/projects/${p1}/working-state/items`, { kind: 'subtask', title: 'bad parent', parentItemId: foreignItem.id }).expect(404);
    });

    it('rejects invalid payloads with a clear validation error', async () => {
      const u = await registerUser(t, 'valid');
      const api = client(t, u.token);
      const projectId = await createProject(t, u.token, 'Valid');
      const base = `/projects/${projectId}/working-state`;
      expect((await api.patch(base, {}).expect(400)).body.error.code).toBe('VALIDATION_ERROR');
      await api.post(`${base}/items`, { kind: 'epic', title: 'x' }).expect(400);
      await api.post(`${base}/test-results`, { command: 'pnpm test', outcome: 'maybe' }).expect(400);
      await api.post(`${base}/file-changes`, { files: [{ path: 'a.ts', changeType: 'modified', contentHash: 'not-a-hash' }] }).expect(400);
      await api.post(`${base}/ingest`, { actor: { provider: 'codex' } }).expect(400);
    });
  });

  // ---------------------------------------------------------------------------------------
  describe('work items, tests and provenance', () => {
    it('records items with their origin and shows provenance counts', async () => {
      const u = await registerUser(t, 'items');
      const api = client(t, u.token);
      const projectId = await createProject(t, u.token, 'Items');
      const base = `/projects/${projectId}/working-state`;
      await api.post(`${base}/tasks`, { title: 'Ship the feature', objective: 'End to end' }).expect(201);

      const a = (await api.post(`${base}/items`, { kind: 'subtask', title: 'Write limiter', status: 'completed', origin: 'automatic', actor: { provider: 'Claude_Code', model: 'sonnet' } }).expect(201)).body.data.item;
      const b = (await api.post(`${base}/items`, { kind: 'subtask', title: 'Add docs', origin: 'manual' }).expect(201)).body.data.item;
      expect(a).toMatchObject({ origin: 'automatic', status: 'completed', actor: { provider: 'claude_code', model: 'sonnet' } });
      expect(a.completedAt).not.toBeNull();
      expect(b.origin).toBe('manual');

      const done = (await api.patch(`${base}/items/${b.id}`, { status: 'completed' }).expect(200)).body.data;
      expect(done.completedAt).not.toBeNull();
      const reopened = (await api.patch(`${base}/items/${b.id}`, { status: 'in_progress' }).expect(200)).body.data;
      expect(reopened.completedAt).toBeNull();

      const view = (await api.get(base)).body.data;
      expect(view.items).toHaveLength(2);
      expect(view.provenance.automatic).toBeGreaterThanOrEqual(1);
      expect(view.provenance.manual).toBeGreaterThanOrEqual(1);
    });

    it('records REPORTED test results, surfaces failures, and flags results that may be stale', async () => {
      const u = await registerUser(t, 'tests');
      const api = client(t, u.token);
      const projectId = await createProject(t, u.token, 'Tests');
      const base = `/projects/${projectId}/working-state`;
      await api.post(`${base}/tasks`, { title: 'Verify things', objective: 'Check the work' }).expect(201);

      await api.post(`${base}/test-results`, { command: 'pnpm test', outcome: 'failed', total: 10, passed: 8, failed: 2, summary: '2 failing', origin: 'automatic', actor: { provider: 'codex' } }).expect(201);
      let view = (await api.get(base)).body.data;
      expect(view.recentTests[0]).toMatchObject({ outcome: 'failed', failed: 2, origin: 'automatic' });
      expect(view.warnings.find((w: { code: string }) => w.code === 'tests_failing')?.severity).toBe('critical');

      await api.post(`${base}/test-results`, { command: 'pnpm test', outcome: 'passed', total: 10, passed: 10, failed: 0 }).expect(201);
      view = (await api.get(base)).body.data;
      expect(view.warnings.some((w: { code: string }) => w.code === 'tests_failing')).toBe(false);

      // A file change reported AFTER the passing run makes it possibly stale.
      await new Promise((r) => setTimeout(r, 15));
      await api.post(`${base}/file-changes`, { files: [{ path: 'src/a.ts', changeType: 'modified' }], actor: { provider: 'codex' } }).expect(201);
      view = (await api.get(base)).body.data;
      expect(view.warnings.some((w: { code: string }) => w.code === 'tests_possibly_stale')).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------------------
  describe('duplicate-ingestion prevention', () => {
    it('stores an item once when the same ingestion key is sent again', async () => {
      const u = await registerUser(t, 'dup-item');
      const api = client(t, u.token);
      const projectId = await createProject(t, u.token, 'DupItem');
      const base = `/projects/${projectId}/working-state`;
      const body = { kind: 'subtask', title: 'Same subtask', origin: 'automatic', actor: { provider: 'codex' }, ingestionKey: 'codex-run-0001-a' };

      const first = (await api.post(`${base}/items`, body).expect(201)).body.data;
      const second = (await api.post(`${base}/items`, body).expect(201)).body.data;
      expect(first.duplicate).toBe(false);
      expect(second.duplicate).toBe(true);
      expect(second.item.id).toBe(first.item.id);

      const rows = await t.db.db.select().from(workingStateItems).where(eq(workingStateItems.projectId, projectId));
      expect(rows).toHaveLength(1);
      const events = await t.db.db.select().from(workingStateEvents).where(and(eq(workingStateEvents.projectId, projectId), eq(workingStateEvents.eventType, 'work_item')));
      expect(events).toHaveLength(1);
    });

    it('does not bump the state version for a duplicate', async () => {
      const u = await registerUser(t, 'dup-ver');
      const api = client(t, u.token);
      const projectId = await createProject(t, u.token, 'DupVer');
      const base = `/projects/${projectId}/working-state`;
      const payload = { note: 'Finished the limiter', actor: { provider: 'claude_code' }, ingestionKey: 'cc-session-9-turn-4' };
      const first = (await api.post(`${base}/ingest`, payload).expect(200)).body.data;
      const again = (await api.post(`${base}/ingest`, payload).expect(200)).body.data;
      expect(first).toMatchObject({ duplicate: false, noteRecorded: true });
      expect(again).toMatchObject({ duplicate: true, noteRecorded: false, itemsRecorded: 0 });
      expect(again.stateVersion).toBe(first.stateVersion);
    });

    it('bulk ingest is idempotent across items, tests and files', async () => {
      const u = await registerUser(t, 'dup-bulk');
      const api = client(t, u.token);
      const projectId = await createProject(t, u.token, 'DupBulk');
      const base = `/projects/${projectId}/working-state`;
      const payload = {
        actor: { provider: 'codex', model: 'gpt-x' },
        ingestionKey: 'codex-bulk-77-abcdef',
        items: [{ kind: 'subtask', title: 'Wire guard', status: 'completed' }, { kind: 'blocker', title: 'CI is red' }],
        tests: [{ command: 'pnpm typecheck', outcome: 'passed' }],
        files: [{ path: 'src/guard.ts', changeType: 'added', contentHash: HASH('a') }],
      };
      const first = (await api.post(`${base}/ingest`, payload).expect(200)).body.data;
      expect(first).toMatchObject({ duplicate: false, itemsRecorded: 2, testsRecorded: 1, filesRecorded: 1 });
      const again = (await api.post(`${base}/ingest`, payload).expect(200)).body.data;
      expect(again).toMatchObject({ duplicate: true, itemsRecorded: 0, testsRecorded: 0, filesRecorded: 0 });

      const view = (await api.get(base)).body.data;
      expect(view.items).toHaveLength(2);
      expect(view.recentTests).toHaveLength(1);
      expect(view.recentFileChanges).toHaveLength(1);
    });

    it('recognises a retried automatic delivery even without a key (content fingerprint)', async () => {
      const u = await registerUser(t, 'dup-fp');
      const api = client(t, u.token);
      const projectId = await createProject(t, u.token, 'DupFp');
      const base = `/projects/${projectId}/working-state`;
      const payload = { origin: 'automatic', occurredAt: '2026-12-02T09:00:00.000Z', actor: { provider: 'gemini_cli' }, tests: [{ command: 'pnpm test', outcome: 'passed' }] };
      expect((await api.post(`${base}/ingest`, payload).expect(200)).body.data.testsRecorded).toBe(1);
      expect((await api.post(`${base}/ingest`, payload).expect(200)).body.data).toMatchObject({ duplicate: true, testsRecorded: 0 });
      // A genuine later run (different timestamp) is NOT a duplicate.
      expect((await api.post(`${base}/ingest`, { ...payload, occurredAt: '2026-12-02T09:05:00.000Z' }).expect(200)).body.data.testsRecorded).toBe(1);
    });

    it('does not deduplicate manual entries, so a person can log the same thing twice on purpose', async () => {
      const u = await registerUser(t, 'dup-manual');
      const api = client(t, u.token);
      const projectId = await createProject(t, u.token, 'DupManual');
      const base = `/projects/${projectId}/working-state`;
      await api.post(`${base}/items`, { kind: 'note', title: 'Remember this' }).expect(201);
      await api.post(`${base}/items`, { kind: 'note', title: 'Remember this' }).expect(201);
      expect((await api.get(base)).body.data.items).toHaveLength(2);
    });

    it('survives concurrent identical deliveries: exactly one record is created', async () => {
      const u = await registerUser(t, 'dup-race');
      const api = client(t, u.token);
      const projectId = await createProject(t, u.token, 'DupRace');
      const base = `/projects/${projectId}/working-state`;
      const body = { kind: 'subtask', title: 'Race me', origin: 'automatic', actor: { provider: 'codex' }, ingestionKey: 'race-key-0000001' };
      const results = await Promise.all(Array.from({ length: 6 }, () => api.post(`${base}/items`, body)));
      expect(results.every((r) => r.status === 201)).toBe(true);
      expect(results.filter((r) => r.body.data.duplicate === false)).toHaveLength(1);
      const rows = await t.db.db.select().from(workingStateItems).where(eq(workingStateItems.projectId, projectId));
      expect(rows).toHaveLength(1);
    });

    it('scopes ingestion keys to a project', async () => {
      const u = await registerUser(t, 'dup-scope');
      const api = client(t, u.token);
      const p1 = await createProject(t, u.token, 'ScopeA');
      const p2 = await createProject(t, u.token, 'ScopeB');
      const body = { kind: 'note', title: 'Shared key', origin: 'automatic', actor: { provider: 'codex' }, ingestionKey: 'shared-key-000001' };
      expect((await api.post(`/projects/${p1}/working-state/items`, body).expect(201)).body.data.duplicate).toBe(false);
      expect((await api.post(`/projects/${p2}/working-state/items`, body).expect(201)).body.data.duplicate).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------------------
  describe('secrets never enter the working state', () => {
    it('redacts items, notes, tests, summaries and timeline text', async () => {
      const u = await registerUser(t, 'secrets');
      const api = client(t, u.token);
      const projectId = await createProject(t, u.token, 'Secrets');
      const base = `/projects/${projectId}/working-state`;

      await api.patch(base, { summary: `Deploy with ${SECRET}`, nextAction: `rotate ${SECRET}` }).expect(200);
      await api.post(`${base}/items`, { kind: 'issue', title: `Leaked ${SECRET}`, detail: 'DB_PASSWORD=Sup3rS3cretValue99' }).expect(201);
      await api.post(`${base}/test-results`, { command: `API_KEY=${SECRET} pnpm test`, outcome: 'passed', summary: `used ${SECRET}` }).expect(201);
      await api.post(`${base}/ingest`, { note: `token ${SECRET}`, actor: { provider: 'codex' } }).expect(200);

      const everything = JSON.stringify([
        (await api.get(base)).body.data,
        (await api.get(`${base}/timeline`)).body.data,
      ]);
      expect(everything).not.toContain(SECRET);
      expect(everything).not.toContain('Sup3rS3cretValue99');
      expect(everything).toContain('[REDACTED');
    });
  });

  // ---------------------------------------------------------------------------------------
  describe('unified timeline', () => {
    it('combines state changes with existing handoff, outcome and session flows', async () => {
      const u = await registerUser(t, 'timeline');
      const api = client(t, u.token);
      const projectId = await createProject(t, u.token, 'Timeline');
      const base = `/projects/${projectId}/working-state`;

      const task = (await api.post(`${base}/tasks`, { title: 'Timeline task', objective: 'Exercise every source' }).expect(201)).body.data;
      await api.post(`${base}/items`, { kind: 'decision', title: 'Use Postgres', origin: 'manual' }).expect(201);
      await api.post(`${base}/test-results`, { command: 'pnpm test', outcome: 'passed', origin: 'automatic', actor: { provider: 'codex', model: 'gpt-x' } }).expect(201);
      await api.post(`${base}/file-changes`, { files: [{ path: 'src/a.ts', changeType: 'modified' }], origin: 'automatic', actor: { provider: 'codex', model: 'gpt-x' } }).expect(201);

      await api.post('/sessions/import', { projectId, platformId: 'generic_markdown', title: 'Claude session', rawContent: 'User: Always write tests first.\nAssistant: Understood.' }).expect(201);
      const handoff = (await api.post('/handoffs', { projectId, taskId: task.id, taskTitle: 'Timeline task', objective: 'Exercise every source', provider: 'manual_copy', renderedPrompt: 'A reasonably long prompt body for the timeline test.' }).expect(201)).body.data;
      await api.post('/outcomes', { taskId: task.id, handoffId: handoff.handoff.id, outcome: 'success', summary: 'Everything worked fine', suggestMemories: false }).expect(201);

      const all = (await api.get(`${base}/timeline?limit=100`).expect(200)).body.data;
      const types = all.items.map((e: { eventType: string }) => e.eventType);
      expect(types).toEqual(
        expect.arrayContaining(['task_created', 'work_item', 'test_result', 'file_change', 'session_imported', 'task_handoff', 'outcome_recorded']),
      );
      // newest first
      const times = all.items.map((e: { occurredAt: string }) => Date.parse(e.occurredAt));
      expect([...times].sort((a, b) => b - a)).toEqual(times);

      const codex = (await api.get(`${base}/timeline?provider=codex`).expect(200)).body.data;
      expect(codex.items.length).toBe(2);
      expect(codex.items.every((e: { actor: { provider: string; model: string } }) => e.actor.provider === 'codex' && e.actor.model === 'gpt-x')).toBe(true);

      const onlyTests = (await api.get(`${base}/timeline?type=test_result`).expect(200)).body.data;
      expect(onlyTests.items).toHaveLength(1);
      const byTask = (await api.get(`${base}/timeline?taskId=${task.id}`).expect(200)).body.data;
      expect(byTask.items.length).toBeGreaterThanOrEqual(5);
    });

    it('paginates with a cursor and never repeats an event', async () => {
      const u = await registerUser(t, 'page');
      const api = client(t, u.token);
      const projectId = await createProject(t, u.token, 'Page');
      const base = `/projects/${projectId}/working-state`;
      for (let i = 0; i < 7; i++) {
        await api.post(`${base}/items`, { kind: 'note', title: `note ${i}` }).expect(201);
        await new Promise((r) => setTimeout(r, 4));
      }
      const seen = new Set<string>();
      let before: string | null = null;
      for (let guard = 0; guard < 6; guard++) {
        const page = (await api.get(`${base}/timeline?limit=3${before ? `&before=${encodeURIComponent(before)}` : ''}`).expect(200)).body.data as { items: Array<{ id: string }>; nextBefore: string | null };
        for (const e of page.items) {
          expect(seen.has(e.id)).toBe(false);
          seen.add(e.id);
        }
        before = page.nextBefore;
        if (!before) break;
      }
      expect(seen.size).toBe(7);
    });
  });

  // ---------------------------------------------------------------------------------------
  describe('conflicts between AI tools (detected, never silently resolved)', () => {
    const report = (api: ReturnType<typeof client>, projectId: string, provider: string, files: unknown[], extra: Record<string, unknown> = {}) =>
      api.post(`/projects/${projectId}/working-state/file-changes`, { files, actor: { provider, sessionId: undefined }, origin: 'automatic', ...extra });

    it('confirms divergent edits when two tools edit the same file from the same base', async () => {
      const u = await registerUser(t, 'conf-div');
      const api = client(t, u.token);
      const projectId = await createProject(t, u.token, 'ConfDiv');

      const a = await report(api, projectId, 'claude_code', [{ path: 'src/app.ts', changeType: 'modified', baseHash: HASH('0'), contentHash: HASH('a') }]).expect(201);
      expect(a.body.data.conflicts).toHaveLength(0);
      const b = await report(api, projectId, 'codex', [{ path: 'src/app.ts', changeType: 'modified', baseHash: HASH('0'), contentHash: HASH('b') }]).expect(201);
      expect(b.body.data.conflicts).toHaveLength(1);
      expect(b.body.data.conflicts[0]).toMatchObject({ kind: 'divergent_edits', severity: 'confirmed', status: 'open', filePath: 'src/app.ts' });

      const view = (await api.get(`/projects/${projectId}/working-state`)).body.data;
      expect(view.openConflicts).toHaveLength(1);
      expect(view.warnings.find((w: { code: string }) => w.code === 'open_conflicts')?.severity).toBe('critical');
    });

    it('does not flag a clean sequential hand-over where the second tool built on the first', async () => {
      const u = await registerUser(t, 'conf-seq');
      const api = client(t, u.token);
      const projectId = await createProject(t, u.token, 'ConfSeq');
      await report(api, projectId, 'claude_code', [{ path: 'src/app.ts', changeType: 'modified', baseHash: HASH('0'), contentHash: HASH('a') }]).expect(201);
      const b = await report(api, projectId, 'codex', [{ path: 'src/app.ts', changeType: 'modified', baseHash: HASH('a'), contentHash: HASH('b') }]).expect(201);
      expect(b.body.data.conflicts).toHaveLength(0);
    });

    it('raises a potential conflict when tools touch the same file without reporting hashes', async () => {
      const u = await registerUser(t, 'conf-pot');
      const api = client(t, u.token);
      const projectId = await createProject(t, u.token, 'ConfPot');
      await report(api, projectId, 'claude_code', [{ path: 'src/x.ts', changeType: 'modified' }]).expect(201);
      const b = await report(api, projectId, 'gemini', [{ path: 'src/x.ts', changeType: 'modified' }]).expect(201);
      expect(b.body.data.conflicts[0]).toMatchObject({ kind: 'concurrent_tools', severity: 'potential' });
    });

    it('does not duplicate a live conflict when more changes arrive', async () => {
      const u = await registerUser(t, 'conf-idem');
      const api = client(t, u.token);
      const projectId = await createProject(t, u.token, 'ConfIdem');
      await report(api, projectId, 'claude_code', [{ path: 'src/y.ts', changeType: 'modified' }]).expect(201);
      await report(api, projectId, 'codex', [{ path: 'src/y.ts', changeType: 'modified' }]).expect(201);
      await new Promise((r) => setTimeout(r, 5));
      await report(api, projectId, 'claude_code', [{ path: 'src/y.ts', changeType: 'modified' }]).expect(201);
      const live = await t.db.db.select().from(workingStateConflicts).where(and(eq(workingStateConflicts.projectId, projectId), eq(workingStateConflicts.filePath, 'src/y.ts'), eq(workingStateConflicts.kind, 'concurrent_tools')));
      expect(live).toHaveLength(1);
    });

    it('leaves conflicts open until a person acts, and records who and why', async () => {
      const owner = await registerUser(t, 'conf-own');
      const viewer = await registerUser(t, 'conf-view');
      const api = client(t, owner.token);
      const projectId = await createProject(t, owner.token, 'ConfHuman');
      await addMember(t, owner.token, projectId, viewer.id, 'viewer');
      await report(api, projectId, 'claude_code', [{ path: 'src/z.ts', changeType: 'modified', baseHash: HASH('0'), contentHash: HASH('a') }]).expect(201);
      const conflict = (await report(api, projectId, 'codex', [{ path: 'src/z.ts', changeType: 'modified', baseHash: HASH('0'), contentHash: HASH('b') }]).expect(201)).body.data.conflicts[0];

      // nothing resolves it automatically, however much time or activity passes
      await api.post(`/projects/${projectId}/working-state/ingest`, { note: 'more progress', actor: { provider: 'codex' } }).expect(200);
      let list = (await api.get(`/projects/${projectId}/working-state/conflicts`)).body.data;
      expect(list.find((c: { id: string }) => c.id === conflict.id).status).toBe('open');

      await client(t, viewer.token).patch(`/projects/${projectId}/working-state/conflicts/${conflict.id}`, { status: 'resolved' }).expect(403);
      const ack = (await api.patch(`/projects/${projectId}/working-state/conflicts/${conflict.id}`, { status: 'acknowledged', note: 'looking at it' }).expect(200)).body.data;
      expect(ack.status).toBe('acknowledged');
      expect(ack.resolvedAt).toBeNull();
      const resolved = (await api.patch(`/projects/${projectId}/working-state/conflicts/${conflict.id}`, { status: 'resolved', note: 'merged by hand' }).expect(200)).body.data;
      expect(resolved).toMatchObject({ status: 'resolved', resolutionNote: 'merged by hand' });
      expect(resolved.resolvedAt).not.toBeNull();

      list = (await api.get(`/projects/${projectId}/working-state/conflicts`)).body.data;
      expect(list.find((c: { id: string }) => c.id === conflict.id).status).toBe('resolved');
      expect((await api.get(`/projects/${projectId}/working-state`)).body.data.openConflicts).toHaveLength(0);
      const timeline = (await api.get(`/projects/${projectId}/working-state/timeline?limit=50`)).body.data.items.map((e: { eventType: string }) => e.eventType);
      expect(timeline).toEqual(expect.arrayContaining(['conflict_detected', 'conflict_updated']));
    });

    it('does not re-raise a resolved conflict when later activity re-scans the same file history', async () => {
      const u = await registerUser(t, 'conf-stay-resolved');
      const api = client(t, u.token);
      const projectId = await createProject(t, u.token, 'ConfStay');
      await report(api, projectId, 'claude_code', [{ path: 'src/stay.ts', changeType: 'modified', baseHash: HASH('0'), contentHash: HASH('a') }]).expect(201);
      const first = (await report(api, projectId, 'codex', [{ path: 'src/stay.ts', changeType: 'modified', baseHash: HASH('0'), contentHash: HASH('b') }]).expect(201)).body.data.conflicts[0];
      await api.patch(`/projects/${projectId}/working-state/conflicts/${first.id}`, { status: 'resolved', note: 'handled' }).expect(200);

      // Later changes to the same file (by the same tool that was already involved) re-scan the history.
      await new Promise((r) => setTimeout(r, 15));
      const later = await report(api, projectId, 'codex', [{ path: 'src/stay.ts', changeType: 'modified', baseHash: HASH('b'), contentHash: HASH('c') }]).expect(201);
      expect(later.body.data.conflicts).toHaveLength(0);
      expect((await api.get(`/projects/${projectId}/working-state`)).body.data.openConflicts).toHaveLength(0);
      const live = await t.db.db.select().from(workingStateConflicts).where(and(eq(workingStateConflicts.projectId, projectId), eq(workingStateConflicts.status, 'open')));
      expect(live).toHaveLength(0);
    });

    it('raises a NEW conflict when another divergent edit happens after a resolution', async () => {
      const u = await registerUser(t, 'conf-again');
      const api = client(t, u.token);
      const projectId = await createProject(t, u.token, 'ConfAgain');
      await report(api, projectId, 'claude_code', [{ path: 'src/q.ts', changeType: 'modified', baseHash: HASH('0'), contentHash: HASH('a') }]).expect(201);
      const first = (await report(api, projectId, 'codex', [{ path: 'src/q.ts', changeType: 'modified', baseHash: HASH('0'), contentHash: HASH('b') }]).expect(201)).body.data.conflicts[0];
      await api.patch(`/projects/${projectId}/working-state/conflicts/${first.id}`, { status: 'resolved' }).expect(200);

      await new Promise((r) => setTimeout(r, 15));
      const again = await report(api, projectId, 'gemini', [{ path: 'src/q.ts', changeType: 'modified', baseHash: HASH('0'), contentHash: HASH('c') }]).expect(201);
      expect(again.body.data.conflicts.length).toBeGreaterThanOrEqual(1);
    });

    it('is isolated per project', async () => {
      const u = await registerUser(t, 'conf-iso');
      const api = client(t, u.token);
      const p1 = await createProject(t, u.token, 'IsoA');
      const p2 = await createProject(t, u.token, 'IsoB');
      await report(api, p1, 'claude_code', [{ path: 'src/same.ts', changeType: 'modified' }]).expect(201);
      const other = await report(api, p2, 'codex', [{ path: 'src/same.ts', changeType: 'modified' }]).expect(201);
      expect(other.body.data.conflicts).toHaveLength(0);
    });
  });
});
