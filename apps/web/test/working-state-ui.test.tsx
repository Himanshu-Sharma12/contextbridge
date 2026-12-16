import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HandoffPackageDto, HandoffPlatformDto, WorkingStateViewDto } from '@contextbridge/shared-types';
import { App, queryClient } from '../src/App';

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;
const meta = { requestId: 'req_ws', timestamp: '2026-12-02T00:00:00.000Z' };
const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ok = (data: unknown) => json(200, { data, meta });
const err = (status: number, code: string, message: string) => json(status, { error: { code, message, requestId: 'r' } });

const USER = { id: 'u1', email: 'ws@contextbridge.local', displayName: 'WS', roles: ['user'], status: 'active' };
const PROJECT = { id: 'proj-1', userId: 'u1', name: 'Demo Project', slug: 'demo', description: null, status: 'active', myRole: 'owner', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' };
const NOW = '2026-12-02T09:00:00.000Z';
const noActor = { provider: null, model: null, sessionId: null };

function viewOf(overrides: Partial<WorkingStateViewDto> = {}): WorkingStateViewDto {
  return {
    projectId: 'proj-1',
    version: 0,
    currentPhase: null,
    summary: '',
    nextAction: null,
    updatedAt: NOW,
    repository: { linked: false, label: null, branch: null, head: null, dirty: null, lastRefreshAt: null, lastRefreshStatus: 'never', note: null },
    activeTask: null,
    tasks: [],
    items: [],
    recentTests: [],
    recentFileChanges: [],
    openConflicts: [],
    latestHandoff: null,
    provenance: { automatic: 0, manual: 0, inferred: 0 },
    warnings: [{ code: 'no_active_task', severity: 'warning', message: 'No active task is set, so the handoff has no task objective.' }],
    ...overrides,
  };
}

const PLATFORMS: HandoffPlatformDto[] = [
  { platformId: 'claude_code', displayName: 'Claude Code', automaticInjection: 'none', deliveryMethods: [{ method: 'copy_prompt', availability: 'supported', note: 'Paste it as the first message.' }, { method: 'mcp', availability: 'unverified', note: 'Compatibility has not been verified.' }], suggestedFileName: 'HANDOFF.md', limitations: ['ContextBridge cannot inject context into a running Claude Code session.'] },
  { platformId: 'codex', displayName: 'Codex (OpenAI Codex CLI)', automaticInjection: 'none', deliveryMethods: [{ method: 'copy_prompt', availability: 'supported', note: 'Paste it.' }], suggestedFileName: 'HANDOFF.md', limitations: [] },
  { platformId: 'antigravity', displayName: 'Antigravity', automaticInjection: 'none', deliveryMethods: [{ method: 'workspace_file', availability: 'unverified', note: 'ContextBridge has not verified how Antigravity reads project instruction files.' }], suggestedFileName: 'HANDOFF.md', limitations: ['No Antigravity-specific integration exists.'] },
];

function packageOf(overrides: Partial<HandoffPackageDto> = {}): HandoffPackageDto {
  return {
    id: 'pkg-1', projectId: 'proj-1', taskId: 't1', version: 3, destination: 'codex', status: 'prepared', stateVersion: 5, repoHead: null, contentHash: 'h', estimatedTokens: 1234,
    snapshot: {
      schemaVersion: 1, generatedAt: NOW, projectId: 'proj-1', projectName: 'Demo Project', destination: 'codex',
      source: { provider: 'claude_code', model: 'sonnet', sessionId: null, origin: 'automatic', basis: 'Most recent activity reported by a tool' },
      phase: { value: null, origin: 'unknown' }, summary: { value: '', origin: 'unknown' }, task: null,
      progress: { completed: [], inProgress: [], pending: [], blocked: [] }, blockers: [], unresolvedIssues: [], notes: [], decisions: [],
      filesChanged: [], tests: [], errorsAndFixes: [], conflicts: [], instructions: [], memories: [], projectContext: null,
      repository: { status: 'not_linked', branch: null, head: null, dirty: null, refreshedAt: null, note: null },
      nextAction: { text: 'Continue: Add 429 tests', origin: 'inferred', reason: 'This subtask is in progress.' },
      userNote: null, warnings: [{ code: 'no_tests_recorded', severity: 'warning', message: 'No test or verification results are recorded.' }],
      provenance: { automatic: 4, manual: 2, inferred: 1 },
    },
    renderedMarkdown: '# Project handoff: Demo Project\n\n_Handoff v3_',
    suggestedFileName: 'HANDOFF.md', deliveryMethod: null, deliveredAt: null, taskHandoffId: null, supersedesId: null, createdAt: NOW,
    staleness: { isStale: false, reasons: [] }, duplicateOfExisting: false,
    ...overrides,
  };
}

interface Routes {
  view?: WorkingStateViewDto;
  packages?: HandoffPackageDto[];
  timeline?: Handler;
  overrides?: Array<[(url: string, init?: RequestInit) => boolean, Handler]>;
}

function mockApi(routes: Routes = {}) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    for (const [matches, handler] of routes.overrides ?? []) if (matches(url, init)) return handler(url, init);
    if (url.endsWith('/auth/me')) return ok(USER);
    if (url.endsWith('/users/me/preferences')) return ok({ defaultExplanationDepth: 'intermediate', theme: 'light', privacySettings: { allowWorkstyleObservation: true, requireApprovalForMemoryPromotion: true, redactDetectedSecretsOnImport: true } });
    if (url.includes('/projects?')) return ok({ items: [PROJECT], pagination: { page: 1, pageSize: 50, totalItems: 1, totalPages: 1 } });
    if (url.endsWith('/projects/proj-1/working-state')) return ok(routes.view ?? viewOf());
    if (url.includes('/working-state/timeline')) return routes.timeline ? routes.timeline(url, init) : ok({ items: [], nextBefore: null });
    if (url.endsWith('/handoff-platforms')) return ok(PLATFORMS);
    if (url.endsWith('/handoffs/providers')) return ok([{ provider: 'manual_copy', configured: true, note: 'Always available' }, { provider: 'ollama', configured: true, note: 'Local Ollama endpoint' }, { provider: 'openai', configured: false, note: 'OPENAI_API_KEY is not configured.' }, { provider: 'gemini', configured: false, note: 'GEMINI_API_KEY is not configured.' }]);
    if (url.endsWith('/projects/proj-1/handoff-packages') && (!init?.method || init.method === 'GET')) return ok(routes.packages ?? []);
    if (url.includes('/sessions?')) return ok([]);
    if (url.includes('/handoffs?')) return ok([]);
    return err(404, 'NOT_FOUND', `Unhandled mock ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const bodyOf = (call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body));
const calls = (fetchMock: ReturnType<typeof mockApi>, method: string, contains: string) =>
  fetchMock.mock.calls.filter(([url, init]) => String(url).includes(contains) && ((init as RequestInit | undefined)?.method ?? 'GET') === method);

async function clickPrepare() {
  const button = await screen.findByRole('button', { name: 'Prepare handoff' });
  await waitFor(() => expect(button).toBeEnabled()); // enabled once the destinations have loaded
  fireEvent.click(button);
}

beforeEach(() => {
  window.history.replaceState({}, '', '/working-state');
  document.cookie = 'cb_csrf_token=csrf_ws; path=/';
});
afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
  document.cookie = 'cb_csrf_token=; Max-Age=0; path=/';
});

describe('Working State & Handoff page', () => {
  it('is reachable from the sidebar', async () => {
    window.history.replaceState({}, '', '/');
    mockApi({ overrides: [[(u) => u.endsWith('/overview'), () => ok({ profileConfigured: true, projectsCount: 1, memoriesCount: 0, pendingReviewMemoriesCount: 0, handoffsCount: 0, outcomesCount: 0, recentActivity: [] })], [(u) => u.endsWith('/health/live'), () => ok({ status: 'ok', service: 's', uptimeSeconds: 1 })], [(u) => u.endsWith('/health/ready'), () => ok({ status: 'ready', database: 'up', pgvector: 'installed' })]] });
    render(<App />);
    fireEvent.click(await screen.findByRole('link', { name: 'Working State & Handoff' }));
    expect(await screen.findByText('Project working state and AI handoff')).toBeInTheDocument();
  });

  it('explains what to do when there are no projects', async () => {
    mockApi({ overrides: [[(u) => u.includes('/projects?'), () => ok({ items: [], pagination: { page: 1, pageSize: 50, totalItems: 0, totalPages: 0 } })]] });
    render(<App />);
    expect(await screen.findByText(/You have no projects yet/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Create one' })).toHaveAttribute('href', '/projects');
  });

  it('shows loading, then honest empty states for a brand-new project', async () => {
    mockApi();
    render(<App />);
    expect(await screen.findByText('Loading working state...')).toBeInTheDocument();
    expect(await screen.findByText('Current working state')).toBeInTheDocument();
    expect(screen.getByText(/separate from long-term memory/)).toBeInTheDocument();
    expect(screen.getByLabelText('Warnings')).toHaveTextContent(/No active task is set/);
    expect(screen.getByText(/No tasks yet/)).toBeInTheDocument();
    expect(screen.getByText(/No subtasks, blockers or notes recorded/)).toBeInTheDocument();
    expect(screen.getByText(/ContextBridge cannot say whether this work was verified/)).toBeInTheDocument();
    expect(screen.getByText(/No file changes recorded/)).toBeInTheDocument();
    expect(await screen.findByText(/No handoff prepared yet/)).toBeInTheDocument();
    expect(screen.getByText(/Nothing recorded yet\. Events appear here/)).toBeInTheDocument();
    expect(screen.getByText(/never reads secret files/)).toBeInTheDocument();
    expect(screen.getByText(/never stores file contents/)).toBeInTheDocument();
  });

  it('labels every item as automatic, manual or inferred, and says tests were reported not run', async () => {
    mockApi({
      view: viewOf({
        version: 7,
        currentPhase: 'Implementation',
        summary: 'Limiter exists.',
        activeTask: { id: 't1', userId: 'u1', projectId: 'proj-1', title: 'Add rate limiting', objective: 'Protect endpoints', status: 'in_progress', createdAt: NOW, updatedAt: NOW },
        tasks: [{ id: 't1', userId: 'u1', projectId: 'proj-1', title: 'Add rate limiting', objective: 'Protect endpoints', status: 'in_progress', createdAt: NOW, updatedAt: NOW }],
        items: [
          { id: 'i1', projectId: 'proj-1', taskId: 't1', parentItemId: null, kind: 'subtask', title: 'Write limiter', detail: null, status: 'completed', origin: 'automatic', actor: { provider: 'codex', model: 'gpt-x', sessionId: null }, createdAt: NOW, updatedAt: NOW, completedAt: NOW },
          { id: 'i2', projectId: 'proj-1', taskId: 't1', parentItemId: null, kind: 'blocker', title: 'CI is red', detail: null, status: 'blocked', origin: 'manual', actor: noActor, createdAt: NOW, updatedAt: NOW, completedAt: null },
        ],
        recentTests: [{ id: 'r1', projectId: 'proj-1', taskId: 't1', command: 'pnpm test', outcome: 'failed', total: 10, passed: 8, failed: 2, durationMs: null, summary: null, commitSha: null, origin: 'automatic', actor: { provider: 'codex', model: null, sessionId: null }, recordedAt: NOW }],
        recentFileChanges: [{ id: 'f1', projectId: 'proj-1', taskId: 't1', path: 'src/limiter.ts', changeType: 'added', contentHash: null, baseHash: null, origin: 'automatic', actor: { provider: 'codex', model: null, sessionId: null }, occurredAt: NOW }],
        provenance: { automatic: 3, manual: 1, inferred: 0 },
        warnings: [{ code: 'tests_failing', severity: 'critical', message: 'Latest result is failing for: pnpm test.' }],
      }),
    });
    render(<App />);
    await screen.findByText('Version 7', { exact: false });
    expect(screen.getByLabelText('Warnings')).toHaveTextContent(/critical/i);

    const writeRow = screen.getByText('Write limiter').closest('li') as HTMLElement;
    expect(within(writeRow).getByLabelText(/auto: Captured automatically/)).toBeInTheDocument();
    expect(within(writeRow).getByText('codex / gpt-x')).toBeInTheDocument();
    const blockerRow = screen.getByText('CI is red').closest('li') as HTMLElement;
    expect(within(blockerRow).getByLabelText(/manual: Entered or confirmed by a person/)).toBeInTheDocument();

    expect(screen.getByText(/ContextBridge never runs tests/)).toBeInTheDocument();
    expect(screen.getByText('pnpm test')).toBeInTheDocument();
    expect(screen.getByText('src/limiter.ts')).toBeInTheDocument();
    expect(screen.getByLabelText('Provenance')).toHaveTextContent('3');
  });

  it('saves the working state with the version it was based on (optimistic concurrency)', async () => {
    const fetchMock = mockApi({ view: viewOf({ version: 4, currentPhase: 'Design' }), overrides: [[(u, i) => u.endsWith('/working-state') && i?.method === 'PATCH', () => ok(viewOf({ version: 5 }))]] });
    render(<App />);
    const phase = await screen.findByLabelText(/Development phase/);
    fireEvent.change(phase, { target: { value: 'Implementation' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save working state' }));
    await waitFor(() => expect(calls(fetchMock, 'PATCH', '/working-state')).toHaveLength(1));
    expect(bodyOf(calls(fetchMock, 'PATCH', '/working-state')[0] as unknown[])).toMatchObject({ currentPhase: 'Implementation', expectedVersion: 4 });
    expect(((calls(fetchMock, 'PATCH', '/working-state')[0] as unknown[])[1] as RequestInit).headers).toMatchObject({ 'X-CSRF-Token': 'csrf_ws' });
  });

  it('shows the server message when the state changed underneath the user', async () => {
    mockApi({ view: viewOf({ version: 4 }), overrides: [[(u, i) => u.endsWith('/working-state') && i?.method === 'PATCH', () => err(409, 'STATE_VERSION_CONFLICT', 'The working state changed (now version 6). Reload it and review before saving.')]] });
    render(<App />);
    fireEvent.change(await screen.findByLabelText(/Development phase/), { target: { value: 'X' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save working state' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/changed \(now version 6\)/);
  });

  it('links a repository, and shows the refusal when the folder is not authorized', async () => {
    mockApi({ overrides: [[(u, i) => u.endsWith('/repository') && i?.method === 'PUT', () => err(403, 'LOCAL_PATH_NOT_AUTHORIZED', 'The requested path is not an authorized scan directory.')]] });
    render(<App />);
    fireEvent.change(await screen.findByLabelText('Repository folder'), { target: { value: '/etc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Link repository' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/not an authorized scan directory/);
  });

  it('refreshes a linked repository and reports what it found', async () => {
    const view = viewOf({ repository: { linked: true, label: 'projects/shop', branch: 'main', head: 'abcdef1234567890', dirty: true, lastRefreshAt: NOW, lastRefreshStatus: 'refreshed', note: null } });
    mockApi({ view, overrides: [[(u, i) => u.endsWith('/repository/refresh') && i?.method === 'POST', () => ok({ status: 'refreshed', reason: null, branch: 'main', head: 'abcdef1234567890', headChanged: false, dirty: true, changedFiles: [{ path: 'a.ts', changeType: 'modified', hashed: true }], omittedSensitiveFiles: 2, newConflicts: 1 })]] });
    render(<App />);
    expect(await screen.findByText('projects/shop')).toBeInTheDocument();
    expect(screen.getByText(/main · abcdef12/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh repository' }));
    expect(await screen.findByText(/1 changed file\(s\), 2 secret-like file\(s\) left out, 1 new conflict\(s\)/)).toBeInTheDocument();
  });

  it('puts conflicts in front of the user and only a click resolves them', async () => {
    const conflict = { id: 'c1', projectId: 'proj-1', filePath: 'src/app.ts', kind: 'divergent_edits' as const, severity: 'confirmed' as const, status: 'open' as const, summary: 'claude_code and codex both edited src/app.ts from the same starting version.', involved: [], detectedAt: NOW, resolvedAt: null, resolutionNote: null };
    const fetchMock = mockApi({ view: viewOf({ openConflicts: [conflict] }), overrides: [[(u, i) => u.includes('/conflicts/c1') && i?.method === 'PATCH', () => ok({ ...conflict, status: 'resolved' })]] });
    render(<App />);
    const region = await screen.findByRole('region', { name: 'File conflicts' });
    expect(region).toHaveTextContent(/did not merge or overwrite anything; you decide/);
    expect(within(region).getByText('src/app.ts')).toBeInTheDocument();
    expect(calls(fetchMock, 'PATCH', '/conflicts/')).toHaveLength(0); // nothing happens automatically

    fireEvent.change(within(region).getByLabelText('Conflict note'), { target: { value: 'merged by hand' } });
    fireEvent.click(within(region).getByRole('button', { name: 'I resolved it' }));
    await waitFor(() => expect(calls(fetchMock, 'PATCH', '/conflicts/c1')).toHaveLength(1));
    expect(bodyOf(calls(fetchMock, 'PATCH', '/conflicts/c1')[0] as unknown[])).toEqual({ status: 'resolved', note: 'merged by hand' });
  });

  it('records a manually reported test result labelled as manual', async () => {
    const fetchMock = mockApi({ overrides: [[(u, i) => u.endsWith('/test-results') && i?.method === 'POST', () => json(201, { data: { result: {}, duplicate: false }, meta })]] });
    render(<App />);
    fireEvent.change(await screen.findByLabelText('Test command'), { target: { value: 'pnpm typecheck' } });
    fireEvent.change(screen.getByLabelText('Test outcome'), { target: { value: 'failed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record result' }));
    await waitFor(() => expect(calls(fetchMock, 'POST', '/test-results')).toHaveLength(1));
    expect(bodyOf(calls(fetchMock, 'POST', '/test-results')[0] as unknown[])).toMatchObject({ command: 'pnpm typecheck', outcome: 'failed', origin: 'manual' });
  });
});

describe('Handoff preparation and review', () => {
  it('lists destinations, states that nothing is injected, and shows what each supports', async () => {
    mockApi();
    render(<App />);
    const select = (await screen.findByLabelText('Destination AI')) as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBe(3));
    expect([...select.options].map((o) => o.text)).toEqual(['Claude Code', 'Codex (OpenAI Codex CLI)', 'Antigravity']);
    expect(screen.getByText(/Automatic injection:/).closest('p')).toHaveTextContent('none');
    expect(screen.getByText(/unverified/)).toBeInTheDocument(); // the MCP claim is shown as unverified
    expect(screen.getByText(/cannot inject context into a running Claude Code session/)).toBeInTheDocument();

    fireEvent.change(select, { target: { value: 'antigravity' } });
    expect(screen.getByText(/has not verified how Antigravity reads project instruction files/)).toBeInTheDocument();
    expect(screen.getByText(/No Antigravity-specific integration exists/)).toBeInTheDocument();
  });

  it('prepares a handoff for the chosen destination and presents it for review', async () => {
    const pkg = packageOf();
    const fetchMock = mockApi({ overrides: [[(u, i) => u.endsWith('/handoff-packages') && i?.method === 'POST', () => json(201, { data: pkg, meta })]] });
    render(<App />);
    const destination = (await screen.findByLabelText('Destination AI')) as HTMLSelectElement;
    await waitFor(() => expect(destination.options.length).toBe(3));
    fireEvent.change(destination, { target: { value: 'codex' } });
    fireEvent.change(screen.getByLabelText(/Message to the next AI/), { target: { value: 'Keep the API stable' } });
    fireEvent.change(screen.getByLabelText('Previous AI tool'), { target: { value: 'claude_code' } });
    await clickPrepare();

    const review = await screen.findByLabelText('Handoff review');
    expect(bodyOf(calls(fetchMock, 'POST', '/handoff-packages')[0] as unknown[])).toMatchObject({
      destination: 'codex', refreshRepository: true, includeMemories: true, acknowledgeCompletedTask: false, note: 'Keep the API stable', source: { provider: 'claude_code' },
    });
    expect(within(review).getByText(/Review: handoff v3 for Codex/)).toBeInTheDocument();
    expect(within(review).getByText(/about 1,234 tokens/)).toBeInTheDocument();
    expect(within(review).getByText(/No test or verification results are recorded/)).toBeInTheDocument();
    expect(within(review).getByText('Continue: Add 429 tests')).toBeInTheDocument();
    expect(within(review).getByText('claude_code / sonnet')).toBeInTheDocument();
    expect((within(review).getByLabelText('Prepared handoff text') as HTMLTextAreaElement).value).toContain('# Project handoff: Demo Project');
    expect(await screen.findByText(/Handoff v3 prepared\. Review it below/)).toBeInTheDocument();
  });

  it('says so when nothing changed and no new version was created', async () => {
    mockApi({ overrides: [[(u, i) => u.endsWith('/handoff-packages') && i?.method === 'POST', () => json(201, { data: packageOf({ duplicateOfExisting: true }), meta })]] });
    render(<App />);
    await clickPrepare();
    expect(await screen.findByText(/Nothing changed since handoff v3, so no new version was created/)).toBeInTheDocument();
  });

  it('asks for confirmation before handing off a completed task, then resends with the acknowledgement', async () => {
    let attempts = 0;
    const fetchMock = mockApi({ overrides: [[(u, i) => u.endsWith('/handoff-packages') && i?.method === 'POST', () => {
      attempts += 1;
      return attempts === 1 ? err(409, 'TASK_ALREADY_COMPLETED', 'Task "Add rate limiting" is already completed. Confirm if you still want a handoff for it.') : json(201, { data: packageOf(), meta });
    }]] });
    render(<App />);
    await clickPrepare();
    expect(await screen.findByText(/already completed/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Prepare anyway' }));
    await screen.findByLabelText('Handoff review');
    const posts = calls(fetchMock, 'POST', '/handoff-packages');
    expect(posts).toHaveLength(2);
    expect(bodyOf(posts[0] as unknown[]).acknowledgeCompletedTask).toBe(false);
    expect(bodyOf(posts[1] as unknown[]).acknowledgeCompletedTask).toBe(true);
  });

  it('warns when a handoff is stale and when it was superseded', async () => {
    const stale = packageOf({ staleness: { isStale: true, reasons: [{ code: 'state_changed', message: 'The working state changed after this handoff was prepared (v5 → v8).' }, { code: 'repo_head_changed', message: 'The repository commit changed after this handoff was prepared.' }] } });
    mockApi({ packages: [stale, packageOf({ id: 'pkg-0', version: 2, status: 'superseded' })] });
    render(<App />);
    const review = await screen.findByLabelText('Handoff review');
    expect(within(review).getByRole('alert')).toHaveTextContent(/may be out of date/);
    expect(within(review).getByText(/changed after this handoff was prepared \(v5 → v8\)/)).toBeInTheDocument();
    expect(within(review).getByRole('button', { name: 'Prepare a fresh handoff' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /v2 · Codex/ }));
    expect(await screen.findByText(/Superseded by a newer version/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark as used' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument();
  });

  it('refetches the handoff list after the working state changes, so staleness is current', async () => {
    const fetchMock = mockApi({ packages: [packageOf()], overrides: [[(u, i) => u.endsWith('/working-state/items') && i?.method === 'POST', () => json(201, { data: { item: {}, duplicate: false }, meta })]] });
    render(<App />);
    await screen.findByLabelText('Handoff review');
    const listCalls = () => calls(fetchMock, 'GET', '/projects/proj-1/handoff-packages').length;
    const before = listCalls();

    fireEvent.change(screen.getByLabelText('Item title'), { target: { value: 'New piece of work' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(listCalls()).toBeGreaterThan(before));
  });

  it('copies to the clipboard and falls back gracefully when the clipboard is unavailable', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    mockApi({ packages: [packageOf()] });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Copy to clipboard' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('# Project handoff: Demo Project\n\n_Handoff v3_'));
    expect(await screen.findByText(/Copied to the clipboard/)).toBeInTheDocument();

    writeText.mockRejectedValueOnce(new Error('denied'));
    fireEvent.click(screen.getByRole('button', { name: 'Copy to clipboard' }));
    expect(await screen.findByText(/Could not access the clipboard/)).toBeInTheDocument();
  });

  it('downloads the suggested file name and reminds the user that they save it', async () => {
    const createObjectURL = vi.fn(() => 'blob:x');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    mockApi({ packages: [packageOf()] });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Download HANDOFF.md' }));
    expect(createObjectURL).toHaveBeenCalled();
    expect(click).toHaveBeenCalled();
    expect(await screen.findByText(/does not write files into your repository/)).toBeInTheDocument();
    click.mockRestore();
  });

  it('records manual use without claiming the tool received it', async () => {
    const fetchMock = mockApi({ packages: [packageOf()], overrides: [[(u, i) => u.endsWith('/delivered') && i?.method === 'POST', () => ok(packageOf({ status: 'delivered_manually' }))]] });
    render(<App />);
    fireEvent.change(await screen.findByLabelText('How you used it'), { target: { value: 'pasted_into_tool' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mark as used' }));
    await waitFor(() => expect(calls(fetchMock, 'POST', '/delivered')).toHaveLength(1));
    expect(bodyOf(calls(fetchMock, 'POST', '/delivered')[0] as unknown[])).toEqual({ method: 'pasted_into_tool' });
    expect(await screen.findByText(/cannot verify the tool received it/)).toBeInTheDocument();
  });

  it('will not send to a hosted provider without explicit authorization', async () => {
    const fetchMock = mockApi({ packages: [packageOf()], overrides: [[(u, i) => u.endsWith('/dispatch') && i?.method === 'POST', () => ok({ package: packageOf(), provider: 'openai', deliveryStatus: 'dispatch_failed', deliveryNote: 'OpenAI handoff unavailable: OPENAI_API_KEY is not configured.' })]] });
    render(<App />);
    fireEvent.change(await screen.findByLabelText('Send to'), { target: { value: 'openai' } });
    const send = screen.getByRole('button', { name: 'Send' });
    expect(send).toBeDisabled();
    expect(screen.getByText(/third party/)).toBeInTheDocument();
    expect(screen.getByText(/but no source code/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: /I authorize sending this handoff text to OpenAI/ }));
    expect(send).toBeEnabled();
    fireEvent.click(send);
    await waitFor(() => expect(calls(fetchMock, 'POST', '/dispatch')).toHaveLength(1));
    expect(bodyOf(calls(fetchMock, 'POST', '/dispatch')[0] as unknown[])).toEqual({ provider: 'openai', confirmExternalTransmission: true });
    expect(await screen.findByText(/dispatch failed/)).toBeInTheDocument();
    expect(screen.getAllByText(/OPENAI_API_KEY is not configured/).length).toBeGreaterThanOrEqual(1);
  });

  it('lets the user send to local Ollama without a consent box', async () => {
    const fetchMock = mockApi({ packages: [packageOf()], overrides: [[(u, i) => u.endsWith('/dispatch') && i?.method === 'POST', () => ok({ package: packageOf(), provider: 'ollama', deliveryStatus: 'dispatched_confirmed', deliveryNote: 'Delivered to local Ollama.' })]] });
    render(<App />);
    const send = await screen.findByRole('button', { name: 'Send' });
    expect(screen.queryByRole('checkbox', { name: /authorize sending/ })).not.toBeInTheDocument();
    expect(screen.getByText(/stays on this machine/)).toBeInTheDocument();
    fireEvent.click(send);
    await waitFor(() => expect(calls(fetchMock, 'POST', '/dispatch')).toHaveLength(1));
    expect(bodyOf(calls(fetchMock, 'POST', '/dispatch')[0] as unknown[])).toEqual({ provider: 'ollama', confirmExternalTransmission: false });
  });
});

describe('Task timeline', () => {
  const event = (id: string, type: string, summary: string, extra: Record<string, unknown> = {}) => ({ id, projectId: 'proj-1', taskId: null, eventType: type, summary, origin: 'automatic', actor: { provider: 'codex', model: 'gpt-x', sessionId: null }, refType: null, refId: null, payload: {}, occurredAt: NOW, ...extra });

  it('shows who did what, newest first, with origin and AI labels', async () => {
    mockApi({ timeline: () => ok({ items: [event('e1', 'test_result', 'Test result (passed): pnpm test'), event('e2', 'handoff_prepared', 'Handoff v2 prepared for Codex', { origin: 'manual', actor: noActor })], nextBefore: null }) });
    render(<App />);
    const rows = await screen.findAllByTestId('timeline-event');
    expect(rows).toHaveLength(2);
    expect(within(rows[0] as HTMLElement).getByText('codex / gpt-x')).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).getByText('test result')).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByLabelText(/manual:/)).toBeInTheDocument();
  });

  it('filters by event type and AI tool through the API', async () => {
    const urls: string[] = [];
    mockApi({ timeline: (url) => { urls.push(url); return ok({ items: [], nextBefore: null }); } });
    render(<App />);
    fireEvent.change(await screen.findByLabelText('Filter by event type'), { target: { value: 'file_change' } });
    fireEvent.change(screen.getByLabelText('Filter by AI tool'), { target: { value: 'codex' } });
    await waitFor(() => expect(urls.some((u) => u.includes('type=file_change') && u.includes('provider=codex'))).toBe(true));
  });

  it('loads older events with the cursor', async () => {
    const urls: string[] = [];
    mockApi({ timeline: (url) => {
      urls.push(url);
      return url.includes('before=') ? ok({ items: [event('e9', 'task_created', 'Task created: Older')], nextBefore: null }) : ok({ items: [event('e1', 'work_item', 'Subtask added: Newer')], nextBefore: '2026-12-02T08:00:00.000Z' });
    } });
    render(<App />);
    await screen.findByText('Subtask added: Newer');
    fireEvent.click(screen.getByRole('button', { name: 'Load older events' }));
    expect(await screen.findByText('Task created: Older')).toBeInTheDocument();
    expect(urls.some((u) => u.includes('before=2026-12-02T08%3A00%3A00.000Z'))).toBe(true);
    expect(screen.queryByRole('button', { name: 'Load older events' })).not.toBeInTheDocument();
  });

  it('surfaces a timeline error instead of showing a blank list', async () => {
    mockApi({ timeline: () => err(500, 'INTERNAL', 'Timeline is unavailable') });
    render(<App />);
    expect(await screen.findByText('Timeline is unavailable')).toBeInTheDocument();
  });
});
