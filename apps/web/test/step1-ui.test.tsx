import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App, queryClient } from '../src/App';
import { applyTheme } from '../src/lib/theme';

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;

const meta = { requestId: 'req_step1', timestamp: '2026-12-01T00:00:00.000Z' };
const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ok = (data: unknown) => json(200, { data, meta });

const USER = {
  id: 'user-1',
  email: 'step1@contextbridge.local',
  displayName: 'Step One',
  roles: ['user'],
  status: 'active',
};
const PROJECT = {
  id: 'proj-1',
  userId: 'user-1',
  name: 'Demo Project',
  slug: 'demo-project',
  description: null,
  status: 'active',
  myRole: 'owner',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};
const prefs = (theme: string) => ({
  defaultExplanationDepth: 'intermediate',
  theme,
  privacySettings: {
    allowWorkstyleObservation: true,
    requireApprovalForMemoryPromotion: true,
    redactDetectedSecretsOnImport: true,
  },
});

/** Installs a fetch mock; `overrides` take precedence over the shared defaults. */
function mockApi(overrides: Array<[(url: string, init?: RequestInit) => boolean, Handler]> = []) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    for (const [matches, handler] of overrides) {
      if (matches(url, init)) return handler(url, init);
    }
    if (url.endsWith('/auth/me')) return ok(USER);
    if (url.endsWith('/health/live')) return ok({ status: 'ok', service: 'contextbridge-api', uptimeSeconds: 1 });
    if (url.endsWith('/health/ready')) return ok({ status: 'ready', database: 'up', pgvector: 'installed' });
    if (url.endsWith('/overview')) {
      return ok({
        profileConfigured: true,
        projectsCount: 1,
        memoriesCount: 0,
        pendingReviewMemoriesCount: 0,
        handoffsCount: 0,
        outcomesCount: 0,
        recentActivity: [],
      });
    }
    if (url.includes('/projects?')) {
      return ok({ items: [PROJECT], pagination: { page: 1, pageSize: 50, totalItems: 1, totalPages: 1 } });
    }
    if (url.endsWith('/projects/proj-1/dna')) {
      return ok({ projectId: 'proj-1', latestScan: null, technologyProfile: null, architecture: null, decisions: [], scans: [] });
    }
    if (url.endsWith('/cross-project/patterns')) return ok([]);
    if (url.endsWith('/users/me/preferences')) return ok(prefs('system'));
    if (url.includes('/tasks?')) return ok([]);
    if (url.includes('/outcomes?')) return ok({ outcomes: [], failures: [] });
    return json(404, { error: { code: 'NOT_FOUND', message: `Unhandled mock ${url}`, requestId: 'req_404' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function mockMatchMedia(initialDark: boolean) {
  const listeners = new Set<(e: { matches: boolean }) => void>();
  const media = {
    matches: initialDark,
    addEventListener: (_: string, cb: (e: { matches: boolean }) => void) => listeners.add(cb),
    removeEventListener: (_: string, cb: (e: { matches: boolean }) => void) => listeners.delete(cb),
  };
  vi.stubGlobal('matchMedia', vi.fn(() => media));
  return {
    setDark(dark: boolean) {
      media.matches = dark;
      listeners.forEach((cb) => cb({ matches: dark }));
    },
    listenerCount: () => listeners.size,
  };
}

beforeEach(() => {
  window.history.replaceState({}, '', '/');
  document.cookie = 'cb_csrf_token=csrf_step1; path=/';
  document.documentElement.classList.remove('dark');
  document.documentElement.style.colorScheme = '';
});

afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
  document.cookie = 'cb_csrf_token=; Max-Age=0; path=/';
  document.documentElement.classList.remove('dark');
});

describe('Outcomes page: failure memory, tasks and states', () => {
  const OUTCOME = {
    id: 'out-1',
    taskId: 'task-1',
    handoffId: null,
    userId: 'user-1',
    projectId: 'proj-1',
    outcome: 'failure',
    summary: 'Deploy failed on the staging cluster',
    failedApproach: 'Global IP throttling',
    errorMessage: '429 Too Many Requests',
    workingSolution: 'Key the limiter by user id',
    lessonsLearned: 'Always key limits by user',
    suggestedMemoryIds: [],
    createdAt: '2026-12-01T10:00:00.000Z',
  };
  const FAILURE = {
    id: 'fail-1',
    userId: 'user-1',
    projectId: 'proj-1',
    taskId: 'task-1',
    failedApproach: 'Global IP throttling',
    errorMessage: '429 Too Many Requests on shared IP',
    workingSolution: 'Key the limiter by user id',
    solutionStatus: 'unverified',
    createdAt: '2026-12-01T10:00:00.000Z',
  };

  it('renders the failure records that the API returns (they were fetched but never shown before)', async () => {
    window.history.replaceState({}, '', '/outcomes?projectId=proj-1');
    mockApi([
      [(u) => u.includes('/outcomes?'), () => ok({ outcomes: [OUTCOME], failures: [FAILURE, { ...FAILURE, id: 'fail-2', failedApproach: 'Retry loop', errorMessage: 'ECONNRESET', workingSolution: null, solutionStatus: 'confirmed' }] })],
      [(u) => u.includes('/tasks?'), () => ok([{ id: 'task-1', userId: 'user-1', projectId: 'proj-1', title: 'Add rate limiting', objective: 'x', status: 'failed', createdAt: OUTCOME.createdAt, updatedAt: OUTCOME.createdAt }])],
    ]);
    render(<App />);

    const records = await screen.findAllByTestId('failure-record', undefined, { timeout: 3000 });
    expect(records).toHaveLength(2);
    expect(within(records[0] as HTMLElement).getByText(/Failed: Global IP throttling/)).toBeInTheDocument();
    expect(within(records[0] as HTMLElement).getByText(/429 Too Many Requests on shared IP/)).toBeInTheDocument();
    expect(within(records[0] as HTMLElement).getByText('fix unverified')).toBeInTheDocument();
    expect(within(records[1] as HTMLElement).getByText('fix confirmed')).toBeInTheDocument();
    expect(within(records[1] as HTMLElement).getByText('No fix recorded yet.')).toBeInTheDocument();

    expect(await screen.findByText('Add rate limiting')).toBeInTheDocument();
    expect(screen.getByText('failed')).toBeInTheDocument();
    expect(screen.getByText('Deploy failed on the staging cluster')).toBeInTheDocument();
  });

  it('explains empty states instead of showing blank sections', async () => {
    window.history.replaceState({}, '', '/outcomes');
    mockApi();
    render(<App />);
    expect(await screen.findByText(/No tasks yet\./)).toBeInTheDocument();
    expect(screen.getByText(/No outcomes recorded for this project yet/)).toBeInTheDocument();
    expect(screen.getByText(/No failures recorded\./)).toBeInTheDocument();
  });

  it('shows loading indicators while the history is being fetched', async () => {
    window.history.replaceState({}, '', '/outcomes');
    let release: (r: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    mockApi([[(u) => u.includes('/outcomes?'), () => pending]]);
    render(<App />);

    expect(await screen.findByText('Loading recorded outcomes...')).toBeInTheDocument();
    expect(screen.getByText('Loading failure records...')).toBeInTheDocument();

    release(ok({ outcomes: [], failures: [] }));
    expect(await screen.findByText(/No outcomes recorded for this project yet/)).toBeInTheDocument();
  });

  it('surfaces API errors instead of failing silently', async () => {
    window.history.replaceState({}, '', '/outcomes');
    mockApi([[(u) => u.includes('/outcomes?'), () => json(500, { error: { code: 'INTERNAL', message: 'History is unavailable', requestId: 'r' } })]]);
    render(<App />);
    expect(await screen.findByRole('alert')).toHaveTextContent('History is unavailable');
  });
});

describe('Theme preference is applied', () => {
  it('applies a saved dark theme after sign-in', async () => {
    mockMatchMedia(false);
    mockApi([[(u) => u.endsWith('/users/me/preferences'), () => ok(prefs('dark'))]]);
    render(<App />);
    await waitFor(() => expect(document.documentElement.classList.contains('dark')).toBe(true));
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('keeps the light theme even when the operating system prefers dark', async () => {
    mockMatchMedia(true);
    mockApi([[(u) => u.endsWith('/users/me/preferences'), () => ok(prefs('light'))]]);
    render(<App />);
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'));
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('follows the operating system in "system" mode, including live changes', async () => {
    const os = mockMatchMedia(true);
    mockApi();
    render(<App />);
    await waitFor(() => expect(document.documentElement.classList.contains('dark')).toBe(true));
    os.setDark(false);
    await waitFor(() => expect(document.documentElement.classList.contains('dark')).toBe(false));
    os.setDark(true);
    await waitFor(() => expect(document.documentElement.classList.contains('dark')).toBe(true));
  });

  it('applies the new theme immediately when Settings are saved, and sends the CSRF token', async () => {
    window.history.replaceState({}, '', '/settings');
    mockMatchMedia(false);
    const fetchMock = mockApi([
      [
        (u, init) => u.endsWith('/users/me/preferences') && init?.method === 'PATCH',
        (_u, init) => {
          const body = JSON.parse(String(init?.body)) as { theme: string };
          return ok(prefs(body.theme));
        },
      ],
    ]);
    render(<App />);

    const select = await screen.findByLabelText(/theme/i);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    fireEvent.change(select, { target: { value: 'dark' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save preferences' }));

    await waitFor(() => expect(document.documentElement.classList.contains('dark')).toBe(true));
    const patch = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH');
    expect((patch?.[1] as RequestInit).headers).toMatchObject({ 'X-CSRF-Token': 'csrf_step1' });
    expect(localStorage.length).toBe(0); // the preference lives in the account, not in the browser
  });

  it('restores the system theme and removes listeners when the dashboard unmounts', async () => {
    const os = mockMatchMedia(false);
    mockApi([[(u) => u.endsWith('/users/me/preferences'), () => ok(prefs('dark'))]]);
    const { unmount } = render(<App />);
    await waitFor(() => expect(document.documentElement.classList.contains('dark')).toBe(true));
    unmount();
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(os.listenerCount()).toBe(1); // only the system-mode listener installed by the reset
  });

  it('applyTheme works without matchMedia support (older browsers / jsdom)', () => {
    vi.stubGlobal('matchMedia', undefined);
    expect(() => applyTheme('system')).not.toThrow();
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    applyTheme('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });
});

describe('Project DNA local scan: authorization is explained to the user', () => {
  it('tells users that local scanning needs PROJECT_SCAN_ROOTS and shows the server refusal', async () => {
    window.history.replaceState({}, '', '/projects');
    mockApi([
      [
        (u, init) => u.endsWith('/projects/proj-1/dna/analyze') && init?.method === 'POST',
        () =>
          json(403, {
            error: {
              code: 'LOCAL_SCAN_DISABLED',
              message: 'Local folder scanning is disabled. Set PROJECT_SCAN_ROOTS on the server.',
              requestId: 'r',
            },
          }),
      ],
    ]);
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Read-Only Local Directory' }));
    expect(screen.getByText(/PROJECT_SCAN_ROOTS/, { selector: 'code' })).toBeInTheDocument();
    expect(screen.getByText(/never read/)).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('/absolute/path/to/repository'), { target: { value: '/Users/me/repo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run Read-Only Analysis' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Local folder scanning is disabled');
  });
});
