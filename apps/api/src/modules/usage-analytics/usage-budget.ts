import {
  BUDGET_THRESHOLDS,
  type BudgetDto,
  type BudgetProgressDto,
  type BudgetThreshold,
  type CostForecastDto,
  type CostTrendDto,
} from '@contextbridge/shared-types';
import { type UsageRow, norm, resolveCost, totalTokens } from './usage-core';

/** The UTC calendar day or month containing `now`. */
export function periodWindow(period: 'daily' | 'monthly', now: Date): { start: Date; end: Date } {
  if (period === 'daily') {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    return { start, end: new Date(start.getTime() + 86_400_000) };
  }
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  return { start, end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)) };
}

export function budgetMatches(b: Pick<BudgetDto, 'scope' | 'projectId' | 'provider' | 'model'>, row: UsageRow): boolean {
  switch (b.scope) {
    case 'all': return true;
    case 'project': return row.projectId !== null && row.projectId === b.projectId;
    case 'provider': return b.provider !== null && norm(row.provider) === norm(b.provider);
    case 'model': return b.model !== null && norm(row.model) === norm(b.model);
  }
}

/** Thresholds (50/75/90/100) reached by `spent` against `limit`. Inclusive: exactly 50% counts. */
export function crossedThresholds(spent: number, limit: number): BudgetThreshold[] {
  if (!(limit > 0)) return [];
  const ratio = (spent / limit) * 100;
  return BUDGET_THRESHOLDS.filter((t) => ratio >= t - 1e-9);
}

export function evaluateBudget(budget: BudgetDto, rows: UsageRow[], now: Date): BudgetProgressDto & { crossed: BudgetThreshold[] } {
  const { start, end } = periodWindow(budget.period, now);
  const inScope = rows.filter((r) => r.occurredAt >= start && r.occurredAt < end && budgetMatches(budget, r));
  let spent = 0;
  let counted = 0;
  let unknown = 0;
  let otherCurrency = 0;
  let estimatedTokens = false;
  for (const r of inScope) {
    if (budget.metric === 'tokens') {
      const t = totalTokens(r);
      if (t === null || r.measurementSource === 'subscription_unmetered') { unknown += 1; continue; }
      if (r.measurementSource === 'tokenizer_estimate') estimatedTokens = true;
      spent += t;
      counted += 1;
    } else {
      const c = resolveCost(r);
      if (c.amount === null) { unknown += 1; continue; }
      if (c.currency !== budget.currency) { otherCurrency += 1; continue; }
      spent += c.amount;
      counted += 1;
    }
  }
  spent = Number(spent.toFixed(6));
  const percent = budget.limit > 0 ? Number(((spent / budget.limit) * 100).toFixed(2)) : 0;
  const crossed = crossedThresholds(spent, budget.limit);
  const reached = crossed.length > 0 ? crossed[crossed.length - 1]! : null;
  const next = BUDGET_THRESHOLDS.find((t) => !crossed.includes(t)) ?? null;
  const status: BudgetProgressDto['status'] = reached === 100 ? 'exceeded' : reached === 90 ? 'critical' : reached !== null ? 'warning' : 'ok';
  const notes: string[] = [];
  if (unknown > 0) notes.push(`${unknown} event(s) in scope have no ${budget.metric === 'cost' ? 'known cost' : 'token count'} and are NOT counted, so the real figure may be higher.`);
  if (otherCurrency > 0) notes.push(`${otherCurrency} event(s) are priced in another currency and are not counted.`);
  if (estimatedTokens) notes.push('Includes estimated token counts.');
  return {
    budget, periodStart: start.toISOString(), periodEnd: end.toISOString(), spent, percent,
    reachedThreshold: reached, nextThreshold: next, status,
    eventsWithUnknownCost: unknown, eventsCounted: counted,
    note: notes.join(' ') || 'All events in scope are counted.',
    crossed,
  };
}

// ----- forecast & trend -----------------------------------------------------------------------

const daysInMonth = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();

export const FORECAST_MIN_DAYS = 7;
export const FORECAST_MIN_EVENTS = 10;

/** A simple linear run-rate projection. Only produced when there is enough real data. */
export function forecastMonth(rows: UsageRow[], now: Date): CostForecastDto {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const priced = rows
    .filter((r) => r.occurredAt >= monthStart && r.occurredAt <= now)
    .map((r) => ({ r, c: resolveCost(r) }))
    .filter((x): x is { r: UsageRow; c: ReturnType<typeof resolveCost> & { amount: number } } => x.c.amount !== null);
  const none = (reason: string, extra: Partial<CostForecastDto> = {}): CostForecastDto => ({
    available: false, reason, method: 'linear_run_rate', currency: null, spentSoFar: null, projectedMonthEnd: null, dailyAverage: null, basisDays: 0, basisEvents: priced.length, confidence: null, ...extra,
  });
  if (priced.length === 0) return none('No event with a known cost this month, so there is nothing to project.');
  const counts = new Map<string, number>();
  for (const x of priced) counts.set(x.c.currency, (counts.get(x.c.currency) ?? 0) + 1);
  const currency = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0];
  const same = priced.filter((x) => x.c.currency === currency);
  const days = new Set(same.map((x) => x.r.occurredAt.toISOString().slice(0, 10))).size;
  const elapsed = now.getUTCDate();
  if (elapsed < FORECAST_MIN_DAYS || same.length < FORECAST_MIN_EVENTS || days < 3) {
    return none(`Not enough data yet: a forecast needs at least ${FORECAST_MIN_DAYS} days into the month, ${FORECAST_MIN_EVENTS} priced events and spend on 3 different days (have day ${elapsed}, ${same.length} events, ${days} active days).`, { currency, basisDays: days, basisEvents: same.length });
  }
  const spent = same.reduce((a, x) => a + x.c.amount, 0);
  const daily = spent / elapsed;
  const projected = spent + daily * (daysInMonth(now) - elapsed);
  return {
    available: true, reason: `Linear projection from ${same.length} priced events over ${elapsed} days; events without a known cost are not included.`,
    method: 'linear_run_rate', currency, spentSoFar: Number(spent.toFixed(4)), projectedMonthEnd: Number(projected.toFixed(4)),
    dailyAverage: Number(daily.toFixed(4)), basisDays: days, basisEvents: same.length, confidence: elapsed >= 14 && same.length >= 30 ? 'medium' : 'low',
  };
}

export function costTrend(rows: UsageRow[], now: Date): CostTrendDto {
  const DAY = 86_400_000;
  const sum = (from: number, to: number, currency?: string) => {
    let total = 0, n = 0;
    const cur = new Map<string, number>();
    for (const r of rows) {
      const t = r.occurredAt.getTime();
      if (t < from || t >= to) continue;
      const c = resolveCost(r);
      if (c.amount === null) continue;
      if (currency && c.currency !== currency) continue;
      total += c.amount; n += 1;
      cur.set(c.currency, (cur.get(c.currency) ?? 0) + 1);
    }
    return { total, n, cur };
  };
  const nowMs = now.getTime();
  const last = sum(nowMs - 7 * DAY, nowMs + 1);
  const currency = [...last.cur.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!currency || last.n === 0) return { available: false, reason: 'No event with a known cost in the last 7 days.', currency: null, last7Days: null, previous7Days: null, changePercent: null };
  const l = sum(nowMs - 7 * DAY, nowMs + 1, currency);
  const p = sum(nowMs - 14 * DAY, nowMs - 7 * DAY, currency);
  if (p.n === 0 || p.total === 0) return { available: false, reason: 'No priced events in the 7 days before that, so there is nothing to compare with.', currency, last7Days: Number(l.total.toFixed(4)), previous7Days: null, changePercent: null };
  return { available: true, reason: 'Compares the last 7 days with the 7 days before. Events without a known cost are not included.', currency, last7Days: Number(l.total.toFixed(4)), previous7Days: Number(p.total.toFixed(4)), changePercent: Number((((l.total - p.total) / p.total) * 100).toFixed(1)) };
}
