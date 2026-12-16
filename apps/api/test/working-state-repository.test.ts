import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { and, desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLogs, workingStateEvents, workingStateFileChanges } from '../src/database/schema';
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

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

describe('Step 4: repository refresh (real git repositories, read-only)', () => {
  let t: TestApp;
  let scanRoot = '';
  let repo = '';

  beforeAll(async () => {
    scanRoot = createScanRoot();
    repo = initGitRepoIn(scanRoot, 'shop');
    t = await bootApp({ PROJECT_SCAN_ROOTS: scanRoot });
    t.tempDirs.push(scanRoot);
  });
  afterAll(async () => t.close());

  async function linkedProject(label: string, folder = repo) {
    const u = await registerUser(t, label);
    const api = client(t, u.token);
    const projectId = await createProject(t, u.token, label);
    await api.put(`/projects/${projectId}/working-state/repository`, { localPath: folder }).expect(200);
    return { u, api, projectId, base: `/projects/${projectId}/working-state` };
  }

  it('links only folders inside an authorized root, hides the server path, and audits denials', async () => {
    const owner = await registerUser(t, 'link-own');
    const viewer = await registerUser(t, 'link-view');
    const api = client(t, owner.token);
    const projectId = await createProject(t, owner.token, 'Link');
    await addMember(t, owner.token, projectId, viewer.id, 'viewer');
    const base = `/projects/${projectId}/working-state`;

    for (const bad of ['/etc', '/', join(scanRoot, '..'), '/definitely/not/here', 'relative/shop']) {
      const res = await api.put(`${base}/repository`, { localPath: bad }).expect(403);
      expect(res.body.error.code).toBe('LOCAL_PATH_NOT_AUTHORIZED');
    }
    await client(t, viewer.token).put(`${base}/repository`, { localPath: repo }).expect(403);

    const linked = (await api.put(`${base}/repository`, { localPath: repo }).expect(200)).body.data;
    expect(linked).toMatchObject({ linked: true, label: `${scanRoot.split('/').pop()}/shop`, lastRefreshStatus: 'never' });

    // the absolute server path is never returned anywhere
    const exposed = JSON.stringify([linked, (await api.get(base)).body.data, (await api.get(`${base}/timeline`)).body.data]);
    expect(exposed).not.toContain(scanRoot);

    const denied = await t.db.db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.userId, owner.id), eq(auditLogs.action, 'working_state.repository.link'), eq(auditLogs.outcome, 'denied')))
      .orderBy(desc(auditLogs.createdAt));
    expect(denied.length).toBe(5);
    expect(JSON.stringify(denied.map((d) => d.metadata))).not.toContain('definitely');

    const unlinked = (await api.delete(`${base}/repository`).expect(200)).body.data;
    expect(unlinked).toMatchObject({ linked: false, label: null });
  });

  it('reads branch, commit and cleanliness of a clean repository, and is quiet on repeat', async () => {
    const { api, base } = await linkedProject('clean');
    const first = (await api.post(`${base}/repository/refresh`).expect(200)).body.data;
    expect(first).toMatchObject({ status: 'refreshed', branch: 'main', dirty: false, changedFiles: [], omittedSensitiveFiles: 0 });
    expect(first.head).toMatch(/^[0-9a-f]{40}$/);

    const view1 = (await api.get(base)).body.data;
    expect(view1.repository).toMatchObject({ linked: true, branch: 'main', dirty: false, lastRefreshStatus: 'refreshed' });
    const again = (await api.post(`${base}/repository/refresh`).expect(200)).body.data;
    expect(again.status).toBe('refreshed');

    // nothing changed => no version bump and no duplicate timeline event
    const view2 = (await api.get(base)).body.data;
    expect(view2.version).toBe(view1.version);
    const events = (await api.get(`${base}/timeline?type=repo_refresh`)).body.data.items;
    expect(events).toHaveLength(1);
  });

  it('records changed files with content HASHES only, omits secret files, and never stores source code', async () => {
    const folder = initGitRepoIn(scanRoot, 'changes');
    const { api, base, projectId } = await linkedProject('changes', folder);

    const SOURCE_MARKER = 'DISTINCTIVE_SOURCE_LINE_98765';
    const changedContent = `export const one = 2; // ${SOURCE_MARKER}\n`;
    writeFile(folder, 'src/index.ts', changedContent);
    writeFile(folder, 'notes.md', '# untracked notes\n');
    writeFile(folder, '.env', 'DATABASE_URL=postgres://u:hunter2hunter2@db/app\nAPI_KEY=sk_live_abcdefghijklmnopqrstuvwx\n');
    writeFile(folder, 'certs/server.pem', '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n');

    const result = (await api.post(`${base}/repository/refresh`).expect(200)).body.data;
    expect(result.status).toBe('refreshed');
    expect(result.dirty).toBe(true);
    expect(result.omittedSensitiveFiles).toBe(2);
    const paths = result.changedFiles.map((f: { path: string }) => f.path).sort();
    expect(paths).toEqual(['notes.md', 'src/index.ts']);
    expect(result.changedFiles.find((f: { path: string }) => f.path === 'src/index.ts')).toMatchObject({ changeType: 'modified', hashed: true });
    expect(result.changedFiles.find((f: { path: string }) => f.path === 'notes.md')).toMatchObject({ changeType: 'added' });

    const rows = await t.db.db.select().from(workingStateFileChanges).where(eq(workingStateFileChanges.projectId, projectId));
    expect(rows.map((r) => r.path).sort()).toEqual(['notes.md', 'src/index.ts']);
    expect(rows.every((r) => r.origin === 'automatic' && r.actorKey === 'working_tree')).toBe(true);
    expect(rows.find((r) => r.path === 'src/index.ts')?.contentHash).toBe(sha(changedContent));

    // Neither secrets nor any file content reach ContextBridge's data.
    const everything = JSON.stringify([
      rows,
      (await api.get(base)).body.data,
      (await api.get(`${base}/timeline?limit=100`)).body.data,
      await t.db.db.select().from(workingStateEvents).where(eq(workingStateEvents.projectId, projectId)),
    ]);
    for (const leaked of [SOURCE_MARKER, 'hunter2hunter2', 'sk_live_', 'PRIVATE KEY', '.env', 'server.pem']) {
      expect(everything, leaked).not.toContain(leaked);
    }
  });

  it('is strictly read-only: the repository, its files and its index are untouched', async () => {
    const folder = initGitRepoIn(scanRoot, 'readonly');
    writeFile(folder, 'src/index.ts', 'export const edited = true;\n');
    writeFile(folder, 'draft.md', 'draft\n');
    const { api, base, projectId } = await linkedProject('readonly', folder);

    const statusBefore = git(folder, 'status', '--porcelain=v1', '-uall');
    const filesBefore = { index: readFileSync(join(folder, 'src/index.ts'), 'utf8'), mtime: statSync(join(folder, 'src/index.ts')).mtimeMs };
    const gitIndexMtime = statSync(join(folder, '.git', 'index')).mtimeMs;
    const entriesBefore = git(folder, 'ls-files', '-co', '--exclude-standard');

    await api.post(`${base}/repository/refresh`).expect(200);
    await api.post(`/projects/${projectId}/handoff-packages`, { destination: 'claude_code' }).expect(201);

    // Check timestamps FIRST: a plain `git status` in this test could itself refresh the index,
    // so it must not run before we measure what ContextBridge did.
    expect(statSync(join(folder, '.git', 'index')).mtimeMs).toBe(gitIndexMtime);
    expect(statSync(join(folder, 'src/index.ts')).mtimeMs).toBe(filesBefore.mtime);
    expect(readFileSync(join(folder, 'src/index.ts'), 'utf8')).toBe(filesBefore.index);
    expect(git(folder, 'status', '--porcelain=v1', '-uall')).toBe(statusBefore);
    expect(git(folder, 'ls-files', '-co', '--exclude-standard')).toBe(entriesBefore); // no HANDOFF.md etc. written
    expect(existsSync(join(folder, 'HANDOFF.md'))).toBe(false);
    expect(existsSync(join(folder, '.git', 'index.lock'))).toBe(false);
  });

  it('does not run commands planted in the repository config (core.fsmonitor)', async () => {
    const folder = initGitRepoIn(scanRoot, 'hostile');
    const marker = join(scanRoot, 'fsmonitor-ran.marker');
    const hook = join(scanRoot, 'fsmonitor-hook.sh');
    writeFileSync(hook, `#!/bin/sh\ntouch "${marker}"\nprintf '\\0'\n`);
    chmodSync(hook, 0o755);
    git(folder, 'config', 'core.fsmonitor', hook);
    writeFile(folder, 'src/index.ts', 'export const changed = 1;\n');

    // Precondition: a plain `git status` WOULD execute the planted command on this machine.
    git(folder, 'status', '--porcelain');
    const plainGitRanIt = existsSync(marker);
    if (plainGitRanIt) rmSyncIfExists(marker);

    const { api, base } = await linkedProject('hostile', folder);
    const result = (await api.post(`${base}/repository/refresh`).expect(200)).body.data;
    expect(result.status).toBe('refreshed');
    expect(result.changedFiles.map((f: { path: string }) => f.path)).toContain('src/index.ts');
    expect(existsSync(marker)).toBe(false); // the refresh never executed the planted hook
    // keep the test honest: if plain git did not run the hook here, the assertion above proves nothing
    expect(plainGitRanIt, 'this git version must execute core.fsmonitor for the test to be meaningful').toBe(true);
  });

  it('detects a moved HEAD and records it once', async () => {
    const folder = initGitRepoIn(scanRoot, 'headmove');
    const { api, base } = await linkedProject('headmove', folder);
    const before = (await api.post(`${base}/repository/refresh`).expect(200)).body.data;
    expect(before.headChanged).toBe(false);

    writeFile(folder, 'src/two.ts', 'export const two = 2;\n');
    git(folder, 'add', '-A');
    git(folder, 'commit', '-q', '-m', 'second commit');
    const after = (await api.post(`${base}/repository/refresh`).expect(200)).body.data;
    expect(after.headChanged).toBe(true);
    expect(after.head).not.toBe(before.head);

    const events = (await api.get(`${base}/timeline?type=repo_head_changed`)).body.data.items;
    expect(events).toHaveLength(1);
    await api.post(`${base}/repository/refresh`).expect(200);
    expect((await api.get(`${base}/timeline?type=repo_head_changed`)).body.data.items).toHaveLength(1);
  });

  it('flags a file changed on disk after an AI tool reported writing it (external modification)', async () => {
    const folder = initGitRepoIn(scanRoot, 'external');
    const { api, base } = await linkedProject('external', folder);

    const aiVersion = 'export const one = "written by the AI tool";\n';
    writeFile(folder, 'src/index.ts', aiVersion);
    await api.post(`${base}/file-changes`, { files: [{ path: 'src/index.ts', changeType: 'modified', contentHash: sha(aiVersion) }], actor: { provider: 'claude_code' }, origin: 'automatic' }).expect(201);

    // someone (or another tool) edits it again, outside the reporting tool
    await new Promise((r) => setTimeout(r, 15));
    writeFile(folder, 'src/index.ts', 'export const one = "edited by someone else";\n');
    const refresh = (await api.post(`${base}/repository/refresh`).expect(200)).body.data;
    expect(refresh.newConflicts).toBe(1);

    const conflicts = (await api.get(`${base}/conflicts`)).body.data;
    expect(conflicts[0]).toMatchObject({ kind: 'external_modification', severity: 'potential', status: 'open', filePath: 'src/index.ts' });
    expect(conflicts[0].summary).toMatch(/modified outside that tool/);
  });

  it('never follows a symlink out of the repository when hashing', async () => {
    const folder = initGitRepoIn(scanRoot, 'symlink');
    symlinkSync('/etc/hosts', join(folder, 'src', 'link.ts'));
    const { api, base } = await linkedProject('symlink', folder);
    const result = (await api.post(`${base}/repository/refresh`).expect(200)).body.data;
    const link = result.changedFiles.find((f: { path: string }) => f.path === 'src/link.ts');
    expect(link).toBeDefined();
    expect(link.hashed).toBe(false);
  });

  it('skips a folder that is not a git repository, and an unlinked project, without failing', async () => {
    const plain = join(scanRoot, 'plain-folder');
    mkdirSync(plain, { recursive: true });
    writeFile(plain, 'readme.txt', 'not a repo');
    const { api, base } = await linkedProject('plain', plain);
    expect((await api.get(base)).body.data.repository.note).toMatch(/no \.git directory/);
    const skipped = (await api.post(`${base}/repository/refresh`).expect(200)).body.data;
    expect(skipped).toMatchObject({ status: 'skipped', head: null });
    expect(skipped.reason).toMatch(/not a git repository/);

    const u = await registerUser(t, 'unlinked');
    const unlinkedProject = await createProject(t, u.token, 'Unlinked');
    const none = (await client(t, u.token).post(`/projects/${unlinkedProject}/working-state/repository/refresh`).expect(200)).body.data;
    expect(none).toMatchObject({ status: 'skipped' });
    expect(none.reason).toMatch(/No repository is linked/);
  });

  it('re-checks authorization on every refresh: a revoked scan root stops the read', async () => {
    const { projectId, u } = await linkedProject('revoked');
    const otherRoot = createScanRoot();
    const t2 = await bootApp({ PROJECT_SCAN_ROOTS: otherRoot }); // same database, different authorized roots
    t2.tempDirs.push(otherRoot);
    try {
      const res = (await client(t2, u.token).post(`/projects/${projectId}/working-state/repository/refresh`).expect(200)).body.data;
      expect(res).toMatchObject({ status: 'failed' });
      expect(res.reason).toMatch(/no longer inside an authorized scan root/);
      const view = (await client(t2, u.token).get(`/projects/${projectId}/working-state`).expect(200)).body.data;
      expect(view.repository.lastRefreshStatus).toBe('failed');
    } finally {
      await t2.app.close();
    }
  });

  it('is disabled when no scan roots are configured (deny by default)', async () => {
    const t3 = await bootApp();
    try {
      const u = await registerUser(t3, 'noroots');
      const projectId = await createProject(t3, u.token, 'NoRoots');
      const res = await client(t3, u.token).put(`/projects/${projectId}/working-state/repository`, { localPath: repo }).expect(403);
      expect(res.body.error.code).toBe('LOCAL_SCAN_DISABLED');
    } finally {
      await t3.close();
    }
  });
});

function rmSyncIfExists(path: string) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('node:fs').rmSync(path, { force: true });
  } catch {
    /* ignore */
  }
}
