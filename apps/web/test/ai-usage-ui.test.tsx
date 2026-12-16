import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BudgetAlertDto,
  BudgetDto,
  BudgetProgressDto,
  CalculateCostsResultDto,
  PricingSnapshotDto,
  UsageBudgetsDto,
  UsageEfficiencyDto,
  UsageImportResultDto,
  UsageOverviewDto,
  UsageRecordResultDto,
} from '@contextbridge/shared-types';
import { App, queryClient } from '../src/App';

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;
type Override = [(url: string, init?: RequestInit) => boolean, Handler];

const meta = { requestId: 'req_usage', timestamp: '2026-12-02T00:00:00.000Z' };
const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ok = (data: unknown) => json(200, { data, meta });
const err = (status: number, code: string, message: string) =>
  json(status, { error: { code, message, requestId: 'r' } });

const NOW = '2026-12-02T09:00:00.000Z';
const USER = { id: 'u1', email: 'usage@contextbridge.local', displayName: 'Usage User', roles: ['user'], status: 'active' };
const PROJ_ID = '11111111-1111-4111-8111-111111111111';
const TASK_1 = '22222222-2222-4222-8222-222222222222';
const TASK_2 = '33333333-3333-4333-8333-333333333333';

const project = {
  id: PROJ_ID,
  userId: 'u1',
  name: 'Alpha',
  slug: 'alpha',
  description: null,
  status: 'active',
  myRole: 'owner',
  createdAt: NOW,
  updatedAt: NOW,
};

function makeEmptyOverview(overrides: Partial<UsageOverviewDto> = {}): UsageOverviewDto {
  return {
    range: { from: null, to: null, bucket: 'day' },
    filters: { provider: null, model: null, projectId: null, taskId: null, category: null },
    totals: {
      events: 0,
      succeeded: 0,
      failed: 0,
      statusUnknown: 0,
      input: { exact: 0, estimated: 0, eventsWithoutTokens: 0, combined: 0, includesEstimates: false },
      output: { exact: 0, estimated: 0, eventsWithoutTokens: 0, combined: 0, includesEstimates: false },
      cached: { exact: 0, estimated: 0, eventsWithoutTokens: 0, combined: 0, includesEstimates: false },
      reasoning: { exact: 0, estimated: 0, eventsWithoutTokens: 0, combined: 0, includesEstimates: false },
      total: { exact: 0, estimated: 0, eventsWithoutTokens: 0, combined: 0, includesEstimates: false },
      costs: [],
      avgDurationMs: null,
      durationKnownEvents: 0,
      retries: 0,
      corrections: 0,
    },
    series: [],
    byProvider: [],
    byModel: [],
    byProject: [],
    byTask: [],
    topSessions: [],
    topTasks: [],
    sourceMix: [],
    recent: [],
    budgets: [],
    alerts: [],
    forecast: {
      available: false,
      reason: 'Need at least 3 days of priced usage this month.',
      method: 'linear_run_rate',
      currency: null,
      spentSoFar: null,
      projectedMonthEnd: null,
      dailyAverage: null,
      basisDays: 0,
      basisEvents: 0,
      confidence: null,
    },
    trend: {
      available: false,
      reason: 'Need priced usage in both the last 7 days and the 7 days before.',
      currency: null,
      last7Days: null,
      previous7Days: null,
      changePercent: null,
    },
    options: {
      providers: ['openai', 'anthropic'],
      models: ['gpt-4o', 'claude-3-5-sonnet'],
      projects: [{ id: PROJ_ID, name: 'Alpha' }],
      tasks: [
        { id: TASK_1, title: 'Fix auth bug' },
        { id: TASK_2, title: 'Write docs' },
      ],
    },
    notes: [],
    ...overrides,
  };
}

const sampleBudget: BudgetDto = {
  id: 'b1',
  name: 'Monthly OpenAI',
  period: 'monthly',
  scope: 'provider',
  projectId: null,
  provider: 'openai',
  model: null,
  metric: 'cost',
  limit: 100,
  currency: 'USD',
  active: true,
  createdAt: NOW,
};

const sampleProgress: BudgetProgressDto = {
  budget: sampleBudget,
  periodStart: '2026-12-01T00:00:00.000Z',
  periodEnd: '2026-12-31T23:59:59.999Z',
  spent: 78,
  percent: 78,
  reachedThreshold: 75,
  nextThreshold: 90,
  status: 'warning',
  eventsWithUnknownCost: 1,
  eventsCounted: 5,
  note: '1 event in scope has no known cost and is not counted.',
};

const sampleAlert: BudgetAlertDto = {
  id: 'a1',
  budgetId: 'b1',
  budgetName: 'Monthly OpenAI',
  threshold: 75,
  periodStart: '2026-12-01T00:00:00.000Z',
  valueAtTrigger: 78,
  limit: 100,
  currency: 'USD',
  metric: 'cost',
  triggeredAt: NOW,
  acknowledged: false,
};

function makeRichOverview(): UsageOverviewDto {
  return makeEmptyOverview({
    totals: {
      events: 4,
      succeeded: 2,
      failed: 1,
      statusUnknown: 1,
      input: { exact: 1200, estimated: 400, eventsWithoutTokens: 1, combined: 1600, includesEstimates: true },
      output: { exact: 600, estimated: 200, eventsWithoutTokens: 1, combined: 800, includesEstimates: true },
      cached: { exact: 100, estimated: 0, eventsWithoutTokens: 1, combined: 100, includesEstimates: false },
      reasoning: { exact: 50, estimated: 0, eventsWithoutTokens: 1, combined: 50, includesEstimates: false },
      total: { exact: 1950, estimated: 600, eventsWithoutTokens: 1, combined: 2550, includesEstimates: true },
      costs: [
        {
          currency: 'USD',
          providerReported: 0.12,
          calculated: 0.08,
          supplied: 0.05,
          estimated: 0.02,
          total: 0.27,
          eventsWithCost: 3,
          eventsWithoutCost: 1,
        },
      ],
      avgDurationMs: 1250,
      durationKnownEvents: 3,
      retries: 2,
      corrections: 1,
    },
    series: [
      {
        bucketStart: '2026-12-01T00:00:00.000Z',
        label: '2026-12-01',
        events: 2,
        exactTokens: 1000,
        estimatedTokens: 300,
        costs: [{ currency: 'USD', amount: 0.15 }],
        failed: 0,
      },
      {
        bucketStart: '2026-12-02T00:00:00.000Z',
        label: '2026-12-02',
        events: 2,
        exactTokens: 950,
        estimatedTokens: 300,
        costs: [{ currency: 'USD', amount: 0.12 }],
        failed: 1,
      },
    ],
    byProvider: [
      {
        key: 'openai',
        label: 'openai',
        provider: 'openai',
        events: 3,
        exactTokens: 1950,
        estimatedTokens: 0,
        costs: [{ currency: 'USD', amount: 0.25 }],
        eventsWithoutCost: 0,
        failed: 1,
        avgDurationMs: 1100,
        exactShare: 1,
      },
      {
        key: 'anthropic',
        label: 'anthropic',
        provider: 'anthropic',
        events: 1,
        exactTokens: 0,
        estimatedTokens: 600,
        costs: [{ currency: 'USD', amount: 0.02 }],
        eventsWithoutCost: 0,
        failed: 0,
        avgDurationMs: 1400,
        exactShare: 0,
      },
    ],
    byModel: [
      {
        key: 'openai/gpt-4o',
        label: 'openai / gpt-4o',
        provider: 'openai',
        model: 'gpt-4o',
        events: 3,
        exactTokens: 1950,
        estimatedTokens: 0,
        costs: [{ currency: 'USD', amount: 0.25 }],
        eventsWithoutCost: 0,
        failed: 1,
        avgDurationMs: 1100,
        exactShare: 1,
      },
    ],
    byProject: [
      {
        key: PROJ_ID,
        label: 'Alpha',
        events: 4,
        exactTokens: 1950,
        estimatedTokens: 600,
        costs: [{ currency: 'USD', amount: 0.27 }],
        eventsWithoutCost: 1,
        failed: 1,
        avgDurationMs: 1250,
        exactShare: 0.75,
      },
    ],
    byTask: [
      {
        key: TASK_1,
        label: 'Fix auth bug',
        events: 4,
        exactTokens: 1950,
        estimatedTokens: 600,
        costs: [{ currency: 'USD', amount: 0.27 }],
        eventsWithoutCost: 1,
        failed: 1,
        avgDurationMs: 1250,
        exactShare: 0.75,
      },
    ],
    topTasks: [
      {
        key: TASK_1,
        label: 'Fix auth bug',
        events: 4,
        exactTokens: 1950,
        estimatedTokens: 600,
        costs: [{ currency: 'USD', amount: 0.27 }],
        eventsWithoutCost: 1,
        failed: 1,
        avgDurationMs: 1250,
        exactShare: 0.75,
      },
    ],
    sourceMix: [
      { recordOrigin: 'managed_request', measurementSource: 'provider_reported', events: 2, confidence: 'high (95%)' },
      { recordOrigin: 'session_import', measurementSource: 'tokenizer_estimate', events: 1, confidence: 'low (40%)' },
      { recordOrigin: 'manual_entry', measurementSource: 'subscription_unmetered', events: 1, confidence: 'unmetered (0%)' },
    ],
    recent: [
      {
        id: 'r1',
        occurredAt: NOW,
        recordedAt: NOW,
        provider: 'openai',
        model: 'gpt-4o',
        projectId: PROJ_ID,
        taskId: TASK_1,
        sessionId: null,
        handoffId: null,
        recordOrigin: 'managed_request',
        measurementSource: 'provider_reported',
        tokenQuality: 'exact',
        confidence: 0.95,
        inputTokens: 1000,
        outputTokens: 500,
        cachedTokens: 0,
        reasoningTokens: 0,
        totalTokens: 1500,
        contextWindowMax: null,
        contextUtilizationPct: null,
        durationMs: 900,
        requestStatus: 'succeeded',
        retryCount: 0,
        correctionCount: 0,
        taskCategory: 'debugging',
        costAmount: 0.12,
        costCurrency: 'USD',
        costBasis: 'provider_reported',
        costQuality: 'provider_reported',
        pricingId: null,
        note: 'Provider reported tokens and cost',
      },
      {
        id: 'r2',
        occurredAt: NOW,
        recordedAt: NOW,
        provider: 'anthropic',
        model: 'claude-3-5-sonnet',
        projectId: PROJ_ID,
        taskId: TASK_1,
        sessionId: null,
        handoffId: null,
        recordOrigin: 'session_import',
        measurementSource: 'tokenizer_estimate',
        tokenQuality: 'estimated',
        confidence: 0.4,
        inputTokens: 400,
        outputTokens: 200,
        cachedTokens: 0,
        reasoningTokens: 0,
        totalTokens: 600,
        contextWindowMax: null,
        contextUtilizationPct: null,
        durationMs: 1400,
        requestStatus: 'succeeded',
        retryCount: 1,
        correctionCount: 0,
        taskCategory: 'debugging',
        costAmount: 0.02,
        costCurrency: 'USD',
        costBasis: 'calculated',
        costQuality: 'estimated',
        pricingId: 'p1',
        note: 'Estimated from text length',
      },
      {
        id: 'r3',
        occurredAt: NOW,
        recordedAt: NOW,
        provider: 'openai',
        model: 'gpt-4o',
        projectId: PROJ_ID,
        taskId: TASK_1,
        sessionId: null,
        handoffId: null,
        recordOrigin: 'manual_entry',
        measurementSource: 'subscription_unmetered',
        tokenQuality: 'unavailable',
        confidence: 0,
        inputTokens: null,
        outputTokens: null,
        cachedTokens: null,
        reasoningTokens: null,
        totalTokens: null,
        contextWindowMax: null,
        contextUtilizationPct: null,
        durationMs: null,
        requestStatus: 'unknown',
        retryCount: null,
        correctionCount: null,
        taskCategory: 'debugging',
        costAmount: null,
        costCurrency: 'USD',
        costBasis: 'unavailable',
        costQuality: 'unavailable',
        pricingId: null,
        note: 'Subscription usage has no token counts or cost',
      },
    ],
    budgets: [sampleProgress],
    alerts: [sampleAlert],
  });
}

function makeEfficiency(): UsageEfficiencyDto {
  return {
    minimumTasksPerModel: 3,
    excluded: { mixedModelTasks: 1, tasksWithoutUsage: 0 },
    notes: ['Only single-model tasks are compared.'],
    categories: [
      {
        category: 'debugging',
        label: 'Debugging',
        tasksConsidered: 6,
        inferredCategoryShare: 0,
        comparable: true,
        reason: '2 models have at least 3 debugging tasks each.',
        ranking: [
          { rank: 1, provider: 'openai', model: 'gpt-4o', basis: '100% success rate, $0.04/success' },
          { rank: 2, provider: 'anthropic', model: 'claude-3-5-sonnet', basis: '67% success rate, $0.06/success' },
        ],
        models: [
          {
            provider: 'openai',
            model: 'gpt-4o',
            tasks: 3,
            success: 3,
            partial: 0,
            failure: 0,
            incomplete: 0,
            successRate: 1,
            avgTokensPerTask: 1500,
            avgCostPerTask: 0.04,
            costPerSuccess: 0.04,
            tokensPerSuccess: 1500,
            currency: 'USD',
            avgDurationMs: 900,
            avgRetries: 0,
            avgCorrections: 0,
            acceptanceRate: 1,
            requests: 3,
            exactShare: 1,
            sampleSufficient: true,
            caveats: [],
          },
          {
            provider: 'anthropic',
            model: 'claude-3-5-sonnet',
            tasks: 3,
            success: 2,
            partial: 1,
            failure: 0,
            incomplete: 0,
            successRate: 0.67,
            avgTokensPerTask: 1200,
            avgCostPerTask: 0.04,
            costPerSuccess: 0.06,
            tokensPerSuccess: 1800,
            currency: 'USD',
            avgDurationMs: 1100,
            avgRetries: 0.3,
            avgCorrections: 0,
            acceptanceRate: 0.75,
            requests: 3,
            exactShare: 0.5,
            sampleSufficient: true,
            caveats: ['50% of token counts are estimated.'],
          },
        ],
      },
      {
        category: 'documentation',
        label: 'Documentation',
        tasksConsidered: 2,
        inferredCategoryShare: 0.5,
        comparable: false,
        reason: 'Need at least 3 tasks per model for at least 2 models.',
        ranking: [],
        models: [
          {
            provider: 'openai',
            model: 'gpt-4o',
            tasks: 2,
            success: 2,
            partial: 0,
            failure: 0,
            incomplete: 0,
            successRate: 1,
            avgTokensPerTask: 800,
            avgCostPerTask: 0.02,
            costPerSuccess: 0.02,
            tokensPerSuccess: 800,
            currency: 'USD',
            avgDurationMs: 700,
            avgRetries: 0,
            avgCorrections: 0,
            acceptanceRate: null,
            requests: 2,
            exactShare: 1,
            sampleSufficient: false,
            caveats: [],
          },
        ],
      },
    ],
    recommendations: [
      {
        id: 'rec-1',
        kind: 'prefer_model',
        title: 'openai / gpt-4o performed better on Debugging',
        detail: 'Higher success rate and lower cost per success across 3 tasks each.',
        evidence: [
          { label: 'gpt-4o success rate', value: '100% (3/3)' },
          { label: 'claude-3-5-sonnet success rate', value: '67% (2/3)' },
        ],
        confidence: 'medium',
        subject: { category: 'debugging', provider: 'openai', model: 'gpt-4o' },
        action: 'suggestion_only',
      },
    ],
    tasks: [
      {
        taskId: TASK_1,
        title: 'Fix auth bug',
        projectId: PROJ_ID,
        category: 'debugging',
        categorySource: 'inferred',
        success: 'success',
        successBasis: 'Task completed',
        requests: 3,
        totalTokens: 1500,
        costs: [{ currency: 'USD', amount: 0.12 }],
        models: [{ provider: 'openai', model: 'gpt-4o', requests: 3 }],
        singleModel: true,
        durationMs: 900,
        retries: 0,
        corrections: 0,
        flagged: false,
      },
    ],
  };
}

const samplePricing: PricingSnapshotDto[] = [
  {
    id: 'p2',
    provider: 'openai',
    model: 'gpt-4o',
    inputPerMTok: 2.5,
    outputPerMTok: 10,
    cachedInputPerMTok: 1.25,
    reasoningPerMTok: null,
    currency: 'USD',
    effectiveFrom: '2026-11-01T00:00:00.000Z',
    source: 'provider_published',
    note: 'Updated rate',
    createdAt: NOW,
  },
  {
    id: 'p1',
    provider: 'openai',
    model: 'gpt-4o',
    inputPerMTok: 5,
    outputPerMTok: 15,
    cachedInputPerMTok: null,
    reasoningPerMTok: null,
    currency: 'USD',
    effectiveFrom: '2026-01-01T00:00:00.000Z',
    source: 'user_entered',
    note: 'Initial rate',
    createdAt: NOW,
  },
];

interface MockRoutes {
  overview?: UsageOverviewDto | ((url: string) => UsageOverviewDto);
  budgets?: UsageBudgetsDto;
  pricing?: PricingSnapshotDto[];
  efficiency?: UsageEfficiencyDto;
  overrides?: Override[];
}

function mockApi(routes: MockRoutes = {}) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    for (const [m, h] of routes.overrides ?? []) if (m(url, init)) return h(url, init);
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
    if (url.includes('/projects?')) {
      return ok({ items: [project], pagination: { page: 1, pageSize: 50, totalItems: 1, totalPages: 1 } });
    }
    if (url.includes('/usage/analytics/overview')) {
      const ov = typeof routes.overview === 'function' ? routes.overview(url) : (routes.overview ?? makeRichOverview());
      return ok(ov);
    }
    if (url.includes('/usage/analytics/efficiency')) {
      return ok(routes.efficiency ?? makeEfficiency());
    }
    if (url.endsWith('/usage/budgets') && (!init?.method || init.method === 'GET')) {
      return ok(routes.budgets ?? { budgets: [sampleBudget], progress: [sampleProgress], alerts: [sampleAlert] });
    }
    if (url.endsWith('/usage/pricing') && (!init?.method || init.method === 'GET')) {
      return ok(routes.pricing ?? samplePricing);
    }
    return err(404, 'NOT_FOUND', `Unhandled mock ${init?.method ?? 'GET'} ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const calls = (f: ReturnType<typeof mockApi>, method: string, contains: string) =>
  f.mock.calls.filter(([u, i]) => String(u).includes(contains) && ((i as RequestInit | undefined)?.method ?? 'GET') === method);
const bodyOf = (call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body));

beforeEach(() => {
  window.history.replaceState({}, '', '/ai-usage');
  document.cookie = 'cb_csrf_token=csrf_usage; path=/';
});

afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
  document.cookie = 'cb_csrf_token=; Max-Age=0; path=/';
});

describe('AI Usage & Efficiency UI', () => {
  it('navigates from the sidebar link and renders empty and error states', async () => {
    window.history.replaceState({}, '', '/');
    mockApi({
      overview: makeEmptyOverview(),
      budgets: { budgets: [], progress: [], alerts: [] },
      pricing: [],
      efficiency: {
        minimumTasksPerModel: 3,
        excluded: { mixedModelTasks: 0, tasksWithoutUsage: 0 },
        notes: [],
        categories: [],
        recommendations: [],
        tasks: [],
      },
    });
    render(<App />);

    const link = await screen.findByRole('link', { name: 'AI Usage & Efficiency' });
    expect(link.getAttribute('href')).toBe('/ai-usage');
    fireEvent.click(link);

    expect(await screen.findByText('No AI usage has been recorded yet.')).toBeInTheDocument();
    expect(await screen.findByText('No budgets yet. Create one below to get alerts as you approach a limit.')).toBeInTheDocument();
    expect(await screen.findByText('No prices entered yet, so no cost can be calculated.')).toBeInTheDocument();

    cleanup();
    queryClient.clear();
    mockApi({
      overrides: [[(u) => u.includes('/usage/analytics/overview'), () => err(500, 'INTERNAL', 'Analytics backend unavailable')]],
    });
    render(<App />);
    expect(await screen.findByText('Analytics backend unavailable')).toBeInTheDocument();
  });

  it('shows exact and estimated tokens separately, unavailable costs, cost quality breakdown, and forecast/trend reasons', async () => {
    mockApi({
      overview: makeRichOverview(),
    });
    render(<App />);

    const exactCard = await screen.findByTestId('card-exact');
    expect(within(exactCard).getByText('1,950')).toBeInTheDocument();
    expect(within(exactCard).getByText(/input 1,200 · output 600/)).toBeInTheDocument();

    const estCard = screen.getByTestId('card-estimated');
    expect(within(estCard).getByText('600')).toBeInTheDocument();
    expect(within(estCard).getByText(/Estimated from text length: not exact, shown separately/)).toBeInTheDocument();
    expect(within(estCard).getByText(/1 request\(s\) have no token counts at all\./)).toBeInTheDocument();

    const costCard = screen.getByTestId('card-cost');
    expect(within(costCard).getByText('$0.27')).toBeInTheDocument();
    expect(within(costCard).getByText(/provider-reported \$0\.12 · calculated \$0\.08 · supplied \$0\.05 · ESTIMATED \$0\.02/)).toBeInTheDocument();
    expect(within(costCard).getByText(/1 request\(s\) without a known cost are not included\./)).toBeInTheDocument();

    const forecastCard = screen.getByTestId('card-forecast');
    expect(within(forecastCard).getByText('unavailable')).toBeInTheDocument();
    expect(within(forecastCard).getByText('Need at least 3 days of priced usage this month.')).toBeInTheDocument();

    const trendCard = screen.getByTestId('card-trend');
    expect(within(trendCard).getByText('unavailable')).toBeInTheDocument();
    expect(within(trendCard).getByText('Need priced usage in both the last 7 days and the 7 days before.')).toBeInTheDocument();

    // Also verify cost card shows "unavailable" when no request has a known cost.
    cleanup();
    queryClient.clear();
    const noCostOverview = makeRichOverview();
    noCostOverview.totals.costs = [{ currency: 'USD', providerReported: 0, calculated: 0, supplied: 0, estimated: 0, total: 0, eventsWithCost: 0, eventsWithoutCost: 4 }];
    mockApi({ overview: noCostOverview });
    render(<App />);
    const unavailableCostCard = await screen.findByTestId('card-cost');
    expect(within(unavailableCostCard).getByText('unavailable')).toBeInTheDocument();
    expect(within(unavailableCostCard).getByText('No request has a known cost. Add prices to calculate it.')).toBeInTheDocument();
  });

  it('supports chart hover tooltip, metric toggle, and click-to-filter by period', async () => {
    const fetchMock = mockApi();
    render(<App />);

    const bar = await screen.findByTestId('bar-2026-12-01');
    fireEvent.mouseEnter(bar);
    const tooltip = await screen.findByTestId('trend-tooltip');
    expect(within(tooltip).getByText('2026-12-01')).toBeInTheDocument();
    expect(within(tooltip).getByText('Exact tokens: 1,000')).toBeInTheDocument();
    expect(within(tooltip).getByText('Estimated tokens: 300')).toBeInTheDocument();
    expect(within(tooltip).getByText('Cost: $0.15')).toBeInTheDocument();

    fireEvent.mouseLeave(bar);
    expect(screen.queryByTestId('trend-tooltip')).not.toBeInTheDocument();

    const metricGroup = screen.getByRole('group', { name: 'Chart metric' });
    fireEvent.click(within(metricGroup).getByRole('button', { name: 'Cost' }));
    expect(within(metricGroup).getByRole('button', { name: 'Cost' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('trend-chart')).toHaveAttribute('aria-label', 'Cost per period');

    fireEvent.click(within(metricGroup).getByRole('button', { name: 'Requests' }));
    expect(screen.getByTestId('trend-chart')).toHaveAttribute('aria-label', 'Requests per period');

    fireEvent.click(bar);
    await waitFor(() => {
      const overviewUrls = calls(fetchMock, 'GET', '/usage/analytics/overview').map(([u]) => String(u));
      expect(overviewUrls.some((u) => u.includes('from=2026-12-01T00%3A00%3A00.000Z') && u.includes('to=2026-12-01T23%3A59%3A59.999Z'))).toBe(true);
    });
  });

  it('updates query string for all filters, supports breakdown drill-down, and clears filters', async () => {
    const fetchMock = mockApi();
    render(<App />);
    await screen.findByTestId('card-requests');

    fireEvent.change(screen.getByLabelText('Filter by provider'), { target: { value: 'openai' } });
    fireEvent.change(screen.getByLabelText('Filter by model'), { target: { value: 'gpt-4o' } });
    fireEvent.change(screen.getByLabelText('Filter by project'), { target: { value: PROJ_ID } });
    fireEvent.change(screen.getByLabelText('Filter by task'), { target: { value: TASK_1 } });
    fireEvent.change(screen.getByLabelText('From date'), { target: { value: '2026-12-01' } });
    fireEvent.change(screen.getByLabelText('To date'), { target: { value: '2026-12-02' } });
    fireEvent.change(screen.getByLabelText('Time bucket'), { target: { value: 'week' } });

    await waitFor(() => {
      const lastUrl = String(calls(fetchMock, 'GET', '/usage/analytics/overview').at(-1)?.[0]);
      expect(lastUrl).toContain('provider=openai');
      expect(lastUrl).toContain('model=gpt-4o');
      expect(lastUrl).toContain(`projectId=${PROJ_ID}`);
      expect(lastUrl).toContain(`taskId=${TASK_1}`);
      expect(lastUrl).toContain('from=2026-12-01T00%3A00%3A00.000Z');
      expect(lastUrl).toContain('to=2026-12-02T23%3A59%3A59.999Z');
      expect(lastUrl).toContain('bucket=week');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => {
      const lastUrl = String(calls(fetchMock, 'GET', '/usage/analytics/overview').at(-1)?.[0]);
      expect(lastUrl).toContain('bucket=week');
      expect(lastUrl).not.toContain('provider=');
      expect(lastUrl).not.toContain('model=');
      expect(lastUrl).not.toContain('projectId=');
      expect(lastUrl).not.toContain('taskId=');
    });

    const groupBy = screen.getByRole('group', { name: 'Group by' });
    fireEvent.click(within(groupBy).getByRole('button', { name: 'provider' }));
    const providerBreakdown = screen.getByLabelText('Usage by provider');
    fireEvent.click(within(providerBreakdown).getByRole('button', { name: /anthropic/i }));

    await waitFor(() => {
      const lastUrl = String(calls(fetchMock, 'GET', '/usage/analytics/overview').at(-1)?.[0]);
      expect(lastUrl).toContain('provider=anthropic');
    });
  });

  it('renders data-source mix and recent-requests quality badges', async () => {
    mockApi();
    render(<App />);

    const sources = await screen.findByLabelText('Data sources');
    expect(within(sources).getByText('ContextBridge request')).toBeInTheDocument();
    expect(within(sources).getByText(/provider reported/)).toBeInTheDocument();
    expect(within(sources).getByText('Session import')).toBeInTheDocument();
    expect(within(sources).getByText('Manual entry')).toBeInTheDocument();

    const table = screen.getByRole('table', { name: 'Recent requests' });
    expect(within(table).getByText('exact')).toBeInTheDocument();
    expect(within(table).getByText('estimated')).toBeInTheDocument();
    expect(within(table).getByText('no counts')).toBeInTheDocument();
    expect(within(table).getByText('cost: provider-reported')).toBeInTheDocument();
    expect(within(table).getByText('cost: estimated')).toBeInTheDocument();
    expect(within(table).getByText('cost unavailable')).toBeInTheDocument();
  });

  it('handles budgets: progress bar ARIA values, alerts, acknowledge, create, pause, and delete', async () => {
    const fetchMock = mockApi({
      overrides: [
        [(u, i) => u.endsWith('/usage/alerts/a1/acknowledge') && i?.method === 'POST', () => ok({ acknowledged: true })],
        [(u, i) => u.endsWith('/usage/budgets') && i?.method === 'POST', () => ok({ ...sampleBudget, id: 'b2', name: 'Daily Cap' })],
        [(u, i) => u.endsWith('/usage/budgets/b1') && i?.method === 'PATCH', () => ok({ ...sampleBudget, active: false })],
        [(u, i) => u.endsWith('/usage/budgets/b1') && i?.method === 'DELETE', () => ok({ deleted: true })],
      ],
    });
    render(<App />);

    const bar = await screen.findByRole('progressbar', { name: 'Monthly OpenAI: 78% of budget' });
    expect(bar).toHaveAttribute('aria-valuenow', '78');
    expect(bar).toHaveAttribute('aria-valuemin', '0');
    expect(bar).toHaveAttribute('aria-valuemax', '100');

    const alertsList = screen.getByRole('list', { name: 'Budget alerts' });
    expect(within(alertsList).getByText(/75%/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge 75% alert for Monthly OpenAI' }));
    await waitFor(() => expect(calls(fetchMock, 'POST', '/usage/alerts/a1/acknowledge')).toHaveLength(1));

    fireEvent.click(within(screen.getByTestId('budget-Monthly OpenAI')).getByRole('button', { name: 'Pause' }));
    await waitFor(() => {
      const patchCall = calls(fetchMock, 'PATCH', '/usage/budgets/b1')[0];
      expect(patchCall).toBeDefined();
      expect(bodyOf(patchCall!)).toEqual({ active: false });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Delete budget Monthly OpenAI' }));
    await waitFor(() => expect(calls(fetchMock, 'DELETE', '/usage/budgets/b1')).toHaveLength(1));

    const createForm = screen.getByRole('form', { name: 'Create budget' });
    fireEvent.change(within(createForm).getByLabelText('Budget name'), { target: { value: 'Daily Cap' } });
    fireEvent.change(within(createForm).getByLabelText('Budget period'), { target: { value: 'daily' } });
    fireEvent.change(within(createForm).getByLabelText('Budget limit'), { target: { value: '15' } });
    fireEvent.click(within(createForm).getByRole('button', { name: 'Add budget' }));

    await waitFor(() => {
      const postCall = calls(fetchMock, 'POST', '/usage/budgets')[0];
      expect(postCall).toBeDefined();
      expect(bodyOf(postCall!)).toEqual({
        name: 'Daily Cap',
        period: 'daily',
        scope: 'all',
        metric: 'cost',
        limit: 15,
        currency: 'USD',
      });
    });
  });

  it('handles pricing: history list, adding a price, and calculate-missing-costs result', async () => {
    const calcResult: CalculateCostsResultDto = {
      priced: 3,
      skipped: [{ reason: 'no matching price at event time', count: 1 }],
    };
    const fetchMock = mockApi({
      overrides: [
        [(u, i) => u.endsWith('/usage/pricing') && i?.method === 'POST', () => ok(samplePricing[0])],
        [(u, i) => u.endsWith('/usage/costs/calculate') && i?.method === 'POST', () => ok(calcResult)],
      ],
    });
    render(<App />);

    const pricingGroup = await screen.findByTestId('pricing-openai / gpt-4o');
    expect(within(pricingGroup).getByText(/from 2026-11-01: in 2\.5 \/ out 10 \/ cached 1\.25 USD per 1M tokens — Updated rate/)).toBeInTheDocument();
    expect(within(pricingGroup).getByText(/in effect now/)).toBeInTheDocument();
    expect(within(pricingGroup).getByText(/superseded/)).toBeInTheDocument();

    const addForm = screen.getByRole('form', { name: 'Add price' });
    fireEvent.change(within(addForm).getByLabelText('Price provider'), { target: { value: 'anthropic' } });
    fireEvent.change(within(addForm).getByLabelText('Price model'), { target: { value: 'claude-3-5-sonnet' } });
    fireEvent.change(within(addForm).getByLabelText('Input price per million tokens'), { target: { value: '3' } });
    fireEvent.change(within(addForm).getByLabelText('Output price per million tokens'), { target: { value: '15' } });
    fireEvent.change(within(addForm).getByLabelText('Effective from'), { target: { value: '2026-12-01' } });
    fireEvent.click(within(addForm).getByRole('button', { name: 'Add price' }));

    await waitFor(() => {
      const postCall = calls(fetchMock, 'POST', '/usage/pricing')[0];
      expect(postCall).toBeDefined();
      expect(bodyOf(postCall!)).toEqual({
        provider: 'anthropic',
        model: 'claude-3-5-sonnet',
        inputPerMTok: 3,
        outputPerMTok: 15,
        currency: 'USD',
        source: 'user_entered',
        effectiveFrom: '2026-12-01T00:00:00.000Z',
      });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Calculate missing costs' }));
    const pricingSection = screen.getByRole('region', { name: 'Pricing' });
    const calcStatus = await within(pricingSection).findByRole('status');
    expect(calcStatus).toHaveTextContent('3 event(s) priced.');
    expect(calcStatus).toHaveTextContent('1 skipped: no matching price at event time.');
  });

  it('handles efficiency: category tabs, ranking, not comparable yet reasons, recommendation evidence, suggestion-only text, and setting task category', async () => {
    const fetchMock = mockApi({
      overrides: [
        [(u, i) => u.endsWith(`/usage/tasks/${TASK_1}/category`) && i?.method === 'PUT', () => ok({ taskId: TASK_1, category: 'coding' })],
      ],
    });
    render(<App />);

    const ranking = await screen.findByRole('list', { name: 'Ranking' });
    expect(within(ranking).getByText('openai / gpt-4o')).toBeInTheDocument();
    expect(within(ranking).getByText(/100% success rate/)).toBeInTheDocument();

    const docTab = screen.getByRole('tab', { name: /Documentation/i });
    fireEvent.click(docTab);
    const detail = await screen.findByTestId('category-detail');
    expect(within(detail).getByText(/Not comparable yet: Need at least 3 tasks per model for at least 2 models\./)).toBeInTheDocument();
    expect(within(detail).getByText(/50% of these tasks have a category guessed from their title/)).toBeInTheDocument();

    const rec = screen.getByTestId('rec-prefer_model');
    expect(within(rec).getByText('openai / gpt-4o performed better on Debugging')).toBeInTheDocument();
    const evidence = within(rec).getByLabelText('Evidence');
    expect(within(evidence).getByText('gpt-4o success rate')).toBeInTheDocument();
    expect(within(evidence).getByText('100% (3/3)')).toBeInTheDocument();
    expect(within(rec).getByText('Suggestion only. ContextBridge never switches a model or changes a provider setting for you.')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Category for Fix auth bug'), { target: { value: 'coding' } });
    await waitFor(() => {
      const putCall = calls(fetchMock, 'PUT', `/usage/tasks/${TASK_1}/category`)[0];
      expect(putCall).toBeDefined();
      expect(bodyOf(putCall!)).toEqual({ category: 'coding' });
    });
  });

  it('handles manual entry: omits blank fields, hides token inputs for unmetered, and supports JSON import', async () => {
    const recordRes: UsageRecordResultDto = {
      record: makeRichOverview().recent[0]!,
      duplicate: false,
    };
    const importRes: UsageImportResultDto = { created: 2, duplicates: 1, failed: [] };
    const fetchMock = mockApi({
      overrides: [
        [(u, i) => u.endsWith('/usage/analytics/events') && i?.method === 'POST', () => ok(recordRes)],
        [(u, i) => u.endsWith('/usage/analytics/import') && i?.method === 'POST', () => ok(importRes)],
      ],
    });
    render(<App />);

    const form = await screen.findByRole('form', { name: 'Manual usage entry' });
    fireEvent.change(within(form).getByLabelText('Provider'), { target: { value: 'openai' } });
    fireEvent.change(within(form).getByLabelText('Model'), { target: { value: 'gpt-4o' } });
    fireEvent.change(within(form).getByLabelText('Input tokens'), { target: { value: '500' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Record usage' }));

    await waitFor(() => {
      const postCall = calls(fetchMock, 'POST', '/usage/analytics/events')[0];
      expect(postCall).toBeDefined();
      expect(bodyOf(postCall!)).toEqual({
        provider: 'openai',
        model: 'gpt-4o',
        measurementSource: 'provider_reported',
        recordOrigin: 'manual_entry',
        inputTokens: 500,
      });
    });

    fireEvent.change(within(form).getByLabelText('Measurement source'), { target: { value: 'subscription_unmetered' } });
    expect(within(form).queryByLabelText('Input tokens')).not.toBeInTheDocument();
    expect(within(form).queryByLabelText('Output tokens')).not.toBeInTheDocument();
    expect(within(form).queryByLabelText('Cost amount')).not.toBeInTheDocument();

    fireEvent.click(within(form).getByRole('button', { name: 'Record usage' }));
    await waitFor(() => {
      const postCalls = calls(fetchMock, 'POST', '/usage/analytics/events');
      expect(postCalls).toHaveLength(2);
      expect(bodyOf(postCalls[1]!)).toEqual({
        provider: 'openai',
        model: 'gpt-4o',
        measurementSource: 'subscription_unmetered',
        recordOrigin: 'manual_entry',
      });
    });

    fireEvent.click(screen.getByText('Import a JSON list of events'));
    fireEvent.change(screen.getByLabelText('Events JSON'), {
      target: {
        value: JSON.stringify([
          { provider: 'openai', model: 'gpt-4o', measurementSource: 'imported_metadata', inputTokens: 100, outputTokens: 50 },
        ]),
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Import events' }));

    expect(await screen.findByText('2 created · 1 duplicate(s) skipped.')).toBeInTheDocument();
  });
});
