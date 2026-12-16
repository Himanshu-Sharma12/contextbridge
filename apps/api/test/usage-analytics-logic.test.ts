import { describe, expect, it } from 'vitest';
import type { BudgetDto } from '@contextbridge/shared-types';
import {
  type PriceSnapshot,
  type UsageRow,
  calculateCost,
  priceFor,
  resolveCost,
  tokenQuality,
  totalTokens,
} from '../src/modules/usage-analytics/usage-core';
import { applyFilter, buildSeries, bucketStart, groupRows, summarizeCosts, summarizeTotals } from '../src/modules/usage-analytics/usage-aggregate';
import { costTrend, crossedThresholds, evaluateBudget, forecastMonth, periodWindow } from '../src/modules/usage-analytics/usage-budget';
import {
  type OutcomeInfo,
  type TaskInfo,
  analyzeEfficiency,
  buildTaskRecords,
  classifySuccess,
  inferCategory,
  rankModels,
} from '../src/modules/usage-analytics/usage-efficiency';

const NOW = new Date('2026-12-15T12:00:00.000Z');
const day = (n: number, hour = 10) => new Date(Date.UTC(2026, 11, n, hour));
let seq = 0;
function row(o: Partial<UsageRow> = {}): UsageRow {
  return {
    id: `e${seq++}`, occurredAt: day(10), recordedAt: day(10), provider: 'openai', model: 'gpt-x', projectId: null, taskId: null, sessionId: null, handoffId: null,
    recordOrigin: 'api', measurementSource: 'provider_reported', confidence: 1, inputTokens: 1000, outputTokens: 500, cachedTokens: null, reasoningTokens: null,
    contextWindowMax: null, contextUtilizationPct: null, durationMs: null, requestStatus: 'succeeded', retryCount: null, correctionCount: null, taskCategory: null,
    costAmount: null, legacyCostUsd: null, costCurrency: 'USD', costBasis: null, pricingId: null, ...o,
  };
}
const price = (o: Partial<PriceSnapshot> = {}): PriceSnapshot => ({
  id: 'p1', provider: 'openai', model: 'gpt-x', inputPerMTok: 2, outputPerMTok: 8, cachedInputPerMTok: null, reasoningPerMTok: null, currency: 'USD', effectiveFrom: day(1), ...o,
});

describe('exact vs estimated vs unavailable (never blurred)', () => {
  it('labels token quality by measurement source', () => {
    expect(tokenQuality(row())).toBe('exact');
    expect(tokenQuality(row({ measurementSource: 'imported_metadata' }))).toBe('exact');
    expect(tokenQuality(row({ measurementSource: 'tokenizer_estimate' }))).toBe('estimated');
    expect(tokenQuality(row({ measurementSource: 'subscription_unmetered' }))).toBe('unavailable');
    expect(tokenQuality(row({ inputTokens: null, outputTokens: null }))).toBe('unavailable');
  });

  it('keeps exact and estimated totals in separate buckets and flags when estimates are included', () => {
    const t = summarizeTotals([
      row({ inputTokens: 100, outputTokens: 50 }),
      row({ measurementSource: 'tokenizer_estimate', inputTokens: 1000, outputTokens: 400 }),
      row({ measurementSource: 'subscription_unmetered', inputTokens: null, outputTokens: null }),
    ]);
    expect(t.total).toMatchObject({ exact: 150, estimated: 1400, eventsWithoutTokens: 1, combined: 1550, includesEstimates: true });
    expect(t.input).toMatchObject({ exact: 100, estimated: 1000 });
    const exactOnly = summarizeTotals([row()]);
    expect(exactOnly.total.includesEstimates).toBe(false);
  });

  it('sums only the counts present: no fabricated zeros', () => {
    expect(totalTokens(row({ inputTokens: null, outputTokens: null }))).toBeNull();
    expect(totalTokens(row({ inputTokens: 10, outputTokens: null }))).toBe(10);
    const t = summarizeTotals([row({ inputTokens: null, outputTokens: null, measurementSource: 'provider_reported' })]);
    expect(t.total.exact).toBe(0);
    expect(t.total.eventsWithoutTokens).toBe(1);
  });

  it('reports a cost only when one is recorded; unavailable stays unavailable', () => {
    expect(resolveCost(row())).toMatchObject({ amount: null, basis: 'unavailable', quality: 'unavailable' });
    const none = summarizeCosts([row(), row()]);
    expect(none).toEqual([expect.objectContaining({ eventsWithCost: 0, eventsWithoutCost: 2, total: 0 })]);
  });

  it('treats a cost attached to SUBSCRIPTION usage as unavailable (a subscription is not API spend)', () => {
    const c = resolveCost(row({ measurementSource: 'subscription_unmetered', costAmount: 5, costBasis: 'supplied' }));
    expect(c).toMatchObject({ amount: null, quality: 'unavailable' });
  });

  it('classifies cost quality: provider-reported, supplied, calculated, and calculated-from-estimates', () => {
    expect(resolveCost(row({ costAmount: 1, costBasis: 'provider_reported' })).quality).toBe('provider_reported');
    expect(resolveCost(row({ costAmount: 1, costBasis: 'supplied' })).quality).toBe('supplied');
    expect(resolveCost(row({ costAmount: 1, costBasis: 'calculated' })).quality).toBe('calculated');
    expect(resolveCost(row({ costAmount: 1, costBasis: 'calculated', measurementSource: 'tokenizer_estimate' })).quality).toBe('estimated');
    expect(resolveCost(row({ legacyCostUsd: 0.5 }))).toMatchObject({ amount: 0.5, currency: 'USD', basis: 'supplied' }); // pre-Step-6 rows
  });

  it('never merges cost qualities: each has its own total', () => {
    const [c] = summarizeCosts([
      row({ costAmount: 1, costBasis: 'provider_reported' }),
      row({ costAmount: 2, costBasis: 'calculated' }),
      row({ costAmount: 4, costBasis: 'supplied' }),
      row({ costAmount: 8, costBasis: 'calculated', measurementSource: 'tokenizer_estimate' }),
      row(),
    ]);
    expect(c).toMatchObject({ providerReported: 1, calculated: 2, supplied: 4, estimated: 8, total: 15, eventsWithCost: 4, eventsWithoutCost: 1 });
  });

  it('keeps currencies apart instead of adding them', () => {
    const costs = summarizeCosts([row({ costAmount: 1, costBasis: 'supplied' }), row({ costAmount: 5, costCurrency: 'EUR', costBasis: 'supplied' })]);
    expect(costs.map((c) => [c.currency, c.total])).toEqual([['EUR', 5], ['USD', 1]]);
  });
});

describe('cost calculation and historical pricing', () => {
  it('multiplies tokens by the snapshot price per million tokens', () => {
    const c = calculateCost(row({ inputTokens: 1_000_000, outputTokens: 500_000 }), price())!;
    expect(c.amount).toBe(6); // 1M*2 + 0.5M*8 = 2 + 4
    expect(c).toMatchObject({ currency: 'USD', pricingId: 'p1' });
  });

  it('prices cached input at the cached rate, or at the input rate with a note when none is set', () => {
    const withRate = calculateCost(row({ inputTokens: 1_000_000, outputTokens: 0, cachedTokens: 400_000 }), price({ cachedInputPerMTok: 0.5 }))!;
    expect(withRate.amount).toBeCloseTo(0.6 * 2 + 0.4 * 0.5, 6);
    const noRate = calculateCost(row({ inputTokens: 1_000_000, outputTokens: 0, cachedTokens: 400_000 }), price())!;
    expect(noRate.amount).toBe(2);
    expect(noRate.notes.join(' ')).toMatch(/Cached tokens were priced at the input rate/);
  });

  it('charges reasoning tokens separately only when the snapshot has a reasoning rate', () => {
    const base = row({ inputTokens: 0, outputTokens: 1_000_000, reasoningTokens: 500_000 });
    expect(calculateCost(base, price())!.amount).toBe(8);
    expect(calculateCost(base, price())!.notes.join(' ')).toMatch(/included in the output tokens/);
    expect(calculateCost(base, price({ reasoningPerMTok: 10 }))!.amount).toBe(13);
  });

  it('returns null (never zero) when token counts are missing, and for subscription usage', () => {
    expect(calculateCost(row({ inputTokens: null }), price())).toBeNull();
    expect(calculateCost(row({ outputTokens: null }), price())).toBeNull();
    expect(calculateCost(row({ measurementSource: 'subscription_unmetered' }), price())).toBeNull();
  });

  it('flags a cost calculated from estimated tokens as an estimate', () => {
    const c = calculateCost(row({ measurementSource: 'tokenizer_estimate' }), price())!;
    expect(c.notes.join(' ')).toMatch(/ESTIMATED/);
  });

  it('uses the price in effect AT the event time, and later price changes never rewrite the past', () => {
    const v1 = price({ id: 'v1', inputPerMTok: 2, effectiveFrom: day(1) });
    const v2 = price({ id: 'v2', inputPerMTok: 5, effectiveFrom: day(10) });
    const all = [v2, v1];
    expect(priceFor(all, 'openai', 'gpt-x', day(5))!.id).toBe('v1');
    expect(priceFor(all, 'openai', 'gpt-x', day(10))!.id).toBe('v2');
    expect(priceFor(all, 'openai', 'gpt-x', day(20))!.id).toBe('v2');
    expect(priceFor(all, 'OpenAI', 'GPT-X', day(5))!.id).toBe('v1'); // case-insensitive
    expect(priceFor(all, 'openai', 'gpt-x', new Date(day(1).getTime() - 1))).toBeNull(); // before any price: none
    expect(priceFor(all, 'openai', 'other-model', day(5))).toBeNull();
    // the old event keeps its old price even after v2 exists
    const old = row({ occurredAt: day(5), inputTokens: 1_000_000, outputTokens: 0 });
    expect(calculateCost(old, priceFor(all, old.provider, old.model, old.occurredAt)!)!.amount).toBe(2);
  });
});

describe('time series, filters and grouping', () => {
  it('builds a continuous series, with empty buckets rather than interpolation', () => {
    const rows = [row({ occurredAt: day(1) }), row({ occurredAt: day(4), measurementSource: 'tokenizer_estimate' })];
    const s = buildSeries(rows, 'day');
    expect(s.map((p) => p.label)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']);
    expect(s[1]).toMatchObject({ events: 0, exactTokens: 0, estimatedTokens: 0 });
    expect(s[0]).toMatchObject({ events: 1, exactTokens: 1500, estimatedTokens: 0 });
    expect(s[3]).toMatchObject({ events: 1, exactTokens: 0, estimatedTokens: 1500 });
  });

  it('buckets weeks from Monday and months from the 1st (UTC)', () => {
    expect(bucketStart(new Date('2026-12-17T09:00:00Z'), 'week').toISOString()).toBe('2026-12-14T00:00:00.000Z'); // Thursday -> Monday
    expect(bucketStart(new Date('2026-12-14T00:00:00Z'), 'week').toISOString()).toBe('2026-12-14T00:00:00.000Z');
    expect(bucketStart(new Date('2026-12-20T09:00:00Z'), 'month').toISOString()).toBe('2026-12-01T00:00:00.000Z');
    const m = buildSeries([row({ occurredAt: new Date('2026-10-20Z') }), row({ occurredAt: new Date('2026-12-02Z') })], 'month');
    expect(m.map((p) => p.label)).toEqual(['2026-10', '2026-11', '2026-12']);
  });

  it('filters by date range, provider, model, project, task and category', () => {
    const rows = [
      row({ occurredAt: day(1), provider: 'openai', model: 'a', projectId: 'p1', taskId: 't1', taskCategory: 'coding' }),
      row({ occurredAt: day(5), provider: 'gemini', model: 'b', projectId: 'p2', taskId: 't2', taskCategory: 'testing' }),
    ];
    expect(applyFilter(rows, { from: day(3) })).toHaveLength(1);
    expect(applyFilter(rows, { to: day(3) })).toHaveLength(1);
    expect(applyFilter(rows, { provider: 'GEMINI' })).toHaveLength(1);
    expect(applyFilter(rows, { model: 'a' })[0]!.projectId).toBe('p1');
    expect(applyFilter(rows, { projectId: 'p2' })).toHaveLength(1);
    expect(applyFilter(rows, { taskId: 't1' })).toHaveLength(1);
    expect(applyFilter(rows, { category: 'testing' })).toHaveLength(1);
    expect(applyFilter(rows, { provider: 'openai', model: 'b' })).toHaveLength(0);
  });

  it('groups by model with per-group exact share, cost and failures', () => {
    const g = groupRows(
      [row({ model: 'a', costAmount: 2, costBasis: 'supplied' }), row({ model: 'a', measurementSource: 'tokenizer_estimate', requestStatus: 'failed' }), row({ model: 'b' })],
      (r) => r.model, (k) => k,
    );
    const a = g.find((x) => x.key === 'a')!;
    expect(a).toMatchObject({ events: 2, failed: 1, exactShare: 0.5, eventsWithoutCost: 1, costs: [{ currency: 'USD', amount: 2 }] });
  });
});

describe('budgets: thresholds, scopes and periods', () => {
  const budget = (o: Partial<BudgetDto> = {}): BudgetDto => ({ id: 'b1', name: 'Monthly', period: 'monthly', scope: 'all', projectId: null, provider: null, model: null, metric: 'cost', limit: 100, currency: 'USD', active: true, createdAt: day(1).toISOString(), ...o });
  const spend = (amount: number, o: Partial<UsageRow> = {}) => row({ costAmount: amount, costBasis: 'supplied', occurredAt: day(10), ...o });

  it('crosses 50, 75, 90 and 100 percent exactly at the boundary, and not just below', () => {
    expect(crossedThresholds(49.99, 100)).toEqual([]);
    expect(crossedThresholds(50, 100)).toEqual([50]);
    expect(crossedThresholds(74.99, 100)).toEqual([50]);
    expect(crossedThresholds(75, 100)).toEqual([50, 75]);
    expect(crossedThresholds(89.99, 100)).toEqual([50, 75]);
    expect(crossedThresholds(90, 100)).toEqual([50, 75, 90]);
    expect(crossedThresholds(99.99, 100)).toEqual([50, 75, 90]);
    expect(crossedThresholds(100, 100)).toEqual([50, 75, 90, 100]);
    expect(crossedThresholds(250, 100)).toEqual([50, 75, 90, 100]);
    expect(crossedThresholds(5, 0)).toEqual([]);
  });

  it('reports status, reached and next threshold', () => {
    const at = (amount: number) => evaluateBudget(budget(), [spend(amount)], NOW);
    expect(at(10)).toMatchObject({ status: 'ok', reachedThreshold: null, nextThreshold: 50, percent: 10 });
    expect(at(50)).toMatchObject({ status: 'warning', reachedThreshold: 50, nextThreshold: 75 });
    expect(at(80)).toMatchObject({ status: 'warning', reachedThreshold: 75, nextThreshold: 90 });
    expect(at(95)).toMatchObject({ status: 'critical', reachedThreshold: 90, nextThreshold: 100 });
    expect(at(100)).toMatchObject({ status: 'exceeded', reachedThreshold: 100, nextThreshold: null });
  });

  it('uses the UTC calendar day for daily and the calendar month for monthly budgets', () => {
    expect(periodWindow('daily', NOW)).toEqual({ start: new Date('2026-12-15T00:00:00Z'), end: new Date('2026-12-16T00:00:00Z') });
    expect(periodWindow('monthly', NOW)).toEqual({ start: new Date('2026-12-01T00:00:00Z'), end: new Date('2027-01-01T00:00:00Z') });
    const rows = [spend(30, { occurredAt: day(15, 1) }), spend(40, { occurredAt: day(14, 23) }), spend(1000, { occurredAt: new Date('2026-11-30T23:59:59Z') })];
    expect(evaluateBudget(budget({ period: 'daily' }), rows, NOW).spent).toBe(30);
    expect(evaluateBudget(budget({ period: 'monthly' }), rows, NOW).spent).toBe(70);
  });

  it('scopes budgets to a project, provider or model', () => {
    const rows = [spend(10, { projectId: 'p1', provider: 'openai', model: 'a' }), spend(20, { projectId: 'p2', provider: 'gemini', model: 'b' })];
    expect(evaluateBudget(budget({ scope: 'project', projectId: 'p1' }), rows, NOW).spent).toBe(10);
    expect(evaluateBudget(budget({ scope: 'provider', provider: 'GEMINI' }), rows, NOW).spent).toBe(20);
    expect(evaluateBudget(budget({ scope: 'model', model: 'a' }), rows, NOW).spent).toBe(10);
    expect(evaluateBudget(budget(), rows, NOW).spent).toBe(30);
  });

  it('does NOT count events with unknown cost or another currency, and says so', () => {
    const p = evaluateBudget(budget(), [spend(60), row({ occurredAt: day(10) }), spend(500, { costCurrency: 'EUR' }), row({ measurementSource: 'subscription_unmetered', occurredAt: day(10) })], NOW);
    expect(p.spent).toBe(60);
    expect(p.eventsCounted).toBe(1);
    expect(p.eventsWithUnknownCost).toBe(2);
    expect(p.note).toMatch(/2 event\(s\) in scope have no known cost and are NOT counted/);
    expect(p.note).toMatch(/another currency/);
  });

  it('supports token budgets and notes when they include estimates', () => {
    const rows = [row({ occurredAt: day(10), inputTokens: 600, outputTokens: 0 }), row({ occurredAt: day(10), inputTokens: 100, outputTokens: 0, measurementSource: 'tokenizer_estimate' })];
    const p = evaluateBudget(budget({ metric: 'tokens', limit: 1000 }), rows, NOW);
    expect(p).toMatchObject({ spent: 700, percent: 70, reachedThreshold: 50 });
    expect(p.note).toMatch(/estimated token counts/);
  });
});

describe('forecast and trend (only with enough real data)', () => {
  const priced = (d: number, amount = 2) => row({ occurredAt: day(d), costAmount: amount, costBasis: 'supplied' });

  it('refuses to forecast without enough days, events or spread, and says why', () => {
    expect(forecastMonth([], NOW)).toMatchObject({ available: false, projectedMonthEnd: null });
    const early = forecastMonth([priced(1), priced(2), priced(3)], new Date('2026-12-04T12:00:00Z'));
    expect(early.available).toBe(false);
    expect(early.reason).toMatch(/Not enough data yet/);
    const fewEvents = forecastMonth([priced(10), priced(11), priced(12)], NOW);
    expect(fewEvents.available).toBe(false);
    const sameDay = forecastMonth(Array.from({ length: 20 }, () => priced(10)), NOW);
    expect(sameDay.available).toBe(false);
  });

  it('projects a linear run-rate when there is enough data, and ignores unpriced events', () => {
    const rows = [...Array.from({ length: 15 }, (_, i) => priced(i + 1)), ...Array.from({ length: 5 }, () => row({ occurredAt: day(5) }))];
    const f = forecastMonth(rows, NOW); // day 15 of December, 15 events x 2 = 30
    expect(f).toMatchObject({ available: true, currency: 'USD', spentSoFar: 30, dailyAverage: 2, method: 'linear_run_rate', basisEvents: 15 });
    expect(f.projectedMonthEnd).toBeCloseTo(30 + 2 * 16, 4);
    expect(f.confidence).toBe('low');
  });

  it('compares the last 7 days with the 7 before, and is unavailable without a baseline', () => {
    const rows = [priced(14, 6), priced(13, 6), priced(5, 4), priced(6, 4)];
    const t = costTrend(rows, NOW);
    expect(t).toMatchObject({ available: true, last7Days: 12, previous7Days: 8, changePercent: 50 });
    expect(costTrend([priced(14, 6)], NOW).available).toBe(false);
    expect(costTrend([], NOW).available).toBe(false);
  });
});

describe('model efficiency: comparable tasks, honest success, evidence-based', () => {
  let n = 0;
  const task = (o: Partial<TaskInfo> = {}): TaskInfo => ({ id: `t${n++}`, title: 'Implement the feature', objective: 'build it', projectId: 'p1', status: 'completed', ...o });
  const outcome = (taskId: string, o: string): OutcomeInfo => ({ taskId, outcome: o, createdAt: day(12) });
  /** One single-model task with usage. */
  function usageFor(t: TaskInfo, model: string, o: Partial<UsageRow> = {}, count = 1): UsageRow[] {
    return Array.from({ length: count }, () => row({ taskId: t.id, provider: 'p', model, taskCategory: 'coding', costAmount: 1, costBasis: 'calculated', inputTokens: 1000, outputTokens: 500, ...o }));
  }
  function analyze(spec: Array<{ model: string; tasks: number; success: number; cost?: number; tokens?: number; corrections?: number; category?: UsageRow['taskCategory']; status?: string; outcomes?: string }>, min = 3) {
    const tasks: TaskInfo[] = [];
    const events: UsageRow[] = [];
    const outcomes: OutcomeInfo[] = [];
    for (const s of spec) {
      for (let i = 0; i < s.tasks; i++) {
        const ok = i < s.success;
        const t = task({ status: ok ? 'completed' : (s.status ?? 'failed') });
        tasks.push(t);
        events.push(...usageFor(t, s.model, { costAmount: s.cost ?? 1, inputTokens: s.tokens ?? 1000, outputTokens: 0, taskCategory: s.category === undefined ? 'coding' : s.category, correctionCount: s.corrections ?? null }));
        if (s.outcomes) outcomes.push(outcome(t.id, ok ? 'success' : s.outcomes));
      }
    }
    return analyzeEfficiency(buildTaskRecords({ events, tasks, outcomes, overrides: [], acceptance: [] }), { minTasksPerModel: min });
  }

  it('counts only explicit success or completed tasks as success', () => {
    expect(classifySuccess({ status: 'completed' }, null).success).toBe('success');
    expect(classifySuccess({ status: 'in_progress' }, null).success).toBe('incomplete');
    expect(classifySuccess({ status: 'blocked' }, null).success).toBe('incomplete');
    expect(classifySuccess({ status: 'open' }, null).success).toBe('incomplete');
    expect(classifySuccess({ status: 'failed' }, null).success).toBe('failure');
    expect(classifySuccess({ status: 'completed' }, 'success').success).toBe('success');
    expect(classifySuccess({ status: 'completed' }, 'partial').success).toBe('partial');
    expect(classifySuccess({ status: 'completed' }, 'failure').success).toBe('failure'); // a recorded failure beats the status
    expect(classifySuccess({ status: 'in_progress' }, 'partial').success).toBe('partial');
    expect(classifySuccess({ status: 'completed' }, null).basis).toMatch(/weaker evidence/);
  });

  it('never treats failed, partial or unfinished tasks as successful in model metrics', () => {
    const a = analyze([{ model: 'm', tasks: 5, success: 2, status: 'in_progress' }]);
    const row0 = a.categories[0]!.models[0]!;
    expect(row0).toMatchObject({ tasks: 5, success: 2, incomplete: 3, failure: 0, successRate: 0.4 });
    const failed = analyze([{ model: 'm', tasks: 4, success: 1, status: 'failed' }]).categories[0]!.models[0]!;
    expect(failed).toMatchObject({ success: 1, failure: 3, successRate: 0.25 });
  });

  it('counts the spend of failed tasks against a model (cost per success includes wasted spend)', () => {
    const m = analyze([{ model: 'm', tasks: 4, success: 2, cost: 3 }]).categories[0]!.models[0]!;
    expect(m.avgCostPerTask).toBe(3);
    expect(m.costPerSuccess).toBe(6); // 4 tasks x 3 / 2 successes
  });

  it('compares models ONLY within the same category', () => {
    const a = analyze([
      { model: 'cheap', tasks: 4, success: 4, cost: 1, category: 'coding' },
      { model: 'pricey', tasks: 4, success: 4, cost: 5, category: 'testing' },
    ]);
    expect(a.categories.map((c) => c.category).sort()).toEqual(['coding', 'testing']);
    for (const c of a.categories) {
      expect(c.comparable).toBe(false);
      expect(c.ranking).toEqual([]);
      expect(c.reason).toMatch(/Only one model/);
    }
    expect(a.recommendations.filter((r) => r.kind === 'prefer_model' || r.kind === 'cheaper_model_may_suffice')).toHaveLength(0);
  });

  it('refuses to rank or recommend with too few comparable tasks, and asks for more data', () => {
    const a = analyze([{ model: 'a', tasks: 2, success: 2, cost: 1 }, { model: 'b', tasks: 6, success: 6, cost: 9 }]);
    const c = a.categories[0]!;
    expect(c.comparable).toBe(false);
    expect(c.ranking).toEqual([]);
    expect(c.reason).toMatch(/At least two models need 3\+ comparable tasks each/);
    expect(a.recommendations.map((r) => r.kind)).toEqual(['collect_more_data']);
    expect(c.models.find((m) => m.model === 'a')!.caveats.join(' ')).toMatch(/Only 2 comparable task/);
  });

  it('does NOT recommend a model just because it uses fewer tokens or costs less', () => {
    const a = analyze([
      { model: 'frugal', tasks: 6, success: 1, cost: 0.1, tokens: 100 }, // cheap but mostly fails
      { model: 'solid', tasks: 6, success: 6, cost: 2, tokens: 5000 },
    ]);
    const c = a.categories[0]!;
    expect(c.comparable).toBe(true);
    expect(c.ranking.map((r) => r.model)).toEqual(['solid', 'frugal']); // success first
    expect(a.recommendations.some((r) => r.kind === 'prefer_model' && r.subject.model === 'frugal')).toBe(false);
    expect(a.recommendations.some((r) => r.kind === 'cheaper_model_may_suffice' && r.subject.model === 'frugal')).toBe(false);
  });

  it('recommends the cheaper model only when success is at least equal and it is materially cheaper, with its metrics', () => {
    const a = analyze([
      { model: 'big', tasks: 8, success: 7, cost: 4, tokens: 4000, corrections: 1 },
      { model: 'small', tasks: 6, success: 5, cost: 1, tokens: 2000, corrections: 1 },
    ]);
    expect(a.categories[0]!.ranking.map((r) => r.model)[0]).toBe('small'); // success within tolerance, cheaper per success
    const rec = a.recommendations.find((r) => r.subject.model === 'small' && (r.kind === 'cheaper_model_may_suffice' || r.kind === 'prefer_model'))!;
    expect(rec).toBeDefined();
    expect(rec.kind).toBe('cheaper_model_may_suffice'); // "big" is the one used most
    expect(rec.action).toBe('suggestion_only');
    expect(rec.evidence.length).toBeGreaterThanOrEqual(4);
    expect(rec.evidence.map((e) => e.label).join(' ')).toMatch(/cost per success/);
    expect(rec.detail).toMatch(/nothing was changed|no setting or model will be switched/);
    expect(['low', 'medium', 'high']).toContain(rec.confidence);
  });

  it('does not recommend a cheaper model that needs materially more corrections', () => {
    const a = analyze([
      { model: 'big', tasks: 6, success: 6, cost: 4, corrections: 1 },
      { model: 'small', tasks: 6, success: 6, cost: 1, corrections: 3 },
    ]);
    expect(a.recommendations.some((r) => r.subject.model === 'small' && r.kind !== 'collect_more_data')).toBe(false);
  });

  it('does not call a model cheaper when the gap is small', () => {
    const a = analyze([{ model: 'a', tasks: 5, success: 5, cost: 1 }, { model: 'b', tasks: 5, success: 5, cost: 1.1 }]);
    expect(a.recommendations.filter((r) => r.kind === 'prefer_model' || r.kind === 'cheaper_model_may_suffice')).toHaveLength(0);
  });

  it('excludes tasks that mixed several models from per-model comparison, and reports them', () => {
    const t = task();
    const events = [...usageFor(t, 'a'), ...usageFor(t, 'b')];
    const a = analyzeEfficiency(buildTaskRecords({ events, tasks: [t], outcomes: [], overrides: [], acceptance: [] }));
    expect(a.excluded.mixedModelTasks).toBe(1);
    expect(a.categories).toEqual([]);
    expect(a.tasks[0]!.singleModel).toBe(false);
  });

  it('leaves cost out (unavailable) rather than inventing it, and falls back to tokens per success', () => {
    const tasks: TaskInfo[] = [];
    const events: UsageRow[] = [];
    for (const m of ['a', 'b']) for (let i = 0; i < 4; i++) {
      const t = task();
      tasks.push(t);
      events.push(row({ taskId: t.id, provider: 'p', model: m, taskCategory: 'coding', inputTokens: m === 'a' ? 500 : 5000, outputTokens: 0 })); // no cost at all
    }
    const a = analyzeEfficiency(buildTaskRecords({ events, tasks, outcomes: [], overrides: [], acceptance: [] }));
    const rows = a.categories[0]!.models;
    expect(rows.every((r) => r.avgCostPerTask === null && r.costPerSuccess === null && r.currency === null)).toBe(true);
    expect(rows.every((r) => r.caveats.join(' ').match(/cost/))).toBe(true);
    const rec = a.recommendations.find((r) => r.kind !== 'collect_more_data' && r.subject.model === 'a');
    expect(rec?.evidence.map((e) => e.label).join(' ')).toMatch(/tokens per success/);
    expect(rec?.evidence.map((e) => e.label).join(' ')).not.toMatch(/cost per success/);
  });

  it('labels inferred categories and lowers confidence when most are inferred', () => {
    expect(inferCategory('Fix the login crash', '')).toBe('debugging');
    expect(inferCategory('Write unit tests for billing', '')).toBe('testing');
    expect(inferCategory('Update the README', '')).toBe('documentation');
    expect(inferCategory('Review the PR for auth', '')).toBe('code_review');
    expect(inferCategory('Plan the architecture', '')).toBe('architecture_planning');
    expect(inferCategory('Research vector stores', '')).toBe('research');
    expect(inferCategory('Add an endpoint', '')).toBe('coding');
    expect(inferCategory('Lunch', 'nothing')).toBeNull();
    const tasks = [task({ title: 'Add a thing' })];
    const recs = buildTaskRecords({ events: usageFor(tasks[0]!, 'm', { taskCategory: null }), tasks, outcomes: [], overrides: [], acceptance: [] });
    expect(recs[0]).toMatchObject({ category: 'coding', categorySource: 'inferred' });
    const manual = buildTaskRecords({ events: usageFor(tasks[0]!, 'm', { taskCategory: null }), tasks, outcomes: [], overrides: [{ taskId: tasks[0]!.id, category: 'research' }], acceptance: [] });
    expect(manual[0]).toMatchObject({ category: 'research', categorySource: 'manual' }); // a person's choice wins
    const reported = buildTaskRecords({ events: usageFor(tasks[0]!, 'm', { taskCategory: 'testing' }), tasks, outcomes: [], overrides: [], acceptance: [] });
    expect(reported[0]!.categorySource).toBe('reported');
  });

  it('flags unusually high-token tasks only against enough similar tasks', () => {
    const tasks = Array.from({ length: 6 }, () => task());
    const events = tasks.flatMap((t, i) => usageFor(t, 'm', { inputTokens: i === 5 ? 60_000 : 6000, outputTokens: 0, costAmount: null, costBasis: null }));
    const a = analyzeEfficiency(buildTaskRecords({ events, tasks, outcomes: [], overrides: [], acceptance: [] }));
    const heavy = a.recommendations.filter((r) => r.kind === 'high_usage_task');
    expect(heavy).toHaveLength(1);
    expect(heavy[0]!.subject.taskId).toBe(tasks[5]!.id);
    expect(heavy[0]!.evidence.map((e) => e.label)).toEqual(expect.arrayContaining(['Task tokens', 'Category median']));
    expect(a.tasks.find((t) => t.taskId === tasks[5]!.id)!.flagged).toBe(true);
    // too few tasks: nothing is called unusual
    const few = analyzeEfficiency(buildTaskRecords({ events: events.slice(0, 3), tasks: tasks.slice(0, 3), outcomes: [], overrides: [], acceptance: [] }));
    expect(few.recommendations.filter((r) => r.kind === 'high_usage_task')).toHaveLength(0);
  });

  it('detects repeated context from token counts only, and high context-window use', () => {
    const t = task();
    const same = [2500, 2550, 2480, 2520].map((n) => row({ taskId: t.id, provider: 'p', model: 'm', inputTokens: n, outputTokens: 200, cachedTokens: 0, contextUtilizationPct: 85 }));
    const a = analyzeEfficiency(buildTaskRecords({ events: same, tasks: [t], outcomes: [], overrides: [], acceptance: [] }));
    const rep = a.recommendations.find((r) => r.kind === 'repeated_context')!;
    expect(rep.detail).toMatch(/message contents were not read/);
    expect(rep.evidence.map((e) => e.label)).toEqual(expect.arrayContaining(['Requests', 'Average input tokens', 'Cached share of input']));
    expect(a.recommendations.some((r) => r.kind === 'compress_context')).toBe(true);
    // well-cached requests are not flagged
    const cached = same.map((r) => ({ ...r, cachedTokens: 2000 }));
    expect(analyzeEfficiency(buildTaskRecords({ events: cached, tasks: [t], outcomes: [], overrides: [], acceptance: [] })).recommendations.some((r) => r.kind === 'repeated_context')).toBe(false);
  });

  it('flags retry-heavy tasks', () => {
    const t = task();
    const events = [row({ taskId: t.id, provider: 'p', model: 'm', retryCount: 2, correctionCount: 1, requestStatus: 'failed' })];
    const a = analyzeEfficiency(buildTaskRecords({ events, tasks: [t], outcomes: [], overrides: [], acceptance: [] }));
    expect(a.recommendations.some((r) => r.kind === 'retry_heavy')).toBe(true);
  });

  it('every recommendation carries evidence and is suggestion-only', () => {
    const a = analyze([{ model: 'big', tasks: 8, success: 7, cost: 4, tokens: 4000 }, { model: 'small', tasks: 6, success: 5, cost: 1, tokens: 2000 }]);
    expect(a.recommendations.length).toBeGreaterThan(0);
    for (const r of a.recommendations) {
      expect(r.evidence.length).toBeGreaterThan(0);
      expect(r.action).toBe('suggestion_only');
    }
  });

  it('ranks by success first, then cost per success only among near-equal success rates', () => {
    const base = { provider: 'p', tasks: 5, success: 5, partial: 0, failure: 0, incomplete: 0, avgTokensPerTask: 1, avgCostPerTask: 1, tokensPerSuccess: 1, currency: 'USD', avgDurationMs: null, avgRetries: null, avgCorrections: null, acceptanceRate: null, requests: 5, exactShare: 1, sampleSufficient: true, caveats: [] };
    const rows = [
      { ...base, model: 'cheap-weak', successRate: 0.6, costPerSuccess: 0.1 },
      { ...base, model: 'mid', successRate: 0.95, costPerSuccess: 3 },
      { ...base, model: 'best-cheap', successRate: 0.9, costPerSuccess: 1 },
    ];
    expect(rankModels(rows).map((r) => r.model)).toEqual(['best-cheap', 'mid', 'cheap-weak']);
  });
});
