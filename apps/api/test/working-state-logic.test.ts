import { describe, expect, it } from 'vitest';
import type { HandoffSnapshotDto } from '@contextbridge/shared-types';
import { type ChangeLike, classifyPair } from '../src/modules/working-state/conflicts.service';
import { HANDOFF_PLATFORMS, getHandoffPlatform } from '../src/modules/working-state/handoff-platforms';
import { renderHandoffMarkdown } from '../src/modules/working-state/handoff-renderer';
import { parsePorcelainStatus } from '../src/modules/working-state/repository-refresh.service';
import {
  type AnalysisInput,
  computeStaleness,
  computeWarnings,
  countProvenance,
  inferNextAction,
  isTestPossiblyStale,
  latestTestPerCommand,
  looksComplete,
} from '../src/modules/working-state/working-state-analysis';
import {
  actorKeyOf,
  canonicalJson,
  deriveIngestionKey,
  normalizeActor,
} from '../src/modules/working-state/working-state.helpers';

const NOW = new Date('2026-12-02T10:00:00.000Z');
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);

function baseInput(overrides: Partial<AnalysisInput> = {}): AnalysisInput {
  return {
    task: { id: 't1', title: 'Add rate limiting', status: 'in_progress' },
    items: [],
    tests: [],
    fileChanges: [],
    openConflicts: 0,
    repo: { linked: true, status: 'refreshed', head: 'abc1234', dirty: false },
    hasAnyActivity: true,
    sourceKnown: true,
    manualNextAction: null,
    projectDnaStale: null,
    ...overrides,
  };
}

describe('working-state analysis: warnings (missing information is reported, not hidden)', () => {
  it('flags every kind of missing information on an empty project', () => {
    const codes = computeWarnings(
      baseInput({
        task: null,
        hasAnyActivity: false,
        sourceKnown: false,
        repo: { linked: false, status: 'not_linked', head: null, dirty: null },
      }),
    ).map((w) => w.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        'no_active_task',
        'repo_not_linked',
        'no_tests_recorded',
        'little_recorded',
        'previous_ai_unknown',
      ]),
    );
  });

  it('is quiet when everything is recorded, verified and fresh', () => {
    const warnings = computeWarnings(
      baseInput({ tests: [{ command: 'pnpm test', outcome: 'passed', recordedAt: minutesAgo(1), commitSha: 'abc1234' }] }),
    );
    expect(warnings).toEqual([]);
  });

  it('marks failing tests and open conflicts as critical', () => {
    const warnings = computeWarnings(
      baseInput({
        openConflicts: 2,
        tests: [{ command: 'pnpm test', outcome: 'failed', recordedAt: minutesAgo(1), commitSha: null }],
      }),
    );
    expect(warnings.find((w) => w.code === 'open_conflicts')?.severity).toBe('critical');
    expect(warnings.find((w) => w.code === 'tests_failing')?.severity).toBe('critical');
  });

  it('warns about a completed task and an out-of-date Project DNA', () => {
    const codes = computeWarnings(
      baseInput({ task: { id: 't', title: 'Done', status: 'completed' }, projectDnaStale: true }),
    ).map((w) => w.code);
    expect(codes).toEqual(expect.arrayContaining(['task_already_completed', 'project_dna_stale']));
  });

  it('distinguishes a never-refreshed repository from a failed refresh', () => {
    const never = computeWarnings(baseInput({ repo: { linked: true, status: 'never', head: null, dirty: null } }));
    const failed = computeWarnings(baseInput({ repo: { linked: true, status: 'failed', head: null, dirty: null } }));
    expect(never.map((w) => w.code)).toContain('repo_never_refreshed');
    expect(failed.map((w) => w.code)).toContain('repo_not_refreshed');
  });
});

describe('working-state analysis: stale test results', () => {
  const test = { command: 'pnpm test', outcome: 'passed' as const, recordedAt: minutesAgo(30), commitSha: 'abc1234' };

  it('is fresh when nothing changed after the run', () => {
    expect(isTestPossiblyStale(test, [{ path: 'a.ts', occurredAt: minutesAgo(60), origin: 'manual' }], 'abc1234')).toBe(false);
  });
  it('is stale when a file changed after the run', () => {
    expect(isTestPossiblyStale(test, [{ path: 'a.ts', occurredAt: minutesAgo(5), origin: 'manual' }], 'abc1234')).toBe(true);
  });
  it('is stale when HEAD moved to a different commit', () => {
    expect(isTestPossiblyStale(test, [], 'fff9999')).toBe(true);
  });
  it('does not claim staleness when the commit is unknown on either side', () => {
    expect(isTestPossiblyStale({ ...test, commitSha: null }, [], 'fff9999')).toBe(false);
    expect(isTestPossiblyStale(test, [], null)).toBe(false);
  });
  it('keeps only the latest result per command (newest first input)', () => {
    const latest = latestTestPerCommand([
      { command: 'a', outcome: 'passed', recordedAt: minutesAgo(1), commitSha: null },
      { command: 'a', outcome: 'failed', recordedAt: minutesAgo(9), commitSha: null },
      { command: 'b', outcome: 'failed', recordedAt: minutesAgo(5), commitSha: null },
    ]);
    expect(latest.map((t) => `${t.command}:${t.outcome}`)).toEqual(['a:passed', 'b:failed']);
  });
});

describe('working-state analysis: next action and already-complete detection', () => {
  const item = (kind: string, title: string, status: string) => ({ kind, title, status, origin: 'manual' as const });

  it('prefers an explicit manual next action and labels it manual', () => {
    const next = inferNextAction(baseInput({ manualNextAction: 'Ship the migration first' }));
    expect(next).toMatchObject({ text: 'Ship the migration first', origin: 'manual' });
  });

  it.each([
    ['conflicts first', { openConflicts: 1, items: [item('blocker', 'DB down', 'blocked')] }, /resolve 1 file conflict/i],
    ['then blockers', { items: [item('blocker', 'DB down', 'pending')] }, /Resolve the blocker: DB down/],
    [
      'then failing checks',
      { tests: [{ command: 'pnpm test', outcome: 'failed' as const, recordedAt: minutesAgo(1), commitSha: null }] },
      /Fix the failing check: pnpm test/,
    ],
    ['then in-progress work', { items: [item('subtask', 'Wire the guard', 'in_progress'), item('subtask', 'Docs', 'pending')] }, /Continue: Wire the guard/],
    ['then pending work', { items: [item('subtask', 'Docs', 'pending')] }, /Start: Docs/],
  ])('infers: %s', (_name, overrides, expected) => {
    const next = inferNextAction(baseInput(overrides as Partial<AnalysisInput>));
    expect(next.origin).toBe('inferred');
    expect(next.text).toMatch(expected);
  });

  it('asks the user instead of inventing work when nothing is recorded', () => {
    const next = inferNextAction(baseInput());
    expect(next.origin).toBe('inferred');
    expect(next.text).toMatch(/ask the user/i);
  });

  it('refuses to propose work for an already-completed task', () => {
    const next = inferNextAction(baseInput({ task: { id: 't', title: 'Done', status: 'completed' } }));
    expect(next.text).toMatch(/already|completed/i);
  });

  it('detects a task that looks finished but is not marked so (inference only)', () => {
    const finished = baseInput({
      items: [item('subtask', 'A', 'completed'), item('subtask', 'B', 'completed')],
      tests: [{ command: 'pnpm test', outcome: 'passed', recordedAt: minutesAgo(1), commitSha: null }],
    });
    expect(looksComplete(finished)).toBe(true);
    expect(looksComplete({ ...finished, items: [item('subtask', 'A', 'completed'), item('subtask', 'B', 'pending')] })).toBe(false);
    expect(looksComplete({ ...finished, tests: [] })).toBe(false);
    expect(looksComplete({ ...finished, task: { id: 't', title: 'x', status: 'completed' } })).toBe(false);
  });

  it('counts provenance by origin', () => {
    expect(countProvenance(['manual', 'automatic', 'automatic', 'inferred'])).toEqual({ automatic: 2, manual: 1, inferred: 1 });
  });
});

describe('handoff staleness', () => {
  const base = {
    packageStateVersion: 3,
    packageRepoHead: 'abc1234',
    packageCreatedAt: minutesAgo(10),
    packageTaskId: 't1',
    packageOpenConflictIds: [] as string[],
    currentStateVersion: 3,
    currentRepoHead: 'abc1234',
    currentOpenConflictIds: [] as string[],
    taskStatus: 'in_progress',
    now: NOW,
  };

  it('is fresh when nothing moved', () => {
    expect(computeStaleness(base)).toEqual({ isStale: false, reasons: [] });
  });
  it.each([
    ['state_changed', { currentStateVersion: 5 }],
    ['repo_head_changed', { currentRepoHead: 'ffff999' }],
    ['task_completed', { taskStatus: 'completed' }],
    ['conflicts_changed', { currentOpenConflictIds: ['a.ts|divergent_edits'] }],
    ['aged', { packageCreatedAt: minutesAgo(60 * 30) }],
  ])('reports %s', (code, patch) => {
    const result = computeStaleness({ ...base, ...patch });
    expect(result.isStale).toBe(true);
    expect(result.reasons.map((r) => r.code)).toContain(code);
  });
});

describe('conflict classification (it only classifies; it never resolves)', () => {
  const change = (o: Partial<ChangeLike>): ChangeLike => ({
    actorKey: 'claude_code:s1',
    actorLabel: 'claude_code',
    changeType: 'modified',
    contentHash: null,
    baseHash: null,
    occurredAt: new Date('2026-12-02T09:00:00Z'),
    ...o,
  });
  const h = (c: string) => c.repeat(64).slice(0, 64);

  it('no conflict when the second tool built on the first one’s result', () => {
    const prev = change({ contentHash: h('a'), baseHash: h('0') });
    const next = change({ actorKey: 'codex:s2', actorLabel: 'codex', baseHash: h('a'), contentHash: h('b') });
    expect(classifyPair(prev, next, 'src/a.ts')).toBeNull();
  });

  it('confirmed divergent edits: both started from the same base and results differ', () => {
    const prev = change({ contentHash: h('a'), baseHash: h('0') });
    const next = change({ actorKey: 'codex:s2', actorLabel: 'codex', baseHash: h('0'), contentHash: h('b') });
    expect(classifyPair(prev, next, 'src/a.ts')).toMatchObject({ kind: 'divergent_edits', severity: 'confirmed' });
  });

  it('confirmed stale base: second tool started from an unknown version', () => {
    const prev = change({ contentHash: h('a'), baseHash: h('0') });
    const next = change({ actorKey: 'codex:s2', actorLabel: 'codex', baseHash: h('9'), contentHash: h('b') });
    expect(classifyPair(prev, next, 'src/a.ts')).toMatchObject({ kind: 'stale_base', severity: 'confirmed' });
  });

  it('potential concurrent edit when no hashes are reported', () => {
    const prev = change({});
    const next = change({ actorKey: 'codex:s2', actorLabel: 'codex', occurredAt: new Date('2026-12-02T09:30:00Z') });
    expect(classifyPair(prev, next, 'src/a.ts')).toMatchObject({ kind: 'concurrent_tools', severity: 'potential' });
  });

  it('ignores unhashed edits that are more than a day apart', () => {
    const prev = change({ occurredAt: new Date('2026-11-30T09:00:00Z') });
    const next = change({ actorKey: 'codex:s2', occurredAt: new Date('2026-12-02T09:00:00Z') });
    expect(classifyPair(prev, next, 'a.ts')).toBeNull();
  });

  it('flags a delete-versus-edit disagreement but not two deletes', () => {
    const edit = change({});
    const del = change({ actorKey: 'codex:s2', changeType: 'deleted' });
    expect(classifyPair(edit, del, 'a.ts')).toMatchObject({ kind: 'concurrent_tools' });
    expect(classifyPair(del, { ...del, actorKey: 'gemini:s3' }, 'a.ts')).toBeNull();
  });

  it('byte-identical results are not a conflict, even from the same base', () => {
    const prev = change({ baseHash: h('0'), contentHash: h('a') });
    const next = change({ actorKey: 'codex:s2', baseHash: h('0'), contentHash: h('a') });
    expect(classifyPair(prev, next, 'a.ts')).toBeNull();
  });

  it('flags an external modification when the working tree differs from what a tool reported', () => {
    const reported = change({ contentHash: h('a') });
    const tree = change({ actorKey: 'working_tree', actorLabel: 'the working tree', contentHash: h('c') });
    expect(classifyPair(reported, tree, 'a.ts')).toMatchObject({ kind: 'external_modification', severity: 'potential' });
    expect(classifyPair(reported, { ...tree, contentHash: h('a') }, 'a.ts')).toBeNull();
  });

  it('flags an AI edit that started from a version different from what is on disk', () => {
    const tree = change({ actorKey: 'working_tree', actorLabel: 'the working tree', contentHash: h('c') });
    const ai = change({ baseHash: h('9'), contentHash: h('d') });
    expect(classifyPair(tree, ai, 'a.ts')).toMatchObject({ kind: 'stale_base', severity: 'confirmed' });
    expect(classifyPair(tree, { ...ai, baseHash: h('c') }, 'a.ts')).toBeNull();
  });
});

describe('git status parsing', () => {
  it('parses modified, added, untracked, deleted and renamed entries', () => {
    const out = [' M src/a.ts', 'A  src/new.ts', '?? notes.md', ' D old.ts', 'R  new-name.ts', 'old-name.ts', 'MM both.ts'].join('\0') + '\0';
    expect(parsePorcelainStatus(out)).toEqual([
      { path: 'src/a.ts', changeType: 'modified' },
      { path: 'src/new.ts', changeType: 'added' },
      { path: 'notes.md', changeType: 'added' },
      { path: 'old.ts', changeType: 'deleted' },
      { path: 'new-name.ts', changeType: 'renamed' },
      { path: 'both.ts', changeType: 'modified' },
    ]);
  });
  it('handles an empty (clean) status and names with spaces', () => {
    expect(parsePorcelainStatus('')).toEqual([]);
    expect(parsePorcelainStatus('?? my file.ts\0')).toEqual([{ path: 'my file.ts', changeType: 'added' }]);
  });
});

describe('ingestion keys (duplicate-ingestion prevention)', () => {
  const actor = normalizeActor({ provider: 'Claude_Code', sessionId: undefined });
  const args = { origin: 'automatic' as const, section: 'test', index: 0, content: { c: 'pnpm test' }, actor, occurredAt: '2026-12-02T09:00:00.000Z' };

  it('uses the caller key verbatim, with section and index', () => {
    expect(deriveIngestionKey({ ...args, baseKey: 'run-42-abcdef' })).toBe('run-42-abcdef:test:0');
  });
  it('fingerprints automatic captures so a retried delivery is recognised', () => {
    const a = deriveIngestionKey({ ...args, baseKey: undefined });
    const b = deriveIngestionKey({ ...args, baseKey: undefined });
    expect(a).toBe(b);
    expect(a).toMatch(/^fp:/);
    expect(deriveIngestionKey({ ...args, baseKey: undefined, content: { c: 'other' } })).not.toBe(a);
    expect(deriveIngestionKey({ ...args, baseKey: undefined, occurredAt: '2026-12-02T10:00:00.000Z' })).not.toBe(a);
  });
  it('does not deduplicate manual entries without a key', () => {
    expect(deriveIngestionKey({ ...args, origin: 'manual', baseKey: undefined })).toBeNull();
  });
  it('canonical JSON ignores key order, and actor keys separate sessions', () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe(canonicalJson({ a: [2, { c: 2, d: 1 }], b: 1 }));
    expect(actorKeyOf(normalizeActor({ provider: 'codex', sessionId: '11111111-1111-4111-8111-111111111111' }))).not.toBe(
      actorKeyOf(normalizeActor({ provider: 'codex', sessionId: '22222222-2222-4222-8222-222222222222' })),
    );
    expect(actorKeyOf(normalizeActor(), true)).toBe('working_tree');
  });
});

describe('platform registry honesty (no invented integrations)', () => {
  it('never claims automatic injection for any platform', () => {
    for (const platform of HANDOFF_PLATFORMS) expect(platform.automaticInjection).toBe('none');
  });
  it('lists the requested platforms plus a generic fallback', () => {
    expect(HANDOFF_PLATFORMS.map((p) => p.platformId)).toEqual(
      expect.arrayContaining(['claude_code', 'codex', 'gemini', 'antigravity', 'generic_markdown']),
    );
  });
  it('marks every third-party MCP claim as unverified, never "supported"', () => {
    for (const platform of HANDOFF_PLATFORMS) {
      const mcp = platform.deliveryMethods.find((m) => m.method === 'mcp');
      if (mcp) expect(mcp.availability).toBe('unverified');
    }
  });
  it('does not invent a workspace-file convention for Antigravity', () => {
    const file = getHandoffPlatform('antigravity').deliveryMethods.find((m) => m.method === 'workspace_file');
    expect(file?.availability).toBe('unverified');
    expect(file?.note).toMatch(/not verified/i);
  });
  it('every platform offers a copy/paste path so nothing depends on an integration', () => {
    for (const platform of HANDOFF_PLATFORMS) {
      expect(platform.deliveryMethods.some((m) => m.method === 'copy_prompt' || m.method === 'download')).toBe(true);
    }
  });
});

describe('handoff markdown rendering', () => {
  const snapshot: HandoffSnapshotDto = {
    schemaVersion: 1,
    generatedAt: '2026-12-02T10:00:00.000Z',
    projectId: 'p',
    projectName: 'Sample Shop',
    destination: 'claude_code',
    source: { provider: 'codex', model: 'gpt-x', sessionId: null, origin: 'automatic', basis: 'Most recent activity reported by a tool' },
    phase: { value: 'Implementation', origin: 'manual' },
    summary: { value: 'Rate limiting is half done.', origin: 'manual' },
    task: { id: 't', title: 'Add rate limiting', objective: 'Protect public endpoints', status: 'in_progress' },
    progress: {
      completed: [{ title: 'Write limiter', detail: null, status: 'completed', origin: 'automatic', actor: { provider: 'codex', model: null, sessionId: null } }],
      inProgress: [],
      pending: [{ title: 'Add tests', detail: 'cover 429 path', status: 'pending', origin: 'inferred', actor: { provider: null, model: null, sessionId: null } }],
      blocked: [],
    },
    blockers: [],
    unresolvedIssues: [],
    notes: [],
    decisions: [{ title: 'Use in-memory store', detail: 'single process', origin: 'manual', basis: 'Recorded in the working state' }],
    filesChanged: [{ path: 'src/limiter.ts', changeType: 'added', origin: 'automatic', actor: { provider: 'codex', model: null, sessionId: null }, occurredAt: '2026-12-02T09:00:00.000Z' }],
    tests: [{ command: 'pnpm test', outcome: 'passed', total: 10, passed: 10, failed: 0, summary: null, origin: 'manual', actor: { provider: null, model: null, sessionId: null }, recordedAt: '2026-12-02T09:10:00.000Z', possiblyStale: true }],
    errorsAndFixes: [],
    conflicts: [{ filePath: 'src/a.ts', kind: 'divergent_edits', severity: 'confirmed', summary: 'both edited', status: 'open' }],
    instructions: ['Always run typecheck'],
    memories: [],
    projectContext: { languages: ['TypeScript'], frameworks: ['NestJS'], databases: [], conventions: [] },
    repository: { status: 'refreshed', branch: 'main', head: 'abcdef1234567890', dirty: true, refreshedAt: '2026-12-02T09:59:00.000Z', note: null },
    nextAction: { text: 'Review and resolve 1 file conflict(s) before making further changes.', origin: 'inferred', reason: 'Unresolved conflicts exist.' },
    userNote: 'Please keep the public API stable.',
    warnings: [{ code: 'open_conflicts', severity: 'critical', message: '1 file conflict(s) unresolved.' }],
    provenance: { automatic: 2, manual: 3, inferred: 1 },
  };

  const render = (destination: Parameters<typeof getHandoffPlatform>[0]) =>
    renderHandoffMarkdown({ ...snapshot, destination }, { version: 3, platform: getHandoffPlatform(destination) });

  it('tags every item with its origin and explains the tags', () => {
    const md = render('claude_code');
    expect(md).toContain('**[auto]**');
    expect(md).toMatch(/\[auto\] Write limiter/);
    expect(md).toMatch(/\[inferred\] Add tests/);
    expect(md).toMatch(/\[manual\] \*\*Decision:\*\* Use in-memory store/);
  });

  it('puts warnings first, marks stale tests, and states that tests were reported not run', () => {
    const md = render('claude_code');
    expect(md.indexOf('Read this first')).toBeLessThan(md.indexOf('Current task'));
    expect(md).toContain('CRITICAL');
    expect(md).toMatch(/possibly stale/);
    expect(md).toMatch(/ContextBridge did not run them/);
  });

  it('labels the user message as manual and the next action as inferred', () => {
    const md = render('claude_code');
    expect(md).toMatch(/Message from the user\*\* \[manual\]: Please keep the public API stable\./);
    expect(md).toMatch(/\[inferred\] Review and resolve 1 file conflict/);
  });

  it('says plainly that nothing was injected, for every destination', () => {
    for (const platform of HANDOFF_PLATFORMS) {
      const md = render(platform.platformId);
      expect(md).toMatch(/did not inject this into/i);
      expect(md).toMatch(/automatic injection is not supported/i);
    }
  });

  it('tells Antigravity users to paste manually and does not cite a file convention for it', () => {
    const md = render('antigravity');
    expect(md).toMatch(/has not verified how Antigravity reads project instruction files/);
    expect(md).not.toMatch(/AGENTS\.md|CLAUDE\.md|GEMINI\.md/);
  });

  it('redacts secrets that slipped into the snapshot and stays within the size cap', () => {
    const md = renderHandoffMarkdown(
      { ...snapshot, summary: { value: 'Use sk_live_abcdefghijklmnopqrstuvwx to deploy', origin: 'manual' } },
      { version: 1, platform: getHandoffPlatform('generic_markdown') },
    );
    expect(md).not.toContain('sk_live_abcdefghijklmnopqrstuvwx');
    const huge = renderHandoffMarkdown(
      { ...snapshot, summary: { value: 'x '.repeat(100_000), origin: 'manual' }, notes: Array.from({ length: 4000 }, (_, i) => ({ title: `note ${i} ${'y'.repeat(80)}`, detail: null, status: 'pending' as const, origin: 'manual' as const, actor: { provider: null, model: null, sessionId: null } })) },
      { version: 1, platform: getHandoffPlatform('generic_markdown') },
    );
    expect(huge.length).toBeLessThanOrEqual(60_000);
    expect(huge).toMatch(/truncated to fit/);
  });

  it('is deterministic for identical input', () => {
    expect(render('codex')).toBe(render('codex'));
  });
});
