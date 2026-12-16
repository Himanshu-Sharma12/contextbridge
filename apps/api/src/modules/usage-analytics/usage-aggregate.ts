import type {
  CostBreakdownDto,
  TokenTotalsDto,
  UsageBucket,
  UsageGroupDto,
  UsageSeriesPointDto,
  UsageSourceMixDto,
  UsageTotalsDto,
} from '@contextbridge/shared-types';
import { type UsageRow, describeConfidence, resolveCost, tokenQuality } from './usage-core';

export interface UsageFilter {
  from?: Date | null;
  to?: Date | null;
  provider?: string | null;
  model?: string | null;
  projectId?: string | null;
  taskId?: string | null;
  category?: string | null;
}

export function applyFilter(rows: UsageRow[], f: UsageFilter): UsageRow[] {
  const prov = f.provider?.toLowerCase();
  const mod = f.model?.toLowerCase();
  return rows.filter((r) => {
    if (f.from && r.occurredAt < f.from) return false;
    if (f.to && r.occurredAt > f.to) return false;
    if (prov && r.provider.toLowerCase() !== prov) return false;
    if (mod && r.model.toLowerCase() !== mod) return false;
    if (f.projectId && r.projectId !== f.projectId) return false;
    if (f.taskId && r.taskId !== f.taskId) return false;
    if (f.category && r.taskCategory !== f.category) return false;
    return true;
  });
}

const emptyTokens = (): TokenTotalsDto => ({ exact: 0, estimated: 0, eventsWithoutTokens: 0, combined: 0, includesEstimates: false });

function addTokens(t: TokenTotalsDto, value: number | null, quality: ReturnType<typeof tokenQuality>) {
  if (value === null || quality === 'unavailable') {
    t.eventsWithoutTokens += 1;
    return;
  }
  if (quality === 'exact') t.exact += value;
  else t.estimated += value;
}

const finishTokens = (t: TokenTotalsDto): TokenTotalsDto => ({ ...t, combined: t.exact + t.estimated, includesEstimates: t.estimated > 0 });
const round = (n: number, d = 6) => Number(n.toFixed(d));

export function summarizeCosts(rows: UsageRow[]): CostBreakdownDto[] {
  const byCurrency = new Map<string, CostBreakdownDto>();
  const get = (currency: string) => {
    let c = byCurrency.get(currency);
    if (!c) {
      c = { currency, providerReported: 0, calculated: 0, supplied: 0, estimated: 0, total: 0, eventsWithCost: 0, eventsWithoutCost: 0 };
      byCurrency.set(currency, c);
    }
    return c;
  };
  for (const r of rows) {
    const cost = resolveCost(r);
    if (cost.amount === null) {
      get(r.costCurrency).eventsWithoutCost += 1;
      continue;
    }
    const c = get(cost.currency);
    c.eventsWithCost += 1;
    if (cost.quality === 'provider_reported') c.providerReported += cost.amount;
    else if (cost.quality === 'calculated') c.calculated += cost.amount;
    else if (cost.quality === 'estimated') c.estimated += cost.amount;
    else c.supplied += cost.amount;
    c.total += cost.amount;
  }
  return [...byCurrency.values()]
    .map((c) => ({ ...c, providerReported: round(c.providerReported), calculated: round(c.calculated), supplied: round(c.supplied), estimated: round(c.estimated), total: round(c.total) }))
    .sort((a, b) => a.currency.localeCompare(b.currency));
}

export function summarizeTotals(rows: UsageRow[]): UsageTotalsDto {
  const input = emptyTokens(), output = emptyTokens(), cached = emptyTokens(), reasoning = emptyTokens(), total = emptyTokens();
  let succeeded = 0, failed = 0, unknown = 0, durationSum = 0, durationN = 0, retries = 0, corrections = 0;
  for (const r of rows) {
    const q = tokenQuality(r);
    addTokens(input, r.inputTokens, q);
    addTokens(output, r.outputTokens, q);
    if (r.cachedTokens !== null) addTokens(cached, r.cachedTokens, q);
    if (r.reasoningTokens !== null) addTokens(reasoning, r.reasoningTokens, q);
    const t = r.inputTokens === null && r.outputTokens === null ? null : (r.inputTokens ?? 0) + (r.outputTokens ?? 0);
    addTokens(total, t, q);
    if (r.requestStatus === 'succeeded') succeeded += 1;
    else if (r.requestStatus === 'failed') failed += 1;
    else unknown += 1;
    if (r.durationMs !== null) { durationSum += r.durationMs; durationN += 1; }
    retries += r.retryCount ?? 0;
    corrections += r.correctionCount ?? 0;
  }
  return {
    events: rows.length, succeeded, failed, statusUnknown: unknown,
    input: finishTokens(input), output: finishTokens(output), cached: finishTokens(cached), reasoning: finishTokens(reasoning), total: finishTokens(total),
    costs: summarizeCosts(rows),
    avgDurationMs: durationN === 0 ? null : Math.round(durationSum / durationN),
    durationKnownEvents: durationN, retries, corrections,
  };
}

// ----- time buckets (UTC) --------------------------------------------------------------------

export function bucketStart(d: Date, bucket: UsageBucket): Date {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  if (bucket === 'week') {
    const dow = (x.getUTCDay() + 6) % 7; // Monday = 0
    x.setUTCDate(x.getUTCDate() - dow);
  } else if (bucket === 'month') {
    x.setUTCDate(1);
  }
  return x;
}

function nextBucket(d: Date, bucket: UsageBucket): Date {
  const x = new Date(d);
  if (bucket === 'day') x.setUTCDate(x.getUTCDate() + 1);
  else if (bucket === 'week') x.setUTCDate(x.getUTCDate() + 7);
  else x.setUTCMonth(x.getUTCMonth() + 1);
  return x;
}

const labelOf = (d: Date, bucket: UsageBucket) => (bucket === 'month' ? d.toISOString().slice(0, 7) : d.toISOString().slice(0, 10));

/** Continuous series (empty buckets included) so charts show real gaps, not interpolated lines. */
export function buildSeries(rows: UsageRow[], bucket: UsageBucket, from?: Date | null, to?: Date | null): UsageSeriesPointDto[] {
  if (rows.length === 0 && !(from && to)) return [];
  const times = rows.map((r) => r.occurredAt.getTime());
  const start = bucketStart(from ?? new Date(Math.min(...times)), bucket);
  const end = to ?? new Date(Math.max(...times));
  const MAX_POINTS = 400;
  const points = new Map<string, UsageSeriesPointDto>();
  let cur = start;
  let n = 0;
  while (cur <= end && n < MAX_POINTS) {
    points.set(cur.toISOString(), { bucketStart: cur.toISOString(), label: labelOf(cur, bucket), events: 0, exactTokens: 0, estimatedTokens: 0, costs: [], failed: 0 });
    cur = nextBucket(cur, bucket);
    n += 1;
  }
  for (const r of rows) {
    const p = points.get(bucketStart(r.occurredAt, bucket).toISOString());
    if (!p) continue;
    p.events += 1;
    if (r.requestStatus === 'failed') p.failed += 1;
    const q = tokenQuality(r);
    const t = r.inputTokens === null && r.outputTokens === null ? 0 : (r.inputTokens ?? 0) + (r.outputTokens ?? 0);
    if (q === 'exact') p.exactTokens += t;
    else if (q === 'estimated') p.estimatedTokens += t;
    const cost = resolveCost(r);
    if (cost.amount !== null) {
      const c = p.costs.find((x) => x.currency === cost.currency);
      if (c) c.amount = round(c.amount + cost.amount);
      else p.costs.push({ currency: cost.currency, amount: round(cost.amount) });
    }
  }
  return [...points.values()];
}

// ----- grouping --------------------------------------------------------------------------------

export function groupRows(rows: UsageRow[], keyOf: (r: UsageRow) => string, labelOfKey: (key: string, sample: UsageRow) => string, extra?: (sample: UsageRow) => Partial<UsageGroupDto>): UsageGroupDto[] {
  const groups = new Map<string, UsageRow[]>();
  for (const r of rows) {
    const k = keyOf(r);
    const list = groups.get(k) ?? [];
    list.push(r);
    groups.set(k, list);
  }
  return [...groups.entries()].map(([key, list]) => {
    const totals = summarizeTotals(list);
    const exactEvents = list.filter((r) => tokenQuality(r) === 'exact').length;
    return {
      key, label: labelOfKey(key, list[0]!), ...(extra ? extra(list[0]!) : {}),
      events: list.length,
      exactTokens: totals.total.exact, estimatedTokens: totals.total.estimated,
      costs: totals.costs.filter((c) => c.eventsWithCost > 0).map((c) => ({ currency: c.currency, amount: c.total })),
      eventsWithoutCost: totals.costs.reduce((a, c) => a + c.eventsWithoutCost, 0),
      failed: totals.failed, avgDurationMs: totals.avgDurationMs,
      exactShare: list.length === 0 ? 0 : round(exactEvents / list.length, 3),
    };
  });
}

/** Sorts by cost (largest first, in the first currency present), then by tokens. */
export function sortByWeight(groups: UsageGroupDto[]): UsageGroupDto[] {
  const cost = (g: UsageGroupDto) => g.costs.reduce((a, c) => a + c.amount, 0);
  return [...groups].sort((a, b) => cost(b) - cost(a) || b.exactTokens + b.estimatedTokens - (a.exactTokens + a.estimatedTokens) || b.events - a.events);
}

export function sourceMix(rows: UsageRow[]): UsageSourceMixDto[] {
  const map = new Map<string, UsageSourceMixDto>();
  for (const r of rows) {
    const k = `${r.recordOrigin}|${r.measurementSource}`;
    const cur = map.get(k) ?? { recordOrigin: r.recordOrigin, measurementSource: r.measurementSource, events: 0, confidence: describeConfidence(r.measurementSource) };
    cur.events += 1;
    map.set(k, cur);
  }
  return [...map.values()].sort((a, b) => b.events - a.events);
}
