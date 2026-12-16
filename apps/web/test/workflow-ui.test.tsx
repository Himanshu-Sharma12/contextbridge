import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowDiffDto, WorkflowEdgeDto, WorkflowExportPreviewDto, WorkflowGraphDto, WorkflowNodeDetailDto, WorkflowNodeDto } from '@contextbridge/shared-types';
import { App, queryClient } from '../src/App';
import { EMPTY_FILTERS, layoutWorkflow, relatedKeys, visibleNodes } from '../src/features/workflow/layout';

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;
const meta = { requestId: 'req_wf', timestamp: '2026-12-02T00:00:00.000Z' };
const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ok = (data: unknown) => json(200, { data, meta });
const err = (status: number, code: string, message: string) => json(status, { error: { code, message, requestId: 'r' } });
const NOW = '2026-12-02T09:00:00.000Z';
const USER = { id: 'u1', email: 'wf@contextbridge.local', displayName: 'WF', roles: ['user'], status: 'active' };
const project = (myRole: 'owner' | 'viewer') => ({ id: 'proj-1', userId: 'u1', name: 'Shop', slug: 'shop', description: null, status: 'active', myRole, createdAt: NOW, updatedAt: NOW });

function node(key: string, o: Partial<WorkflowNodeDto> = {}): WorkflowNodeDto {
  const kind = o.kind ?? (key.startsWith('phase:') ? 'phase' : key.startsWith('task:') ? 'task' : 'module');
  return {
    key, kind, phaseKey: kind === 'phase' ? null : 'phase:backend', title: key, summary: `About ${key}`, source: 'derived', status: 'needs_verification',
    statusBasis: 'Detected in the repository analysis; nothing verifies it.', manualStatus: null, verification: { state: 'detected', basis: 'No test run is recorded.', tested: [], remaining: ['No test run is recorded for module x.'] },
    module: null, dependsOn: [], waitingOn: [], evidence: [], files: [], ai: [], usage: null, tests: [], nextAction: null, note: null, taskId: null, itemId: null, childCount: 0,
    editable: { status: true, details: false, dependencies: true }, ...o,
  };
}
const edge = (from: string, to: string, kind: WorkflowEdgeDto['kind'] = 'depends_on'): WorkflowEdgeDto => ({ id: `${kind}:${from}>${to}`, from, to, kind, origin: kind === 'depends_on' ? 'user' : 'derived', label: kind });

function graphOf(o: Partial<WorkflowGraphDto> = {}): WorkflowGraphDto {
  const nodes = o.nodes ?? [
    node('phase:backend', { title: 'Backend' }),
    node('phase:work', { title: 'Implementation work' }),
    node('module:apps/api', { title: 'apps/api', module: 'apps/api', files: ['apps/api/src/main.ts'] }),
    node('module:packages/shared', { title: 'packages/shared', module: 'packages/shared', status: 'completed', verification: { state: 'manually_marked', basis: 'Manually marked. No independent verification.', tested: [], remaining: [] }, manualStatus: 'completed' }),
    node('task:t1', { title: 'Add billing', phaseKey: 'phase:work', status: 'in_progress', source: 'working_state', taskId: 't1', ai: [{ provider: 'codex', model: 'gpt-x' }], editable: { status: true, details: true, dependencies: true } }),
    node('task:t2', { title: 'Ship checkout', phaseKey: 'phase:work', status: 'completed', source: 'working_state', verification: { state: 'independently_verified', basis: 'A tool-reported run scoped to the task passed at the current commit.', tested: ['pnpm test — passed (9 of 9), reported by a tool at commit abc1234'], remaining: [] }, taskId: 't2' }),
  ];
  return {
    schemaVersion: 1, projectId: 'proj-1', projectName: 'Shop', generatedAt: NOW, contentHash: 'a'.repeat(64),
    basis: { repositoryHead: 'abc1234', branch: 'main', workingStateVersion: 3, analysisScanId: 's1', latestSavedVersion: 1 },
    nodes, edges: o.edges ?? [edge('module:packages/shared', 'module:apps/api', 'workspace_dependency')],
    progress: { totalNodes: 4, completed: 2, independentlyVerified: 1, testsPassingCompleted: 0, manuallyCompleted: 1, toolReportedCompleted: 0, inProgress: 1, pending: 0, blocked: 0, needsVerification: 1, percentComplete: 50, percentIndependentlyVerified: 25 },
    gaps: [{ code: 'no_usage_recorded', severity: 'info', message: 'No AI token usage is recorded for this project. Usage is never estimated here.' }],
    modules: ['apps/api', 'packages/shared'], providers: ['codex'], usage: null, ...o,
  };
}

function detailOf(n: WorkflowNodeDto): WorkflowNodeDetailDto {
  return { node: n, dependsOnNodes: n.dependsOn.map((k) => ({ key: k, title: k, status: 'pending' as const })), dependentNodes: [], conventions: ['Strict TypeScript'], instructions: [], timeline: [], previousImplementation: [], outcomes: [], failures: [], suggestedActions: [], };
}

const diffOf = (o: Partial<WorkflowDiffDto> = {}): WorkflowDiffDto => ({
  from: { label: 'Version 1', version: 1 }, to: { label: 'Candidate (not saved)', version: null }, added: [{ key: 'task:t9', title: 'Brand new work', kind: 'task', source: 'working_state', status: 'pending' }],
  removed: [], statusChanges: [], newlyCompleted: [], newlyBlocked: [], lostVerification: [], unblocked: [], dependencyChanges: [], evidenceChanges: [], userNodesPreserved: 2, unchanged: 4, hasChanges: true, summary: '1 added', ...o,
});

type Override = [(url: string, init?: RequestInit) => boolean, Handler];
interface Routes { graph?: WorkflowGraphDto; role?: 'owner' | 'viewer'; overrides?: Override[] }
function mockApi(routes: Routes = {}) {
  const graph = routes.graph ?? graphOf();
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    for (const [m, h] of routes.overrides ?? []) if (m(url, init)) return h(url, init);
    if (url.endsWith('/auth/me')) return ok(USER);
    if (url.endsWith('/users/me/preferences')) return ok({ defaultExplanationDepth: 'intermediate', theme: 'light', privacySettings: { allowWorkstyleObservation: true, requireApprovalForMemoryPromotion: true, redactDetectedSecretsOnImport: true } });
    if (url.includes('/projects?')) return ok({ items: [project(routes.role ?? 'owner')], pagination: { page: 1, pageSize: 50, totalItems: 1, totalPages: 1 } });
    if (url.endsWith('/projects/proj-1/workflow')) return ok(graph);
    if (url.endsWith('/workflow/versions')) return ok([{ id: 'v1', version: 1, summary: 'Initial', nodeCount: 6, edgeCount: 1, contentHash: 'h', repositoryHead: 'abc1234def', createdAt: NOW, createdBy: 'u1' }]);
    const m = /\/workflow\/nodes\/([^/?]+)$/.exec(url);
    if (m && (!init?.method || init.method === 'GET')) {
      const key = decodeURIComponent(m[1]!);
      const n = graph.nodes.find((x) => x.key === key);
      return n ? ok(detailOf(n)) : err(404, 'NOT_FOUND', 'Workflow node not found');
    }
    return err(404, 'NOT_FOUND', `Unhandled mock ${init?.method ?? 'GET'} ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
const calls = (f: ReturnType<typeof mockApi>, method: string, contains: string) => f.mock.calls.filter(([u, i]) => String(u).includes(contains) && ((i as RequestInit | undefined)?.method ?? 'GET') === method);
const bodyOf = (call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body));

beforeAll(() => {
  // React Flow needs these browser APIs, which jsdom does not provide.
  class RO { observe() {} unobserve() {} disconnect() {} }
  vi.stubGlobal('ResizeObserver', RO);
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1; constructor(_t?: string) {} });
});
beforeEach(() => {
  window.history.replaceState({}, '', '/workflow');
  document.cookie = 'cb_csrf_token=csrf_wf; path=/';
});
afterEach(() => {
  queryClient.clear();
  document.cookie = 'cb_csrf_token=; Max-Age=0; path=/';
});

async function openOutline() {
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'Outline' }));
}

// ------------------------------------------------------------------------------------------------
describe('workflow layout (pure)', () => {
  const nodes = [
    node('phase:backend'), node('phase:work'),
    node('module:a', { phaseKey: 'phase:backend' }), node('module:b', { phaseKey: 'phase:backend' }), node('module:c', { phaseKey: 'phase:backend' }),
    node('task:1', { phaseKey: 'phase:work', source: 'working_state', status: 'in_progress', ai: [{ provider: 'codex', model: null }] }),
  ];
  const edges = [edge('module:a', 'module:b', 'workspace_dependency'), edge('module:b', 'module:c', 'workspace_dependency')];

  it('places lanes by phase and columns by dependency depth, deterministically', () => {
    const l1 = layoutWorkflow(nodes, edges);
    const l2 = layoutWorkflow([...nodes].reverse(), edges);
    expect([...l1.positions].sort()).toEqual([...l2.positions].sort());
    const p = (k: string) => l1.positions.get(k)!;
    expect(p('module:a').x).toBeLessThan(p('module:b').x);
    expect(p('module:b').x).toBeLessThan(p('module:c').x);
    expect(p('phase:work').y).toBeGreaterThan(p('module:a').y);
    expect(p('phase:backend').x).toBe(0);
    expect(l1.width).toBeGreaterThan(0);
  });

  it('never overlaps two nodes', () => {
    const many = [node('phase:backend'), ...Array.from({ length: 8 }, (_, i) => node(`module:m${i}`, { phaseKey: 'phase:backend' }))];
    const seen = new Set<string>();
    for (const { x, y } of layoutWorkflow(many, []).positions.values()) {
      const k = `${x},${y}`;
      expect(seen.has(k)).toBe(false);
      seen.add(k);
    }
  });

  it('survives a cycle without hanging', () => {
    const l = layoutWorkflow(nodes, [edge('module:a', 'module:b'), edge('module:b', 'module:a')]);
    expect(l.positions.size).toBe(nodes.length);
  });

  it('filters by status, module, provider and text; collapsed phases hide their items', () => {
    const keys = (f = EMPTY_FILTERS, c = new Set<string>()) => visibleNodes(nodes, f, c).map((n) => n.key);
    expect(keys()).toHaveLength(nodes.length);
    expect(keys({ ...EMPTY_FILTERS, statuses: ['in_progress'] })).toEqual(['phase:work', 'task:1']);
    expect(keys({ ...EMPTY_FILTERS, provider: 'codex' })).toEqual(['phase:work', 'task:1']);
    expect(keys({ ...EMPTY_FILTERS, search: 'MODULE:B' })).toEqual(['phase:backend', 'module:b']);
    expect(keys(EMPTY_FILTERS, new Set(['phase:backend']))).not.toContain('module:a');
    expect(keys(EMPTY_FILTERS, new Set(['phase:backend']))).toContain('phase:backend');
  });

  it('finds what a node waits on and what waits on it (transitively)', () => {
    const r = relatedKeys(edges, 'module:b');
    expect([...r.upstream]).toEqual(['module:a']);
    expect([...r.downstream]).toEqual(['module:c']);
  });
});

// ------------------------------------------------------------------------------------------------
describe('Project Workflow page', () => {
  it('is reachable from the sidebar', async () => {
    window.history.replaceState({}, '', '/');
    mockApi({ overrides: [[(u) => u.endsWith('/overview'), () => ok({ profileConfigured: true, projectsCount: 1, memoriesCount: 0, pendingReviewMemoriesCount: 0, handoffsCount: 0, outcomesCount: 0, recentActivity: [] })], [(u) => u.endsWith('/health/live'), () => ok({ status: 'ok', service: 's', uptimeSeconds: 1 })], [(u) => u.endsWith('/health/ready'), () => ok({ status: 'ready', database: 'up', pgvector: 'installed' })]] });
    render(<App />);
    fireEvent.click(await screen.findByRole('link', { name: 'Project Workflow' }));
    expect(await screen.findByText('Project workflow')).toBeInTheDocument();
  });

  it('explains what to do with no projects', async () => {
    mockApi({ overrides: [[(u) => u.includes('/projects?'), () => ok({ items: [], pagination: { page: 1, pageSize: 50, totalItems: 0, totalPages: 0 } })]] });
    render(<App />);
    expect(await screen.findByText(/You have no projects yet/)).toBeInTheDocument();
  });

  it('shows an honest empty state with what is missing, never fake nodes', async () => {
    const empty = graphOf({ nodes: [], edges: [], modules: [], providers: [], progress: { totalNodes: 0, completed: 0, independentlyVerified: 0, testsPassingCompleted: 0, manuallyCompleted: 0, toolReportedCompleted: 0, inProgress: 0, pending: 0, blocked: 0, needsVerification: 0, percentComplete: 0, percentIndependentlyVerified: 0 }, basis: { repositoryHead: null, branch: null, workingStateVersion: 0, analysisScanId: null, latestSavedVersion: null }, gaps: [{ code: 'no_evidence', severity: 'warning', message: 'There is no evidence to build a workflow from yet: no repository analysis and no working-state tasks.' }] });
    mockApi({ graph: empty });
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Generate project workflow' })).toBeEnabled();
    expect(await screen.findByText(/There is no evidence to build a workflow from yet/)).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Filters' })).not.toBeInTheDocument();
    expect(screen.getByText('0% complete')).toBeInTheDocument();
  });

  it('shows progress with independently verified work separated from manually completed work', async () => {
    mockApi();
    render(<App />);
    const progress = await screen.findByLabelText('Overall progress');
    expect(progress).toHaveTextContent('50% complete');
    expect(progress).toHaveTextContent('1 independently verified · 0 tests passing · 1 manually completed');
    expect(screen.getByRole('img', { name: '50% complete, 25% independently verified' })).toBeInTheDocument();
    expect(screen.getByLabelText('What is missing')).toHaveTextContent(/Usage is never estimated/);
  });

  it('renders the workflow as an interactive graph and expands/collapses phases', async () => {
    mockApi();
    render(<App />);
    expect(await screen.findByTestId('wf-node-module:apps/api')).toBeInTheDocument();
    expect(screen.getByTestId('wf-node-task:t1')).toHaveTextContent('Add billing');
    fireEvent.click(screen.getByLabelText('Collapse Backend'));
    await waitFor(() => expect(screen.queryByTestId('wf-node-module:apps/api')).not.toBeInTheDocument());
    expect(screen.getByTestId('wf-node-task:t1')).toBeInTheDocument(); // other phase unaffected
    fireEvent.click(screen.getByLabelText('Expand Backend'));
    expect(await screen.findByTestId('wf-node-module:apps/api')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all phases' }));
    await waitFor(() => expect(screen.queryByTestId('wf-node-task:t1')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Expand all phases' }));
    expect(await screen.findByTestId('wf-node-task:t1')).toBeInTheDocument();
  });

  it('clicking a graph node opens its details', async () => {
    mockApi();
    render(<App />);
    fireEvent.click(await screen.findByTestId('wf-node-module:apps/api'));
    expect(await screen.findByTestId('node-detail')).toHaveTextContent('apps/api');
  });

  it('distinguishes independently verified, manually completed and detected status on every node', async () => {
    mockApi();
    await openOutline();
    const outline = await screen.findByTestId('workflow-outline');
    const row = (title: string) => within(outline).getByText(title).closest('li')!;
    expect(row('Ship checkout')).toHaveTextContent('independently verified');
    expect(row('packages/shared')).toHaveTextContent('manually completed');
    expect(row('packages/shared')).not.toHaveTextContent('independently verified');
    expect(row('apps/api')).toHaveTextContent('Needs verification');
    expect(row('apps/api')).toHaveTextContent('detected');
    expect(row('apps/api')).not.toHaveTextContent('independently verified');
  });

  it('shows full details for a node, and warns when a completion is not independently verified', async () => {
    mockApi();
    await openOutline();
    fireEvent.click(await screen.findByRole('button', { name: /packages\/shared/ }));
    const panel = await screen.findByTestId('node-detail');
    expect(panel).toHaveTextContent('Not independently verified');
    expect(panel).toHaveTextContent('Description and objectives');
    expect(panel).toHaveTextContent('Strict TypeScript');
    expect(panel).toHaveTextContent('No AI provider or model is recorded for this node.');
    expect(panel).toHaveTextContent('No token usage is recorded for this node. None is estimated.');
    expect(panel).toHaveTextContent('No test results are recorded for this node.');
  });

  it('shows AI provider/model, supplied cost and tests when they exist — and labels estimates', async () => {
    const g = graphOf();
    const t = g.nodes.find((n) => n.key === 'task:t1')!;
    t.usage = { measurement: 'tokenizer_estimate', eventCount: 2, inputTokens: 1000, outputTokens: 250, totalTokens: 1250, suppliedCostUsd: null, note: 'Token counts are ESTIMATED from text length.' };
    t.tests = [{ command: 'pnpm test', outcome: 'failed', recordedAt: NOW, origin: 'automatic', possiblyStale: false, summary: '2 failing' }];
    t.files = ['apps/api/src/billing.ts'];
    mockApi({ graph: g });
    await openOutline();
    fireEvent.click(await screen.findByRole('button', { name: /Add billing/ }));
    const panel = await screen.findByTestId('node-detail');
    expect(panel).toHaveTextContent('codex / gpt-x');
    expect(within(panel).getByLabelText('Token usage')).toHaveTextContent('Tokens: 1250 (in 1000 / out 250) · 2 event(s)');
    expect(within(panel).getByLabelText('Token usage')).toHaveTextContent('Cost supplied: unavailable');
    expect(within(panel).getByLabelText('Token usage')).toHaveTextContent('ESTIMATED');
    expect(within(panel).getByLabelText('Test results')).toHaveTextContent('pnpm test — failed');
    expect(within(panel).getByLabelText('Related files')).toHaveTextContent('apps/api/src/billing.ts');
  });

  it('filters by status, module and AI provider', async () => {
    mockApi();
    await openOutline();
    expect(await screen.findByText(/Showing 4 of 4 items/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Blocked' }));
    expect(await screen.findByText(/Showing 0 of 4 items/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Blocked' }));
    fireEvent.click(screen.getByRole('button', { name: 'In progress' }));
    expect(await screen.findByText(/Showing 1 of 4 items/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    fireEvent.change(screen.getByLabelText('Filter by module'), { target: { value: 'apps/api' } });
    expect(await screen.findByText(/Showing 1 of 4 items/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Filter by module'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Filter by AI provider'), { target: { value: 'codex' } });
    expect(await screen.findByText(/Showing 1 of 4 items/)).toBeInTheDocument();
    expect(within(screen.getByTestId('workflow-outline')).getByText('Add billing')).toBeInTheDocument();
  });

  it('updates a status as a MANUAL change and refreshes the workflow', async () => {
    const f = mockApi({ overrides: [[(u, i) => u.includes('/workflow/nodes/') && i?.method === 'PATCH', () => ok({})]] });
    await openOutline();
    fireEvent.click(await screen.findByRole('button', { name: /apps\/api/ }));
    const select = await screen.findByLabelText('Status');
    fireEvent.change(select, { target: { value: 'completed' } });
    await waitFor(() => expect(calls(f, 'PATCH', '/workflow/nodes/module%3Aapps%2Fapi')).toHaveLength(1));
    expect(bodyOf(calls(f, 'PATCH', '/workflow/nodes/')[0]!)).toEqual({ status: 'completed' });
    expect(screen.getByText(/recorded as/)).toHaveTextContent('Marking something completed is recorded as manual, not verified.');
    // needs_verification is never offered as a manual choice
    expect(within(select).queryByRole('option', { name: /^Needs verification$/ })).not.toBeInTheDocument();
  });

  it('adds a task through the working state and selects it', async () => {
    const f = mockApi({ overrides: [[(u, i) => u.endsWith('/workflow/tasks') && i?.method === 'POST', () => json(201, { data: node('task:new', { title: 'Write docs', kind: 'task', phaseKey: 'phase:work' }), meta })]] });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add task' }));
    const submit = screen.getByRole('button', { name: 'Create task' });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText('New task title'), { target: { value: 'Write docs' } });
    fireEvent.change(screen.getByLabelText('New task objective'), { target: { value: 'Document the API' } });
    fireEvent.change(screen.getByLabelText('New task phase'), { target: { value: 'phase:work' } });
    fireEvent.click(submit);
    await waitFor(() => expect(calls(f, 'POST', '/workflow/tasks')).toHaveLength(1));
    expect(bodyOf(calls(f, 'POST', '/workflow/tasks')[0]!)).toEqual({ title: 'Write docs', objective: 'Document the API', phaseKey: 'phase:work' });
  });

  it('adds and removes dependencies, and marks a blocker', async () => {
    const g = graphOf();
    g.nodes.find((n) => n.key === 'task:t1')!.dependsOn = ['module:apps/api'];
    const f = mockApi({ graph: g, overrides: [[(u, i) => /\/(dependencies|blockers)$/.test(u) && (i?.method === 'PUT' || i?.method === 'POST'), () => ok({})]] });
    await openOutline();
    fireEvent.click(await screen.findByRole('button', { name: /Add billing/ }));
    expect(await screen.findByLabelText('Depends on')).toHaveTextContent('module:apps/api');
    fireEvent.change(screen.getByLabelText('Add dependency'), { target: { value: 'module:packages/shared' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(calls(f, 'PUT', '/dependencies')).toHaveLength(1));
    expect(bodyOf(calls(f, 'PUT', '/dependencies')[0]!)).toEqual({ dependsOn: ['module:apps/api', 'module:packages/shared'] });
    fireEvent.click(screen.getByRole('button', { name: 'Remove dependency on module:apps/api' }));
    await waitFor(() => expect(calls(f, 'PUT', '/dependencies')).toHaveLength(2));
    expect(bodyOf(calls(f, 'PUT', '/dependencies')[1]!)).toEqual({ dependsOn: [] });

    fireEvent.change(screen.getByLabelText('Blocker title'), { target: { value: 'Waiting on SMTP' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add blocker' }));
    await waitFor(() => expect(calls(f, 'POST', '/blockers')).toHaveLength(1));
    expect(bodyOf(calls(f, 'POST', '/blockers')[0]!)).toEqual({ title: 'Waiting on SMTP' });
  });

  it('surfaces a rejected dependency (cycle) to the user', async () => {
    mockApi({ overrides: [[(u, i) => u.endsWith('/dependencies') && i?.method === 'PUT', () => err(400, 'WORKFLOW_DEPENDENCY_CYCLE', 'That dependency would create a cycle.')]] });
    await openOutline();
    fireEvent.click(await screen.findByRole('button', { name: /Add billing/ }));
    fireEvent.change(await screen.findByLabelText('Add dependency'), { target: { value: 'module:apps/api' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('would create a cycle');
  });

  it('shows what was tested and what remains unverified, for each state', async () => {
    const g = graphOf();
    const mod = g.nodes.find((n) => n.key === 'module:apps/api')!;
    mod.verification = { state: 'tests_passing', basis: 'A project-wide run passed, but no recorded run is scoped to module apps/api.', tested: ['pnpm test — passed (9 of 9), reported by a tool [project-wide]'], remaining: ['No recorded run is scoped to module apps/api (a run that names its directory or package).', 'The run is not tied to a commit.'] };
    mockApi({ graph: g });
    await openOutline();
    fireEvent.click(await screen.findByRole('button', { name: /apps\/api/ }));
    const panel = await screen.findByTestId('node-detail');
    expect(within(panel).getByLabelText('What was tested')).toHaveTextContent('pnpm test — passed (9 of 9)');
    expect(within(panel).getByLabelText('Still unverified')).toHaveTextContent('No recorded run is scoped to module apps/api');
    expect(within(panel).getByLabelText('Still unverified')).toHaveTextContent('not tied to a commit');
    // tests passing is shown as its own state, never as independently verified
    expect(within(screen.getByTestId('workflow-outline')).getByText('apps/api').closest('li')).toHaveTextContent('tests passing');
    expect(panel).not.toHaveTextContent('independently verified');
  });

  it('shows a FAILED node prominently with an alert', async () => {
    const g = graphOf();
    const mod = g.nodes.find((n) => n.key === 'module:apps/api')!;
    mod.verification = { state: 'failed', basis: 'The latest test run scoped to module apps/api failed.', tested: [], remaining: ['Failing: pnpm --filter @shop/api test — failed (8 of 10)'] };
    mockApi({ graph: g });
    await openOutline();
    fireEvent.click(await screen.findByRole('button', { name: /apps\/api/ }));
    const panel = await screen.findByTestId('node-detail');
    expect(await within(panel).findByRole('alert')).toHaveTextContent('The latest relevant test run failed');
    expect(within(panel).getByText('Nothing relevant has been tested (or reported).')).toBeInTheDocument();
    expect(within(screen.getByTestId('workflow-outline')).getByText('apps/api').closest('li')).toHaveTextContent('failed');
  });

  it('explains independent verification for a verified node and lists what was tested', async () => {
    mockApi();
    await openOutline();
    fireEvent.click(await screen.findByRole('button', { name: /Ship checkout/ }));
    const panel = await screen.findByTestId('node-detail');
    expect(within(panel).getByLabelText('What was tested')).toHaveTextContent('reported by a tool at commit abc1234');
    expect(panel).not.toHaveTextContent('Not independently verified');
  });

  it('warns that a manually completed node is not independently verified', async () => {
    mockApi();
    await openOutline();
    fireEvent.click(await screen.findByRole('button', { name: /packages\/shared/ }));
    expect(await screen.findByRole('note')).toHaveTextContent('Not independently verified');
  });

  it('is read-only for viewers', async () => {
    mockApi({ role: 'viewer' });
    await openOutline();
    expect(screen.getByRole('button', { name: 'Refresh from repository' })).toBeDisabled();
    fireEvent.click(await screen.findByRole('button', { name: /Add billing/ }));
    await screen.findByTestId('node-detail');
    expect(screen.queryByLabelText('Status')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Add dependency')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add task' })).not.toBeInTheDocument();
    expect(screen.getByText(/Viewers can read the workflow but not regenerate it/)).toBeInTheDocument();
  });
});

// ------------------------------------------------------------------------------------------------
describe('regeneration, diff and versions', () => {
  const previewOf = (o: Record<string, unknown> = {}) => ({
    candidate: graphOf({ contentHash: 'b'.repeat(64), gaps: [{ code: 'no_tests_recorded', severity: 'info', message: 'No test results are recorded, so nothing can be marked verified.' }] }),
    diff: diffOf({ lostVerification: [{ key: 'module:apps/api', title: 'apps/api', kind: 'module', from: 'completed', to: 'needs_verification', verificationFrom: 'independently_verified', verificationTo: 'failed' }] }), refresh: { repository: { status: 'refreshed' }, analysis: { performed: true, note: 'Repository re-analysed read-only.' } },
    expectedHash: 'b'.repeat(64), canSave: true, saveBlockedReason: null, ...o,
  });

  it('shows the diff BEFORE anything is saved, then saves only after confirmation with the reviewed hash', async () => {
    const f = mockApi({ overrides: [
      [(u, i) => u.endsWith('/workflow/preview') && i?.method === 'POST', () => ok(previewOf())],
      [(u, i) => u.endsWith('/workflow/versions') && i?.method === 'POST', () => json(201, { data: { id: 'v2', version: 2 }, meta })],
    ] });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh from repository' }));
    const diff = await screen.findByTestId('workflow-diff');
    expect(diff).toHaveTextContent('1 added');
    expect(diff).toHaveTextContent('Brand new work');
    expect(diff).toHaveTextContent('2 of your own task/blocker nodes are preserved');
    expect(diff.textContent).toMatch(/lost independent verification|Lost independent verification/);
    expect(screen.getByLabelText('Regeneration preview')).toHaveTextContent('Repository re-analysed read-only.');
    expect(screen.getByLabelText('Missing information')).toHaveTextContent('nothing can be marked verified');
    expect(calls(f, 'POST', '/workflow/versions')).toHaveLength(0); // nothing saved by previewing

    fireEvent.change(screen.getByLabelText('Version summary'), { target: { value: 'After billing' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and save as a new version' }));
    await waitFor(() => expect(calls(f, 'POST', '/workflow/versions')).toHaveLength(1));
    expect(bodyOf(calls(f, 'POST', '/workflow/versions')[0]!)).toEqual({ expectedHash: 'b'.repeat(64), summary: 'After billing' });
    expect(await screen.findByText('Saved workflow version 2.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Regeneration preview')).not.toBeInTheDocument();
  });

  it('lets the user discard a preview without saving', async () => {
    const f = mockApi({ overrides: [[(u, i) => u.endsWith('/workflow/preview') && i?.method === 'POST', () => ok(previewOf())]] });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh from repository' }));
    await screen.findByTestId('workflow-diff');
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.queryByLabelText('Regeneration preview')).not.toBeInTheDocument();
    expect(calls(f, 'POST', '/workflow/versions')).toHaveLength(0);
  });

  it('offers no save when nothing changed', async () => {
    mockApi({ overrides: [[(u, i) => u.endsWith('/workflow/preview') && i?.method === 'POST', () => ok(previewOf({ canSave: false, saveBlockedReason: 'Nothing changed since version 1.', diff: diffOf({ hasChanges: false, added: [], summary: 'No changes since the previous workflow' }) }))]] });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh from repository' }));
    expect(await screen.findByText('Nothing changed since version 1.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirm and save as a new version' })).not.toBeInTheDocument();
  });

  it('tells the user to review again when the data moved on (stale preview), and saved nothing', async () => {
    mockApi({ overrides: [
      [(u, i) => u.endsWith('/workflow/preview') && i?.method === 'POST', () => ok(previewOf())],
      [(u, i) => u.endsWith('/workflow/versions') && i?.method === 'POST', () => err(409, 'WORKFLOW_PREVIEW_STALE', 'The workflow changed since you previewed it.')],
    ] });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh from repository' }));
    await screen.findByTestId('workflow-diff');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and save as a new version' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Refresh to review the latest changes');
    expect(screen.queryByText(/Saved workflow version/)).not.toBeInTheDocument();
  });

  it('lists saved versions, views one read-only, and compares versions', async () => {
    const f = mockApi({ overrides: [
      [(u) => u.endsWith('/workflow/versions/1'), () => ok({ id: 'v1', version: 1, summary: 'Initial', nodeCount: 6, edgeCount: 1, contentHash: 'h', repositoryHead: null, createdAt: NOW, createdBy: 'u1', graph: graphOf({ nodes: [node('module:old', { title: 'Old module' })] }), diffFromPrevious: null })],
      [(u) => u.includes('/workflow/diff?from=1'), () => ok(diffOf({ summary: '3 changes since v1' }))],
    ] });
    render(<App />);
    const list = await screen.findByLabelText('Saved versions');
    expect(list).toHaveTextContent('v1');
    expect(list).toHaveTextContent('6 nodes · 1 edges · abc1234');
    fireEvent.change(screen.getByLabelText('Compare from version'), { target: { value: '1' } });
    expect(await screen.findAllByText('3 changes since v1')).not.toHaveLength(0);
    expect(calls(f, 'GET', '/workflow/diff?from=1')).toHaveLength(1);

    fireEvent.click(within(list).getByRole('button', { name: 'View' }));
    expect(await screen.findByText(/Viewing saved version 1 \(read-only history\)/)).toBeInTheDocument();
    expect(await screen.findByTestId('wf-node-module:old')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add task' })).not.toBeInTheDocument(); // history cannot be edited
    fireEvent.click(screen.getAllByRole('button', { name: 'Back to live workflow' })[0]!);
    expect(await screen.findByTestId('wf-node-module:apps/api')).toBeInTheDocument();
  });
});

// ------------------------------------------------------------------------------------------------
describe('export', () => {
  const file = (name: string, o: Record<string, unknown> = {}) => ({ name, relativePath: `contextbridge/${name}`, content: `content of ${name}`, contentHash: name.length.toString(16).padStart(64, 'c'), bytes: 20, exists: false, existingHash: null, identicalToExisting: false, wouldOverwrite: false, containsPersonalData: name === 'PERSONAL_CODING_DNA.md', ...o });
  const previewOf = (o: Partial<WorkflowExportPreviewDto> = {}, files = [file('workflow.json'), file('PERSONAL_CODING_DNA.md'), file('AI_TOKEN_USAGE.md', { exists: true, existingHash: 'e'.repeat(64) })]): WorkflowExportPreviewDto => ({
    version: null, graphHash: 'g', files: files as WorkflowExportPreviewDto['files'],
    repository: { linked: true, label: 'shop', writeEnabled: true, writeBlockedReason: null, directory: 'contextbridge/' }, ...o,
  });
  const routes = (preview: WorkflowExportPreviewDto): Override[] => [
    [(u: string, i?: RequestInit) => u.endsWith('/workflow/export/preview') && i?.method === 'POST', () => ok(preview)],
    [(u: string, i?: RequestInit) => u.endsWith('/workflow/export') && i?.method === 'POST', () => ok({ written: [{ name: 'workflow.json', relativePath: 'contextbridge/workflow.json', bytes: 20, overwritten: false }], skipped: [{ name: 'AI_TOKEN_USAGE.md', reason: 'The file already exists and overwriting was not confirmed. It was left untouched.' }] })],
  ];

  it('writes nothing until files are reviewed, selected and the write is explicitly confirmed', async () => {
    const f = mockApi({ overrides: routes(previewOf()) });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Preview export' }));
    const list = await screen.findByLabelText('Export files');
    expect(list).toHaveTextContent('contextbridge/workflow.json');
    expect(list).toHaveTextContent('EXISTS and differs from this report');
    expect(list).toHaveTextContent('Contains personal workstyle information');
    expect(screen.getByRole('button', { name: /Write \d file\(s\) to contextbridge\// })).toBeDisabled();
    expect(calls(f, 'POST', '/workflow/export').filter(([u]) => String(u).endsWith('/workflow/export'))).toHaveLength(0);

    fireEvent.click(screen.getByLabelText(/I have reviewed these files/));
    fireEvent.click(screen.getByRole('button', { name: /Write 3 file\(s\) to contextbridge\// }));
    await waitFor(() => expect(calls(f, 'POST', '/workflow/export').filter(([u]) => String(u).endsWith('/workflow/export'))).toHaveLength(1));
    const body = bodyOf(calls(f, 'POST', '/workflow/export').find(([u]) => String(u).endsWith('/workflow/export'))!);
    expect(body.confirmWrite).toBe(true);
    const existing = body.files.find((x: { name: string }) => x.name === 'AI_TOKEN_USAGE.md');
    expect(existing).toMatchObject({ overwrite: false }); // never overwrites unless ticked
    expect(existing.existingHash).toBeUndefined();
    expect(body.files.every((x: { contentHash: string }) => /^[a-f0-9]{64}$/.test(x.contentHash))).toBe(true);
    expect(await screen.findByText('Created contextbridge/workflow.json')).toBeInTheDocument();
    expect(screen.getByText(/Skipped AI_TOKEN_USAGE.md: The file already exists/)).toBeInTheDocument();
  });

  it('sends overwrite and the reviewed on-disk hash only when the user ticks Overwrite', async () => {
    const f = mockApi({ overrides: routes(previewOf()) });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Preview export' }));
    await screen.findByLabelText('Export files');
    fireEvent.click(screen.getByLabelText('Overwrite the existing AI_TOKEN_USAGE.md'));
    fireEvent.click(screen.getByLabelText(/I have reviewed these files/));
    fireEvent.click(screen.getByRole('button', { name: /Write 3 file\(s\)/ }));
    await waitFor(() => expect(calls(f, 'POST', '/workflow/export').filter(([u]) => String(u).endsWith('/workflow/export'))).toHaveLength(1));
    const body = bodyOf(calls(f, 'POST', '/workflow/export').find(([u]) => String(u).endsWith('/workflow/export'))!);
    expect(body.files.find((x: { name: string }) => x.name === 'AI_TOKEN_USAGE.md')).toMatchObject({ overwrite: true, existingHash: 'e'.repeat(64) });
    expect(body.files.find((x: { name: string }) => x.name === 'workflow.json').overwrite).toBe(false);
  });

  it('disables writing and explains why when the server does not allow it, but keeps download', async () => {
    mockApi({ overrides: routes(previewOf({ repository: { linked: true, label: 'shop', writeEnabled: false, writeBlockedReason: 'Writing into repositories is disabled on this server (PROJECT_EXPORT_WRITE_ENABLED). You can still download the reports.', directory: 'contextbridge/' } })) });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Preview export' }));
    expect(await screen.findByRole('note')).toHaveTextContent('PROJECT_EXPORT_WRITE_ENABLED');
    expect(screen.getByLabelText(/I have reviewed these files/)).toBeDisabled();
    expect(screen.getByRole('button', { name: /Write \d file\(s\)/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Download workflow.json' })).toBeEnabled();
  });

  it('downloads a report without writing to the repository', async () => {
    const createUrl = vi.fn(() => 'blob:x');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: createUrl, revokeObjectURL: vi.fn() }));
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const f = mockApi({ overrides: [...routes(previewOf()), [(u: string) => u.includes('/export/files/workflow.json'), () => ok({ name: 'workflow.json', content: '{"a":1}', contentHash: 'h' })]] });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Preview export' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Download workflow.json' }));
    await waitFor(() => expect(clicked).toHaveBeenCalled());
    expect(createUrl).toHaveBeenCalled();
    expect(calls(f, 'POST', '/workflow/export').filter(([u]) => String(u).endsWith('/workflow/export'))).toHaveLength(0);
    clicked.mockRestore();
  });
});
