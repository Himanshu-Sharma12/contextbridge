import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { workflowNodeStates, workflowVersions } from '../src/database/schema';
import {
  type TestApp,
  addMember,
  bootApp,
  client,
  createProject,
  createScanRoot,
  expectConnectedToTestDatabase,
  git,
  initGitRepoIn,
  registerUser,
  writeFile,
} from './helpers/working-state-fixtures';

const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const ALL_FILES = ['CONTEXTBRIDGE_WORKFLOW.md', 'workflow.json', 'PROJECT_INTELLIGENCE.md', 'PERSONAL_CODING_DNA.md', 'AI_TOKEN_USAGE.md', 'AI_TOKEN_USAGE.json'];

/** Adds a small, real monorepo to a committed git repository. */
function makeMonorepo(repo: string) {
  writeFile(repo, 'package.json', JSON.stringify({ name: 'shop', private: true, workspaces: ['apps/*', 'packages/*'], scripts: { test: 'vitest run' } }));
  writeFile(repo, 'apps/api/package.json', JSON.stringify({ name: '@shop/api', dependencies: { '@shop/shared': 'workspace:*', '@nestjs/core': '^10.0.0', express: '^4.0.0' } }));
  writeFile(repo, 'apps/api/src/users.controller.ts', "import { Controller, Get, Post } from '@nestjs/common';\n@Controller('users')\nexport class UsersController {\n  @Get()\n  list() { return []; }\n  @Post()\n  create() { return {}; }\n}\n");
  writeFile(repo, 'apps/api/test/users.test.ts', "import { it } from 'vitest';\nit('works', () => {});\n");
  writeFile(repo, 'apps/web/package.json', JSON.stringify({ name: '@shop/web', dependencies: { react: '^18.0.0', '@shop/shared': 'workspace:*' } }));
  writeFile(repo, 'apps/web/src/App.tsx', 'export function App() { return null; }\n');
  writeFile(repo, 'packages/shared/package.json', JSON.stringify({ name: '@shop/shared' }));
  writeFile(repo, 'packages/shared/src/index.ts', 'export const x = 1;\n');
  writeFile(repo, 'apps/api/migrations/0001_init.sql', 'CREATE TABLE users (id uuid primary key);\n');
  writeFile(repo, '.github/workflows/ci.yml', 'name: CI\non: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: pnpm test\n');
  writeFile(repo, 'README.md', '# Shop\n\n## Overview\nA small shop.\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'monorepo layout');
}

describe('Step 5: Interactive Project Workflow (real PostgreSQL and git repository)', () => {
  let t: TestApp;
  let scanRoot = '';
  let repo = '';

  beforeAll(async () => {
    scanRoot = createScanRoot();
    repo = initGitRepoIn(scanRoot, 'shop');
    makeMonorepo(repo);
    t = await bootApp({ PROJECT_SCAN_ROOTS: scanRoot, PROJECT_EXPORT_WRITE_ENABLED: 'true' });
    t.tempDirs.push(scanRoot);
  });
  afterAll(async () => t.close());

  async function linkedProject(label: string) {
    const u = await registerUser(t, label);
    const api = client(t, u.token);
    const projectId = await createProject(t, u.token, label);
    await api.put(`/projects/${projectId}/working-state/repository`, { localPath: repo }).expect(200);
    return { u, api, projectId, wf: `/projects/${projectId}/workflow`, ws: `/projects/${projectId}/working-state` };
  }
  const key = (k: string) => encodeURIComponent(k);

  it('runs against the dedicated test database, never the development one', async () => {
    await expectConnectedToTestDatabase(t);
  });

  describe('access control', () => {
    it('lets viewers read the workflow but not change it, and keeps outsiders out', async () => {
      const owner = await registerUser(t, 'wf-own');
      const viewer = await registerUser(t, 'wf-view');
      const outsider = await registerUser(t, 'wf-out');
      const projectId = await createProject(t, owner.token, 'ACL');
      await addMember(t, owner.token, projectId, viewer.id, 'viewer');
      const wf = `/projects/${projectId}/workflow`;
      await client(t, viewer.token).get(wf).expect(200);
      await client(t, viewer.token).get(`${wf}/versions`).expect(200);
      await client(t, viewer.token).post(`${wf}/preview`, {}).expect(403);
      await client(t, viewer.token).post(`${wf}/versions`, { expectedHash: 'a'.repeat(64) }).expect(403);
      await client(t, viewer.token).post(`${wf}/tasks`, { title: 'Nope task', objective: 'Not allowed' }).expect(403);
      await client(t, viewer.token).post(`${wf}/export/preview`, {}).expect(403);
      await client(t, viewer.token).post(`${wf}/export`, { confirmWrite: true, files: [{ name: 'workflow.json', overwrite: false, contentHash: 'a'.repeat(64) }] }).expect(403);
      for (const call of [
        () => client(t, outsider.token).get(wf),
        () => client(t, outsider.token).get(`${wf}/versions`),
        () => client(t, outsider.token).post(`${wf}/preview`, {}),
        () => client(t, outsider.token).post(`${wf}/tasks`, { title: 'Nope task', objective: 'Not allowed' }),
      ]) {
        await call().expect(403);
      }
      const request = (await import('supertest')).default;
      await request(t.app.getHttpServer()).get(`/api/v1${wf}`).expect(401);
    });
  });

  describe('workflow generation from real evidence', () => {
    it('is honest and empty for a project with no repository and no tasks', async () => {
      const u = await registerUser(t, 'wf-empty');
      const projectId = await createProject(t, u.token, 'Empty');
      const g = (await client(t, u.token).get(`/projects/${projectId}/workflow`).expect(200)).body.data;
      expect(g.nodes).toEqual([]);
      expect(g.edges).toEqual([]);
      expect(g.gaps.map((x: { code: string }) => x.code)).toEqual(expect.arrayContaining(['no_evidence', 'no_repository_analysis', 'repository_not_linked', 'no_tasks']));
    });

    it('derives modules, API routes, database, CI and workspace dependencies from the real repository — and invents nothing completed', async () => {
      const { api, wf } = await linkedProject('wf-gen');
      const preview = (await api.post(`${wf}/preview`, {}).expect(200)).body.data;
      expect(preview.refresh.analysis.performed).toBe(true);
      const g = preview.candidate;
      const keys: string[] = g.nodes.map((n: { key: string }) => n.key);
      expect(keys).toEqual(expect.arrayContaining(['module:apps/api', 'module:apps/web', 'module:packages/shared', 'api:routes', 'integration:ci']));
      expect(g.nodes.find((n: { key: string }) => n.key === 'api:routes').evidence.map((e: { ref: string }) => e.ref)).toEqual(expect.arrayContaining(['GET /users', 'POST /users']));

      // module dependencies come from real package.json files
      const apiNode = g.nodes.find((n: { key: string }) => n.key === 'module:apps/api');
      expect(apiNode.dependsOn).toContain('module:packages/shared');
      expect(g.edges.some((e: { kind: string; from: string; to: string }) => e.kind === 'workspace_dependency' && e.from === 'module:packages/shared' && e.to === 'module:apps/web')).toBe(true);

      // nothing is invented as completed
      expect(g.progress.completed).toBe(0);
      for (const n of g.nodes.filter((x: { kind: string }) => ['module', 'api', 'database', 'integration'].includes(x.kind))) {
        expect(n.status, n.key).toBe('needs_verification');
        expect(n.verification.state).toBe('detected');
      }
      // every node carries a stated basis, and every edge refers to real nodes
      for (const n of g.nodes) expect(n.statusBasis.length, n.key).toBeGreaterThan(5);
      const set = new Set(keys);
      for (const e of g.edges) {
        expect(set.has(e.from), `edge from ${e.from}`).toBe(true);
        expect(set.has(e.to), `edge to ${e.to}`).toBe(true);
      }
      // the live view is built without saving anything
      const live = (await api.get(wf).expect(200)).body.data;
      expect(live.nodes.length).toBeGreaterThan(0);
      expect((await api.get(`${wf}/versions`).expect(200)).body.data).toEqual([]);
    });

    it('never modifies the repository (read-only analysis)', async () => {
      const { api, wf } = await linkedProject('wf-ro');
      const before = git(repo, 'status', '--porcelain') + git(repo, 'rev-parse', 'HEAD');
      await api.post(`${wf}/preview`, {}).expect(200);
      await api.get(wf).expect(200);
      expect(git(repo, 'status', '--porcelain') + git(repo, 'rev-parse', 'HEAD')).toBe(before);
    });
  });

  describe('status, verification and Step 4 working state (no duplicate task tracking)', () => {
    it('a task created in the workflow IS a Step 4 task, and edits flow both ways', async () => {
      const { api, wf, ws } = await linkedProject('wf-task');
      const created = (await api.post(`${wf}/tasks`, { title: 'Add billing', objective: 'Stripe checkout', phaseKey: 'phase:backend' }).expect(201)).body.data;
      const taskId = created.taskId ?? created.node?.taskId;
      expect(taskId).toBeTruthy();
      const step4 = (await api.get(ws)).body.data;
      expect(JSON.stringify(step4)).toContain('Add billing');

      // status change through the workflow reaches the Step 4 task
      await api.patch(`${wf}/nodes/${key(`task:${taskId}`)}`, { status: 'in_progress' }).expect(200);
      const g = (await api.get(wf)).body.data;
      expect(g.nodes.find((n: { key: string }) => n.key === `task:${taskId}`)).toMatchObject({ status: 'in_progress', phaseKey: 'phase:backend' });
      expect(JSON.stringify((await api.get(ws)).body.data)).toMatch(/in_progress/);

      // a Step 4 test report changes the workflow
      await api.post(`${ws}/test-results`, { command: 'pnpm test', outcome: 'failed', total: 3, passed: 2, failed: 1, taskId }).expect(201);
      const g2 = (await api.get(wf)).body.data;
      expect(g2.nodes.some((n: { key: string; status: string }) => n.key.startsWith('verification:') && n.status === 'blocked')).toBe(true);
    });

    it('separates MANUAL completion, TESTS PASSING and INDEPENDENT verification for a task', async () => {
      const { api, wf, ws } = await linkedProject('wf-verify');
      const taskId = (await api.post(`${wf}/tasks`, { title: 'Ship checkout', objective: 'Checkout page' }).expect(201)).body.data.taskId;
      await api.patch(`${wf}/nodes/${key(`task:${taskId}`)}`, { status: 'completed' }).expect(200);
      const task = async () => (await api.get(wf)).body.data.nodes.find((x: { key: string }) => x.key === `task:${taskId}`);
      expect(await task()).toMatchObject({ status: 'completed', verification: { state: 'manually_marked' } });

      // a passing run typed in by hand: tests passing, but explicitly NOT independent
      await api.post(`${ws}/test-results`, { command: 'pnpm test', outcome: 'passed', total: 5, passed: 5, failed: 0, taskId }).expect(201);
      let n = await task();
      expect(n).toMatchObject({ status: 'completed', verification: { state: 'tests_passing' } });
      expect(n.verification.remaining.join(' ')).toMatch(/entered by hand/);
      expect(n.verification.remaining.join(' ')).toMatch(/not tied to a commit/);
      expect(n.verification.remaining.join(' ')).toMatch(/No file changes are recorded/);
      expect(n.verification.tested[0]).toMatch(/pnpm test — passed \(5 of 5\)/);

      // a failing run revokes it
      await api.post(`${ws}/test-results`, { command: 'pnpm test', outcome: 'failed', total: 5, passed: 4, failed: 1, taskId }).expect(201);
      n = await task();
      expect(n).toMatchObject({ status: 'needs_verification', verification: { state: 'failed' } });
    });

    it('independently verifies a MODULE only with a scoped, tool-reported, commit-bound passing run — and loses it when it fails or goes stale', async () => {
      const { api, wf, ws } = await linkedProject('wf-independent');
      await api.post(`${wf}/preview`, {}).expect(200); // refresh repository + analysis
      const head = git(repo, 'rev-parse', 'HEAD');
      const mod = async () => (await api.get(wf)).body.data.nodes.find((x: { key: string }) => x.key === 'module:apps/api');
      expect(await mod()).toMatchObject({ status: 'needs_verification', verification: { state: 'detected' } });
      expect((await mod()).summary).toMatch(/test file\(s\) under it/); // test files exist...

      // ...and a project-wide passing run still does not make it independent
      await api.post(`${ws}/test-results`, { command: 'pnpm test', outcome: 'passed', total: 9, passed: 9, failed: 0, commitSha: head, origin: 'automatic', actor: { provider: 'codex' } }).expect(201);
      let n = await mod();
      expect(n).toMatchObject({ status: 'needs_verification', verification: { state: 'tests_passing' } });
      expect(n.verification.remaining.join(' ')).toMatch(/No recorded run is scoped to module apps\/api/);

      // a hand-typed scoped run is not enough either
      await api.post(`${ws}/test-results`, { command: 'pnpm --filter @shop/api test', outcome: 'passed', total: 4, passed: 4, failed: 0, commitSha: head }).expect(201);
      n = await mod();
      expect(n.verification.state).toBe('tests_passing');
      expect(n.verification.remaining.join(' ')).toMatch(/entered by hand/);

      // the real thing: scoped + tool-reported + commit-bound + clean tree
      await api.post(`${ws}/test-results`, { command: 'pnpm --filter @shop/api test', outcome: 'passed', total: 4, passed: 4, failed: 0, commitSha: head, origin: 'automatic', actor: { provider: 'codex' } }).expect(201);
      n = await mod();
      expect(n).toMatchObject({ status: 'completed', verification: { state: 'independently_verified', remaining: [] } });
      expect(n.verification.tested[0]).toMatch(/pnpm --filter @shop\/api test — passed \(4 of 4\), reported by a tool at commit /);
      const g = (await api.get(wf)).body.data;
      expect(g.progress.independentlyVerified).toBeGreaterThanOrEqual(1);
      const savedPreview = (await api.post(`${wf}/preview`, {}).expect(200)).body.data;
      await api.post(`${wf}/versions`, { expectedHash: savedPreview.expectedHash }).expect(201);

      // a later failing run removes the verified state immediately
      await new Promise((r) => setTimeout(r, 15));
      await api.post(`${ws}/test-results`, { command: 'pnpm --filter @shop/api test', outcome: 'failed', total: 4, passed: 3, failed: 1, commitSha: head, origin: 'automatic', actor: { provider: 'codex' } }).expect(201);
      n = await mod();
      expect(n).toMatchObject({ status: 'needs_verification', verification: { state: 'failed' } });

      // the next preview reports the lost verification before anything is saved
      const next = (await api.post(`${wf}/preview`, {}).expect(200)).body.data;
      expect(next.diff.lostVerification.map((c: { key: string }) => c.key)).toContain('module:apps/api');

      // fixed again, then a file change reported afterwards makes it stale
      await new Promise((r) => setTimeout(r, 15));
      await api.post(`${ws}/test-results`, { command: 'pnpm --filter @shop/api test', outcome: 'passed', total: 5, passed: 5, failed: 0, commitSha: head, origin: 'automatic', actor: { provider: 'codex' } }).expect(201);
      expect((await mod()).verification.state).toBe('independently_verified');
      await new Promise((r) => setTimeout(r, 15));
      await api.post(`${ws}/file-changes`, { files: [{ path: 'apps/api/src/users.controller.ts', changeType: 'modified' }], actor: { provider: 'codex' } }).expect(201);
      n = await mod();
      expect(n).toMatchObject({ status: 'needs_verification', verification: { state: 'needs_verification' } });
      expect(n.verification.remaining.join(' ')).toMatch(/possibly stale/);
    });

    it('rejects setting needs_verification by hand and unknown nodes', async () => {
      const { api, wf } = await linkedProject('wf-reject');
      await api.post(`${wf}/preview`, {}).expect(200);
      await api.patch(`${wf}/nodes/${key('module:apps/api')}`, { status: 'needs_verification' }).expect(400);
      await api.patch(`${wf}/nodes/${key('module:does/not/exist')}`, { status: 'completed' }).expect(404);
      await api.get(`${wf}/nodes/${key('module:does/not/exist')}`).expect(404);
    });

    it('lets a person mark a DERIVED node, shown as manual and stored only as an override', async () => {
      const { api, wf, projectId } = await linkedProject('wf-derived');
      await api.post(`${wf}/preview`, {}).expect(200); // analysis creates the derived nodes
      await api.patch(`${wf}/nodes/${key('module:apps/web')}`, { status: 'completed', note: 'Reviewed manually' }).expect(200);
      const n = (await api.get(wf)).body.data.nodes.find((x: { key: string }) => x.key === 'module:apps/web');
      expect(n).toMatchObject({ status: 'completed', manualStatus: 'completed', note: 'Reviewed manually', verification: { state: 'manually_marked' } });
      const rows = await t.db.db.select().from(workflowNodeStates).where(and(eq(workflowNodeStates.projectId, projectId), eq(workflowNodeStates.nodeKey, 'module:apps/web')));
      expect(rows).toHaveLength(1);
      expect(rows[0]?.manualStatus).toBe('completed');
      // clearing the override returns to detected evidence
      await api.patch(`${wf}/nodes/${key('module:apps/web')}`, { status: null }).expect(200);
      const cleared = (await api.get(wf)).body.data.nodes.find((x: { key: string }) => x.key === 'module:apps/web');
      expect(cleared.status).toBe('needs_verification');
    });

    it('records blockers as Step 4 items and shows the task as blocked', async () => {
      const { api, wf } = await linkedProject('wf-block');
      const taskId = (await api.post(`${wf}/tasks`, { title: 'Wire emails', objective: 'Send receipts' }).expect(201)).body.data.taskId;
      await api.post(`${wf}/nodes/${key(`task:${taskId}`)}/blockers`, { title: 'Waiting on SMTP credentials', detail: 'Ops owns them' }).expect(201);
      const g = (await api.get(wf)).body.data;
      expect(g.nodes.find((n: { key: string }) => n.key === `task:${taskId}`).status).toBe('blocked');
      expect(g.nodes.some((n: { kind: string; title: string }) => n.kind === 'blocker' && n.title.includes('SMTP'))).toBe(true);
      const detail = (await api.get(`${wf}/nodes/${key(`task:${taskId}`)}`).expect(200)).body.data;
      expect(detail.node.key).toBe(`task:${taskId}`);
      expect(Array.isArray(detail.suggestedActions)).toBe(true);
    });
  });

  describe('dependencies', () => {
    it('stores user dependencies, reports what a node waits on, and rejects cycles, self and phase targets', async () => {
      const { api, wf } = await linkedProject('wf-deps');
      const a = (await api.post(`${wf}/tasks`, { title: 'Design schema', objective: 'Tables' }).expect(201)).body.data.taskId;
      const b = (await api.post(`${wf}/tasks`, { title: 'Build API', objective: 'Endpoints' }).expect(201)).body.data.taskId;
      await api.put(`${wf}/nodes/${key(`task:${b}`)}/dependencies`, { dependsOn: [`task:${a}`] }).expect(200);
      let g = (await api.get(wf)).body.data;
      const nb = g.nodes.find((n: { key: string }) => n.key === `task:${b}`);
      expect(nb.dependsOn).toEqual([`task:${a}`]);
      expect(nb.waitingOn).toEqual([`task:${a}`]);
      expect(g.edges.some((e: { kind: string; from: string; to: string }) => e.kind === 'depends_on' && e.from === `task:${a}` && e.to === `task:${b}`)).toBe(true);

      // cycle, self, phase and unknown targets are refused
      const cyc = await api.put(`${wf}/nodes/${key(`task:${a}`)}/dependencies`, { dependsOn: [`task:${b}`] });
      expect(cyc.status).toBe(400);
      expect(JSON.stringify(cyc.body)).toContain('WORKFLOW_DEPENDENCY_CYCLE');
      await api.put(`${wf}/nodes/${key(`task:${a}`)}/dependencies`, { dependsOn: [`task:${a}`] }).expect(400);
      await api.put(`${wf}/nodes/${key(`task:${a}`)}/dependencies`, { dependsOn: ['phase:work'] }).expect(400);
      await api.put(`${wf}/nodes/${key(`task:${a}`)}/dependencies`, { dependsOn: ['task:00000000-0000-4000-8000-000000000000'] }).expect(404);

      // once the dependency completes, nothing is waited on
      await api.patch(`${wf}/nodes/${key(`task:${a}`)}`, { status: 'completed' }).expect(200);
      g = (await api.get(wf)).body.data;
      expect(g.nodes.find((n: { key: string }) => n.key === `task:${b}`).waitingOn).toEqual([]);
      // clearing
      await api.put(`${wf}/nodes/${key(`task:${b}`)}/dependencies`, { dependsOn: [] }).expect(200);
      expect((await api.get(wf)).body.data.nodes.find((n: { key: string }) => n.key === `task:${b}`).dependsOn).toEqual([]);
    });
  });

  describe('regeneration: preview, diff, confirm, versions', () => {
    it('shows a diff before anything is saved, saves only on confirmation, and never silently overwrites', async () => {
      const { api, wf, projectId } = await linkedProject('wf-versions');
      const first = (await api.post(`${wf}/preview`, {}).expect(200)).body.data;
      expect(first.diff.hasChanges).toBe(true);
      expect(first.canSave).toBe(true);
      expect((await api.get(`${wf}/versions`)).body.data).toEqual([]); // preview saved nothing
      expect(await t.db.db.select().from(workflowVersions).where(eq(workflowVersions.projectId, projectId))).toHaveLength(0);

      const v1 = (await api.post(`${wf}/versions`, { expectedHash: first.expectedHash, summary: 'Initial' }).expect(201)).body.data;
      expect(v1).toMatchObject({ version: 1, summary: 'Initial' });
      expect(v1.contentHash).toBe(first.candidate.contentHash);

      // identical data: nothing to save
      const same = (await api.post(`${wf}/preview`, {}).expect(200)).body.data;
      expect(same.diff.hasChanges).toBe(false);
      expect(same.canSave).toBe(false);
      const dup = await api.post(`${wf}/versions`, { expectedHash: same.expectedHash });
      expect(dup.status).toBe(409);
      expect(JSON.stringify(dup.body)).toContain('WORKFLOW_UNCHANGED');
      expect((await api.get(`${wf}/versions`)).body.data).toHaveLength(1);

      // new evidence → diff identifies it
      const t1 = (await api.post(`${wf}/tasks`, { title: 'Brand new work', objective: 'Appears in the next diff' }).expect(201)).body.data.taskId;
      const next = (await api.post(`${wf}/preview`, {}).expect(200)).body.data;
      expect(next.diff.added.map((n: { title: string }) => n.title)).toContain('Brand new work');
      expect(next.diff.from.version).toBe(1);

      // the data moves on between preview and confirm → refused, nothing saved
      await api.patch(`${wf}/nodes/${key(`task:${t1}`)}`, { status: 'blocked' }).expect(200);
      const stale = await api.post(`${wf}/versions`, { expectedHash: next.expectedHash });
      expect(stale.status).toBe(409);
      expect(JSON.stringify(stale.body)).toContain('WORKFLOW_PREVIEW_STALE');
      expect((await api.get(`${wf}/versions`)).body.data).toHaveLength(1);

      const fresh = (await api.post(`${wf}/preview`, {}).expect(200)).body.data;
      const v2 = (await api.post(`${wf}/versions`, { expectedHash: fresh.expectedHash }).expect(201)).body.data;
      expect(v2.version).toBe(2);
      expect(v2.diffFromPrevious.added.map((n: { title: string }) => n.title)).toContain('Brand new work');

      // v1 is immutable history
      const old = (await api.get(`${wf}/versions/1`).expect(200)).body.data;
      expect(old.contentHash).toBe(v1.contentHash);
      expect(old.graph.nodes.some((n: { title: string }) => n.title === 'Brand new work')).toBe(false);
      const list = (await api.get(`${wf}/versions`)).body.data;
      expect(list.map((v: { version: number }) => v.version)).toEqual([2, 1]);
      await api.get(`${wf}/versions/99`).expect(404);

      // comparing versions, and a version against the live workflow
      const cmp = (await api.get(`${wf}/diff?from=1&to=2`).expect(200)).body.data;
      expect(cmp.added.map((n: { title: string }) => n.title)).toContain('Brand new work');
      await api.patch(`${wf}/nodes/${key(`task:${t1}`)}`, { status: 'completed' }).expect(200);
      const live = (await api.get(`${wf}/diff?from=2`).expect(200)).body.data;
      expect(live.newlyCompleted.map((n: { title: string }) => n.title)).toContain('Brand new work');
      await api.get(`${wf}/diff?from=0`).expect(400);
      await api.get(`${wf}/diff?from=77`).expect(404);
    });

    it('preserves manual tasks, manual statuses and user dependencies across regeneration', async () => {
      const { api, wf } = await linkedProject('wf-preserve');
      await api.post(`${wf}/preview`, {}).expect(200); // analysis creates the derived nodes
      const manual = (await api.post(`${wf}/tasks`, { title: 'My manual task', objective: 'Written by a person' }).expect(201)).body.data.taskId;
      await api.patch(`${wf}/nodes/${key('module:apps/api')}`, { status: 'in_progress', note: 'Working on it' }).expect(200);
      await api.put(`${wf}/nodes/${key('module:apps/web')}/dependencies`, { dependsOn: [`task:${manual}`] }).expect(200);
      const p1 = (await api.post(`${wf}/preview`, {}).expect(200)).body.data;
      await api.post(`${wf}/versions`, { expectedHash: p1.expectedHash }).expect(201);

      // the repository changes; regenerate
      writeFile(repo, 'apps/api/src/orders.controller.ts', "import { Controller, Get } from '@nestjs/common';\n@Controller('orders')\nexport class OrdersController {\n  @Get()\n  list() { return []; }\n}\n");
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '-m', 'add orders');
      try {
        const p2 = (await api.post(`${wf}/preview`, {}).expect(200)).body.data;
        const keys = p2.candidate.nodes.map((n: { key: string }) => n.key);
        expect(keys).toContain(`task:${manual}`);
        const web = p2.candidate.nodes.find((n: { key: string }) => n.key === 'module:apps/web');
        expect(web.dependsOn).toContain(`task:${manual}`);
        const apiMod = p2.candidate.nodes.find((n: { key: string }) => n.key === 'module:apps/api');
        expect(apiMod).toMatchObject({ manualStatus: 'in_progress', status: 'in_progress', note: 'Working on it' });
        expect(p2.diff.removed.map((n: { key: string }) => n.key)).not.toContain(`task:${manual}`);
        expect(p2.diff.userNodesPreserved).toBeGreaterThan(0);
        expect(p2.candidate.nodes.find((n: { key: string }) => n.key === 'api:routes').evidence.map((e: { ref: string }) => e.ref)).toContain('GET /orders');
      } finally {
        git(repo, 'reset', '-q', '--hard', 'HEAD~1');
      }
    });

    it('saves two concurrent confirmations as distinct versions or one refusal — never a duplicate number', async () => {
      const { api, wf, projectId } = await linkedProject('wf-race');
      const p = (await api.post(`${wf}/preview`, {}).expect(200)).body.data;
      const results = await Promise.all([
        api.post(`${wf}/versions`, { expectedHash: p.expectedHash }),
        api.post(`${wf}/versions`, { expectedHash: p.expectedHash }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      const rows = await t.db.db.select().from(workflowVersions).where(eq(workflowVersions.projectId, projectId));
      expect(rows.map((r) => r.version)).toEqual([1]);
    });

    it('works when the linked folder is not a git repository, and without a repository at all, reporting gaps', async () => {
      const u = await registerUser(t, 'wf-nogit');
      const api = client(t, u.token);
      const projectId = await createProject(t, u.token, 'NoGit');
      const wf = `/projects/${projectId}/workflow`;
      await api.post(`/projects/${projectId}/working-state/tasks`, { title: 'Only a task', objective: 'No repo here' }).expect(201);
      const p = (await api.post(`${wf}/preview`, {}).expect(200)).body.data;
      expect(p.candidate.nodes.some((n: { kind: string }) => n.kind === 'task')).toBe(true);
      expect(p.candidate.gaps.map((g: { code: string }) => g.code)).toEqual(expect.arrayContaining(['no_repository_analysis', 'repository_not_linked']));
      expect(p.refresh.analysis.performed).toBe(false);
      await api.post(`${wf}/versions`, { expectedHash: p.expectedHash }).expect(201);
    });
  });

  describe('export: preview, protection and safety', () => {
    const exportBody = (files: Array<{ name: string; contentHash: string; overwrite?: boolean; existingHash?: string }>) => ({
      confirmWrite: true,
      files: files.map((f) => ({ overwrite: false, ...f })),
    });

    it('previews all six files without touching disk, with deterministic hashes', async () => {
      const { api, wf } = await linkedProject('wf-export-prev');
      await api.post(`${wf}/preview`, {}).expect(200); // analyse so the live workflow has evidence
      const before = git(repo, 'status', '--porcelain');
      const a = (await api.post(`${wf}/export/preview`, {}).expect(200)).body.data;
      const b = (await api.post(`${wf}/export/preview`, {}).expect(200)).body.data;
      expect(a.files.map((f: { name: string }) => f.name)).toEqual(ALL_FILES);
      expect(a.files.map((f: { contentHash: string }) => f.contentHash)).toEqual(b.files.map((f: { contentHash: string }) => f.contentHash));
      for (const f of a.files) {
        expect(f.relativePath).toBe(`contextbridge/${f.name}`);
        expect(f.exists).toBe(false);
        expect(f.content).not.toMatch(/\/Users\/|\/private\/|\/tmp\//);
      }
      expect(a.files.find((f: { name: string }) => f.name === 'PERSONAL_CODING_DNA.md').containsPersonalData).toBe(true);
      expect(a.repository).toMatchObject({ linked: true, writeEnabled: true, directory: 'contextbridge/' });
      expect(git(repo, 'status', '--porcelain')).toBe(before);
      expect(existsSync(join(repo, 'contextbridge'))).toBe(false);
      // JSON export is valid and carries node ids / relationships
      const json = JSON.parse(a.files.find((f: { name: string }) => f.name === 'workflow.json').content);
      expect(json.nodes.length).toBeGreaterThan(0);
      expect(json.edges.length).toBeGreaterThan(0);
      // download route serves a report without writing
      const dl = await api.get(`${wf}/export/files/workflow.json`).expect(200);
      expect(JSON.stringify(dl.body)).toContain('workflow');
      await api.get(`${wf}/export/files/evil.sh`).expect(400);
      await api.get(`${wf}/export/files/${key('../package.json')}`).expect(400);
    });

    it('requires explicit confirmation and exactly-reviewed content, then writes ONLY contextbridge/', async () => {
      const { api, wf } = await linkedProject('wf-export-write');
      const wfPreview = (await api.post(`${wf}/preview`, {}).expect(200)).body.data;
      await api.post(`${wf}/versions`, { expectedHash: wfPreview.expectedHash }).expect(201);
      const prev = (await api.post(`${wf}/export/preview`, {}).expect(200)).body.data;
      const hash = (n: string) => prev.files.find((f: { name: string }) => f.name === n).contentHash as string;

      await api.post(`${wf}/export`, { files: [{ name: 'workflow.json', overwrite: false, contentHash: hash('workflow.json') }] }).expect(400); // no confirmWrite
      await api.post(`${wf}/export`, { confirmWrite: false, files: [{ name: 'workflow.json', overwrite: false, contentHash: hash('workflow.json') }] }).expect(400);
      expect(existsSync(join(repo, 'contextbridge'))).toBe(false);

      const stale = await api.post(`${wf}/export`, exportBody([{ name: 'workflow.json', contentHash: 'f'.repeat(64) }]));
      expect(stale.status).toBe(409);
      expect(JSON.stringify(stale.body)).toContain('EXPORT_CONTENT_CHANGED');
      expect(existsSync(join(repo, 'contextbridge'))).toBe(false);

      const sourceBefore = sha(readFileSync(join(repo, 'apps/api/src/users.controller.ts')));
      const headBefore = git(repo, 'rev-parse', 'HEAD');
      try {
        const res = (await api.post(`${wf}/export`, exportBody(ALL_FILES.map((name) => ({ name, contentHash: hash(name) })))).expect(200)).body.data;
        expect(res.written.map((w: { name: string }) => w.name)).toEqual(ALL_FILES);
        expect(res.skipped).toEqual([]);
        expect(readdirSync(join(repo, 'contextbridge')).sort()).toEqual([...ALL_FILES].sort());
        for (const name of ALL_FILES) expect(sha(readFileSync(join(repo, 'contextbridge', name), 'utf8')).length).toBe(64);
        expect(sha(readFileSync(join(repo, 'contextbridge', 'workflow.json'), 'utf8'))).toBe(hash('workflow.json'));

        // application source and history untouched; only contextbridge/ is new
        expect(sha(readFileSync(join(repo, 'apps/api/src/users.controller.ts')))).toBe(sourceBefore);
        expect(git(repo, 'rev-parse', 'HEAD')).toBe(headBefore);
        expect(git(repo, 'status', '--porcelain')).toBe('?? contextbridge/');
        expect(git(repo, 'diff', '--stat')).toBe('');
        expect(lstatSync(join(repo, 'contextbridge')).isDirectory()).toBe(true);

        // the next preview recognises identical files
        const again = (await api.post(`${wf}/export/preview`, {}).expect(200)).body.data;
        expect(again.files.every((f: { identicalToExisting: boolean }) => f.identicalToExisting)).toBe(true);

        // never overwrites without confirmation
        writeFileSync(join(repo, 'contextbridge', 'workflow.json'), '{"edited":"by a human"}\n');
        const edited = sha('{"edited":"by a human"}\n');
        const skipped = (await api.post(`${wf}/export`, exportBody([{ name: 'workflow.json', contentHash: hash('workflow.json') }])).expect(200)).body.data;
        expect(skipped.written).toEqual([]);
        expect(skipped.skipped[0].name).toBe('workflow.json');
        expect(readFileSync(join(repo, 'contextbridge', 'workflow.json'), 'utf8')).toBe('{"edited":"by a human"}\n');

        // overwrite requires the hash of what the user actually reviewed
        const noHash = await api.post(`${wf}/export`, exportBody([{ name: 'workflow.json', contentHash: hash('workflow.json'), overwrite: true }]));
        expect(noHash.status).toBe(409);
        const wrongHash = await api.post(`${wf}/export`, exportBody([{ name: 'workflow.json', contentHash: hash('workflow.json'), overwrite: true, existingHash: 'a'.repeat(64) }]));
        expect(wrongHash.status).toBe(409);
        expect(JSON.stringify(wrongHash.body)).toContain('EXPORT_EXISTING_FILE_CHANGED');
        expect(readFileSync(join(repo, 'contextbridge', 'workflow.json'), 'utf8')).toBe('{"edited":"by a human"}\n');

        const ok = (await api.post(`${wf}/export`, exportBody([{ name: 'workflow.json', contentHash: hash('workflow.json'), overwrite: true, existingHash: edited }])).expect(200)).body.data;
        expect(ok.written[0]).toMatchObject({ name: 'workflow.json', overwritten: true });
        expect(sha(readFileSync(join(repo, 'contextbridge', 'workflow.json'), 'utf8'))).toBe(hash('workflow.json'));
        expect(readdirSync(join(repo, 'contextbridge')).filter((f) => f.endsWith('.tmp'))).toEqual([]);
        expect(git(repo, 'status', '--porcelain')).toBe('?? contextbridge/');
      } finally {
        rmSync(join(repo, 'contextbridge'), { recursive: true, force: true });
      }
    });

    it('refuses a contextbridge entry that is a file or a symlink, writing nothing', async () => {
      const { api, wf } = await linkedProject('wf-export-unsafe');
      const prev = (await api.post(`${wf}/export/preview`, {}).expect(200)).body.data;
      const body = exportBody([{ name: 'workflow.json', contentHash: prev.files.find((f: { name: string }) => f.name === 'workflow.json').contentHash }]);
      const outside = createScanRoot();
      t.tempDirs.push(outside);
      try {
        writeFileSync(join(repo, 'contextbridge'), 'i am a file');
        const r1 = await api.post(`${wf}/export`, body);
        expect(r1.status).toBe(400);
        expect(JSON.stringify(r1.body)).toContain('EXPORT_DIRECTORY_UNSAFE');
        expect(readFileSync(join(repo, 'contextbridge'), 'utf8')).toBe('i am a file');
        rmSync(join(repo, 'contextbridge'));

        symlinkSync(outside, join(repo, 'contextbridge'));
        const r2 = await api.post(`${wf}/export`, body);
        expect(r2.status).toBe(400);
        expect(readdirSync(outside)).toEqual([]); // nothing written through the link
        rmSync(join(repo, 'contextbridge'));

        // a symlinked report file inside a real directory is left untouched
        mkdirSync(join(repo, 'contextbridge'));
        const secret = join(outside, 'target.txt');
        writeFileSync(secret, 'precious');
        symlinkSync(secret, join(repo, 'contextbridge', 'workflow.json'));
        const r3 = (await api.post(`${wf}/export`, { ...body, files: [{ ...body.files[0], overwrite: true, existingHash: sha('precious') }] }).expect(200)).body.data;
        expect(r3.written).toEqual([]);
        expect(r3.skipped).toHaveLength(1);
        expect(readFileSync(secret, 'utf8')).toBe('precious');
      } finally {
        rmSync(join(repo, 'contextbridge'), { recursive: true, force: true });
      }
    });

    it('is disabled by default: no writes, but reports can still be previewed and downloaded', async () => {
      const t2 = await bootApp({ PROJECT_SCAN_ROOTS: scanRoot }); // PROJECT_EXPORT_WRITE_ENABLED defaults to false
      try {
        const u = await registerUser(t2, 'wf-export-off');
        const api = client(t2, u.token);
        const projectId = await createProject(t2, u.token, 'Off');
        await api.put(`/projects/${projectId}/working-state/repository`, { localPath: repo }).expect(200);
        const wf = `/projects/${projectId}/workflow`;
        const prev = (await api.post(`${wf}/export/preview`, {}).expect(200)).body.data;
        expect(prev.repository.writeEnabled).toBe(false);
        expect(prev.repository.writeBlockedReason).toMatch(/disabled/);
        await api.get(`${wf}/export/files/AI_TOKEN_USAGE.md`).expect(200);
        const res = await api.post(`${wf}/export`, exportBody([{ name: 'workflow.json', contentHash: prev.files[1].contentHash }]));
        expect(res.status).toBe(403);
        expect(JSON.stringify(res.body)).toContain('EXPORT_WRITE_DISABLED');
        expect(existsSync(join(repo, 'contextbridge'))).toBe(false);
      } finally {
        await t2.close();
      }
    });

    it('cannot export into a repository when none is linked', async () => {
      const u = await registerUser(t, 'wf-export-nolink');
      const api = client(t, u.token);
      const projectId = await createProject(t, u.token, 'NoLink');
      const wf = `/projects/${projectId}/workflow`;
      const prev = (await api.post(`${wf}/export/preview`, {}).expect(200)).body.data;
      expect(prev.repository.writeBlockedReason).toMatch(/No repository/);
      const res = await api.post(`${wf}/export`, exportBody([{ name: 'workflow.json', contentHash: prev.files[1].contentHash }]));
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain('REPOSITORY_NOT_LINKED');
    });
  });

  describe('usage is never invented', () => {
    it('reports no usage when none is recorded, and the token report says "unavailable"', async () => {
      const { api, wf } = await linkedProject('wf-usage');
      const g = (await api.get(wf)).body.data;
      expect(g.usage).toBeNull();
      const dl = (await api.post(`${wf}/export/preview`, { files: ['AI_TOKEN_USAGE.md', 'AI_TOKEN_USAGE.json'] }).expect(200)).body.data;
      expect(dl.files[0].content).toMatch(/No AI usage has been recorded/);
      expect(JSON.parse(dl.files[1].content)).toMatchObject({ recorded: false, totals: null });
    });
  });

  describe('audit and timeline', () => {
    it('records saved versions and node updates on the Step 4 timeline', async () => {
      const { api, wf, ws } = await linkedProject('wf-timeline');
      const p = (await api.post(`${wf}/preview`, {}).expect(200)).body.data;
      await api.post(`${wf}/versions`, { expectedHash: p.expectedHash }).expect(201);
      await api.patch(`${wf}/nodes/${key('module:apps/api')}`, { status: 'blocked' }).expect(200);
      const tl = JSON.stringify((await api.get(`${ws}/timeline`).expect(200)).body.data);
      expect(tl).toContain('workflow_saved');
      expect(tl).toContain('workflow_node_updated');
    });
  });
});
