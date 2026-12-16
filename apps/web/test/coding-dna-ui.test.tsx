import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AnalyzeCodingDnaResultDto,
  CodingPatternHistoryDto,
  PersonalCodingDnaSnapshotDto,
  PersonalCodingPatternDto,
} from '@contextbridge/shared-types';
import { App, queryClient } from '../src/App';

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;
type Override = [(url: string, init?: RequestInit) => boolean, Handler];

const meta = { requestId: 'req_dna', timestamp: '2026-12-02T00:00:00.000Z' };
const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ok = (data: unknown) => json(200, { data, meta });
const err = (status: number, code: string, message: string) =>
  json(status, { error: { code, message, requestId: 'r' } });

const NOW = '2026-12-02T10:00:00.000Z';
const USER = { id: 'u1', email: 'dna@contextbridge.local', displayName: 'DNA User', roles: ['user'], status: 'active' };
const PROJ_1 = '11111111-1111-4111-8111-111111111111';
const PAT_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PAT_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const pattern1: PersonalCodingPatternDto = {
  id: PAT_1,
  userId: 'u1',
  projectId: PROJ_1,
  projectName: 'Core API',
  fingerprint: 'naming_formatting:quotes:single',
  category: 'naming_formatting',
  title: 'Prefers single quotes in TypeScript',
  description: 'Uses single quotes across source files.',
  scope: 'project',
  status: 'awaiting_review',
  authorship: 'user_authored',
  confidence: 0.78,
  observationCount: 2,
  sourceProjectIds: [PROJ_1],
  filePaths: ['src/app.ts'],
  evidence: [
    {
      projectId: PROJ_1,
      projectName: 'Core API',
      filePath: 'src/app.ts',
      excerpt: 'Observed single-quote preference in 4 files.',
      signal: 'single_quotes',
      authorship: 'user_authored',
      observedAt: NOW,
    },
  ],
  contradictsPatternIds: [PAT_2],
  enabledForContext: true,
  firstObservedAt: NOW,
  lastObservedAt: NOW,
  reviewedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
};

const pattern2: PersonalCodingPatternDto = {
  ...pattern1,
  id: PAT_2,
  fingerprint: 'naming_formatting:quotes:double',
  title: 'Prefers double quotes in Legacy UI',
  description: 'Uses double quotes in UI files.',
  scope: 'global',
  status: 'confirmed',
  authorship: 'ai_generated',
  confidence: 0.9,
  observationCount: 3,
  contradictsPatternIds: [PAT_1],
  reviewedAt: NOW,
};

const snapshot: PersonalCodingDnaSnapshotDto = {
  overview: {
    totalPatterns: 2,
    confirmedCount: 1,
    awaitingReviewCount: 1,
    inferredCount: 0,
    rejectedCount: 0,
    globalCount: 1,
    projectSpecificCount: 1,
    contradictionsCount: 2,
    enabledForContextCount: 2,
    languages: ['TypeScript'],
    frameworks: ['NestJS'],
    authorshipBreakdown: { user_authored: 1, ai_generated: 1, mixed: 0, unknown: 0 },
    lastAnalyzedAt: NOW,
  },
  patterns: [pattern1, pattern2],
  recentlyDiscovered: [pattern1],
  projects: [{ id: PROJ_1, name: 'Core API' }],
};

const historyList: CodingPatternHistoryDto[] = [
  {
    id: 'h1',
    patternId: PAT_1,
    action: 'discovered',
    previousState: {},
    newState: { status: 'inferred' },
    note: 'Discovered in Core API',
    createdAt: NOW,
  },
];

function mockApi(overrides: Override[] = []) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    for (const [m, h] of overrides) if (m(url, init)) return h(url, init);
    if (url.endsWith('/auth/me')) return ok(USER);
    if (url.endsWith('/users/me/preferences')) {
      return ok({
        defaultExplanationDepth: 'intermediate',
        theme: 'light',
        privacySettings: {
          allowWorkstyleObservation: true,
          requireApprovalForMemoryPromotion: true,
          redactDetectedSecretsOnImport: true,
        },
      });
    }
    if (url.endsWith('/personal-intelligence')) {
      return ok({
        identity: {
          id: 'id1',
          userId: 'u1',
          displayName: 'DNA User',
          roleTitle: 'Staff Engineer',
          summary: '',
          primaryLanguages: ['TypeScript'],
          preferredStack: [],
          tools: [],
          confirmedInstructions: [],
          updatedAt: NOW,
        },
        workstyle: { id: 'w1', userId: 'u1', codingStyle: '', communicationStyle: '', reviewPreferences: '', updatedAt: NOW },
        observations: [],
        goals: [],
      });
    }
    if (url.endsWith('/learning/settings')) {
      return ok({ learningPaused: false, defaultContextBudget: 3000, compressionLevel: 'balanced' });
    }
    if (url.endsWith('/personal-intelligence/coding-dna')) return ok(snapshot);
    if (url.endsWith(`/personal-intelligence/coding-dna/patterns/${PAT_1}/history`)) return ok(historyList);
    return err(404, 'NOT_FOUND', `Unhandled mock ${init?.method ?? 'GET'} ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const calls = (f: ReturnType<typeof mockApi>, method: string, contains: string) =>
  f.mock.calls.filter(([u, i]) => String(u).includes(contains) && ((i as RequestInit | undefined)?.method ?? 'GET') === method);
const bodyOf = (call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body));

beforeEach(() => {
  window.history.replaceState({}, '', '/personal?tab=coding-dna');
  document.cookie = 'cb_csrf_token=csrf_dna; path=/';
});

afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
  document.cookie = 'cb_csrf_token=; Max-Age=0; path=/';
});

describe('Personal Coding DNA Dashboard UI', () => {
  it('renders overview, authorship, contradictions, and filters patterns by status and scope', async () => {
    mockApi();
    render(<App />);

    const overview = await screen.findByRole('region', { name: 'Personal Coding DNA overview' });
    expect(await within(overview).findByText('1 confirmed · 1 unconfirmed')).toBeInTheDocument();
    expect(within(overview).getByText('1 global · 1 project-specific')).toBeInTheDocument();
    expect(within(overview).getByText('TypeScript')).toBeInTheDocument();

    const pat1Card = screen.getByTestId(`coding-pattern-${PAT_1}`);
    expect(within(pat1Card).getByText('Awaiting review')).toBeInTheDocument();
    expect(within(pat1Card).getByText('Project: Core API')).toBeInTheDocument();
    expect(within(pat1Card).getByText('User-authored')).toBeInTheDocument();
    expect(within(pat1Card).getByText(/Contradicts 1 other observed pattern/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'confirmed' } });
    expect(screen.queryByTestId(`coding-pattern-${PAT_1}`)).not.toBeInTheDocument();
    expect(screen.getByTestId(`coding-pattern-${PAT_2}`)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'all' } });
    fireEvent.change(screen.getByLabelText('Filter by scope'), { target: { value: 'project' } });
    expect(screen.getByTestId(`coding-pattern-${PAT_1}`)).toBeInTheDocument();
    expect(screen.queryByTestId(`coding-pattern-${PAT_2}`)).not.toBeInTheDocument();
  });

  it('supports inspecting evidence & history, analyzing projects, and user review actions', async () => {
    const analyzeResult: AnalyzeCodingDnaResultDto = {
      projectsScanned: 1,
      created: 1,
      updated: 0,
      skippedDuplicates: 2,
      contradictionsDetected: 0,
    };
    const fetchMock = mockApi([
      [(u, i) => u.endsWith('/personal-intelligence/coding-dna/analyze') && i?.method === 'POST', () => ok(analyzeResult)],
      [(u, i) => u.endsWith(`/personal-intelligence/coding-dna/patterns/${PAT_1}`) && i?.method === 'PATCH', () => ok({ ...pattern1, status: 'confirmed' })],
    ]);
    render(<App />);

    const pat1Card = await screen.findByTestId(`coding-pattern-${PAT_1}`);
    fireEvent.click(within(pat1Card).getByRole('button', { name: /Inspect evidence/ }));
    expect(await within(pat1Card).findByText('Observed single-quote preference in 4 files.')).toBeInTheDocument();
    expect(await within(pat1Card).findByText(/Discovered in Core API/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Analyze projects for Coding DNA' }));
    expect(await screen.findByText(/Scanned 1 project\(s\): 1 new, 0 updated, 2 duplicate observation\(s\) skipped\./)).toBeInTheDocument();

    fireEvent.click(within(pat1Card).getByRole('button', { name: 'Approve' }));
    await waitFor(() => {
      const patchCall = calls(fetchMock, 'PATCH', `/personal-intelligence/coding-dna/patterns/${PAT_1}`)[0];
      expect(patchCall).toBeDefined();
      expect(bodyOf(patchCall!)).toEqual({ action: 'approve', saveToMemory: true });
    });

    fireEvent.click(within(pat1Card).getByRole('button', { name: 'Make global' }));
    await waitFor(() => {
      const patchCalls = calls(fetchMock, 'PATCH', `/personal-intelligence/coding-dna/patterns/${PAT_1}`);
      expect(bodyOf(patchCalls[1]!)).toEqual({ action: 'set_scope', scope: 'global' });
    });

    fireEvent.click(within(pat1Card).getByRole('button', { name: 'Disable in context' }));
    await waitFor(() => {
      const patchCalls = calls(fetchMock, 'PATCH', `/personal-intelligence/coding-dna/patterns/${PAT_1}`);
      expect(bodyOf(patchCalls[2]!)).toEqual({ action: 'toggle_context', enabledForContext: false });
    });
  });
});
