import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { UsageGroupDto, UsageOverviewDto, UsageSeriesPointDto } from '@contextbridge/shared-types';
import { ErrorAlert } from '../../components/ErrorAlert';
import { apiRequest } from '../../lib/api-client';
import { BUTTON_QUIET, INPUT, SECTION, formatTime } from '../working-state/ui';
import { BudgetsPanel } from './BudgetsPanel';
import { EfficiencyPanel } from './EfficiencyPanel';
import { PricingPanel } from './PricingPanel';
import { RecordUsagePanel } from './RecordUsagePanel';
import { GroupBars, TrendChart, type ChartMetric } from './charts';
import { CostQualityBadge, ORIGIN_LABEL, TokenQualityBadge, fmtInt, fmtMoney, fmtMs } from './format';

interface Filters { from: string; to: string; provider: string; model: string; projectId: string; taskId: string; bucket: 'day' | 'week' | 'month' }
const DEFAULTS: Filters = { from: '', to: '', provider: '', model: '', projectId: '', taskId: '', bucket: 'day' };

export function buildQuery(f: Filters): string {
  const p = new URLSearchParams();
  if (f.from) p.set('from', new Date(`${f.from}T00:00:00.000Z`).toISOString());
  if (f.to) p.set('to', new Date(`${f.to}T23:59:59.999Z`).toISOString());
  for (const k of ['provider', 'model', 'projectId', 'taskId'] as const) if (f[k]) p.set(k, f[k]);
  p.set('bucket', f.bucket);
  const s = p.toString();
  return s ? `?${s}` : '';
}

const DAY = 86_400_000;
function bucketEnd(p: UsageSeriesPointDto, bucket: Filters['bucket']): string {
  const start = new Date(p.bucketStart);
  const end = bucket === 'day' ? new Date(start.getTime() + DAY - 1) : bucket === 'week' ? new Date(start.getTime() + 7 * DAY - 1) : new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1) - 1);
  return end.toISOString().slice(0, 10);
}

function Card({ title, value, sub, children, testId }: { title: string; value: string; sub?: string | undefined; children?: React.ReactNode; testId?: string }) {
  return (
    <div className="rounded-xl border border-border bg-surface p-4" data-testid={testId}>
      <p className="text-xs font-medium text-muted">{title}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums text-ink">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-muted">{sub}</p>}
      {children}
    </div>
  );
}

export function AiUsagePage() {
  const [filters, setFilters] = useState<Filters>(DEFAULTS);
  const [metric, setMetric] = useState<ChartMetric>('tokens');
  const [groupBy, setGroupBy] = useState<'provider' | 'model' | 'project' | 'task'>('model');
  const qs = useMemo(() => buildQuery(filters), [filters]);

  const overviewQuery = useQuery({ queryKey: ['usage', 'overview', qs], queryFn: () => apiRequest<UsageOverviewDto>(`/usage/analytics/overview${qs}`) });
  const data = overviewQuery.data;
  const [options, setOptions] = useState<UsageOverviewDto['options']>({ providers: [], models: [], projects: [], tasks: [] });
  useEffect(() => { if (data) setOptions(data.options); }, [data]);

  const set = (patch: Partial<Filters>) => setFilters((f) => ({ ...f, ...patch }));
  const filtering = filters.from || filters.to || filters.provider || filters.model || filters.projectId || filters.taskId;
  const costs = data?.totals.costs ?? [];
  const priced = costs.filter((c) => c.eventsWithCost > 0);
  const t = data?.totals;
  const groups: UsageGroupDto[] = !data ? [] : groupBy === 'provider' ? data.byProvider : groupBy === 'model' ? data.byModel : groupBy === 'project' ? data.byProject : data.byTask;
  const selectedKey = groupBy === 'provider' ? filters.provider.toLowerCase() : groupBy === 'project' ? filters.projectId : groupBy === 'task' ? filters.taskId : filters.model && filters.provider ? `${filters.provider.toLowerCase()}/${filters.model.toLowerCase()}` : null;
  function drill(g: UsageGroupDto) {
    if (groupBy === 'provider') set({ provider: filters.provider.toLowerCase() === g.key ? '' : (g.label) });
    else if (groupBy === 'model') set(filters.model === g.model && filters.provider === g.provider ? { model: '', provider: '' } : { model: g.model ?? '', provider: g.provider ?? '' });
    else if (groupBy === 'project') set({ projectId: filters.projectId === g.key ? '' : g.key });
    else set({ taskId: filters.taskId === g.key ? '' : g.key });
  }

  return (
    <div className="space-y-6">
      <section className={SECTION}>
        <h2 className="text-base font-semibold text-ink">AI usage and model efficiency</h2>
        <p className="text-sm text-muted">
          Where your tokens and money go, and which models work best for which tasks. Every number is labelled by how reliable it is: <strong>exact</strong> (reported by the provider),
          <strong> estimated</strong> (counted from text length) or <strong>unavailable</strong>. Costs are only ever recorded, supplied, or calculated from prices you entered; subscription usage is not API spend, and nothing is invented. Your repository code and conversations are never sent anywhere for analytics.
        </p>
        <ErrorAlert error={overviewQuery.error} />
      </section>

      <section className="space-y-3 rounded-xl border border-border bg-surface p-4" aria-label="Filters">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
          <label className="text-xs text-muted">From<input aria-label="From date" type="date" className={`${INPUT} mt-0.5 w-full`} value={filters.from} onChange={(e) => set({ from: e.target.value })} /></label>
          <label className="text-xs text-muted">To<input aria-label="To date" type="date" className={`${INPUT} mt-0.5 w-full`} value={filters.to} onChange={(e) => set({ to: e.target.value })} /></label>
          <label className="text-xs text-muted">Provider
            <select aria-label="Filter by provider" className={`${INPUT} mt-0.5 w-full`} value={filters.provider} onChange={(e) => set({ provider: e.target.value })}><option value="">All providers</option>{options.providers.map((p) => <option key={p} value={p}>{p}</option>)}</select>
          </label>
          <label className="text-xs text-muted">Model
            <select aria-label="Filter by model" className={`${INPUT} mt-0.5 w-full`} value={filters.model} onChange={(e) => set({ model: e.target.value })}><option value="">All models</option>{options.models.map((m) => <option key={m} value={m}>{m}</option>)}</select>
          </label>
          <label className="text-xs text-muted">Project
            <select aria-label="Filter by project" className={`${INPUT} mt-0.5 w-full`} value={filters.projectId} onChange={(e) => set({ projectId: e.target.value })}><option value="">All projects</option>{options.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
          </label>
          <label className="text-xs text-muted">Task
            <select aria-label="Filter by task" className={`${INPUT} mt-0.5 w-full`} value={filters.taskId} onChange={(e) => set({ taskId: e.target.value })}><option value="">All tasks</option>{options.tasks.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}</select>
          </label>
          <label className="text-xs text-muted">Group by
            <select aria-label="Time bucket" className={`${INPUT} mt-0.5 w-full`} value={filters.bucket} onChange={(e) => set({ bucket: e.target.value as Filters['bucket'] })}><option value="day">Day</option><option value="week">Week</option><option value="month">Month</option></select>
          </label>
        </div>
        {filtering && <button type="button" className={BUTTON_QUIET} onClick={() => setFilters({ ...DEFAULTS, bucket: filters.bucket })}>Clear filters</button>}
        <datalist id="usage-providers">{options.providers.map((p) => <option key={p} value={p} />)}</datalist>
        <datalist id="usage-models">{options.models.map((m) => <option key={m} value={m} />)}</datalist>
      </section>

      {overviewQuery.isLoading && <p role="status" className="text-sm text-muted">Loading usage…</p>}

      {data && t && (
        <>
          {t.events === 0 ? (
            <section className={SECTION}>
              <p className="text-sm text-ink">{filtering ? 'No usage matches these filters.' : 'No AI usage has been recorded yet.'}</p>
              <p className="text-xs text-muted">Usage is recorded automatically when ContextBridge sends a handoff to a provider and when you import a session; AI tools can report it over MCP, and you can enter it below. Nothing is shown until real usage exists.</p>
            </section>
          ) : (
            <>
              <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Usage summary">
                <Card title="Requests" value={fmtInt(t.events)} sub={`${t.succeeded} succeeded · ${t.failed} failed · ${t.statusUnknown} status unknown`} testId="card-requests" />
                <Card title="Exact tokens" value={fmtInt(t.total.exact)} sub={`input ${fmtInt(t.input.exact)} · output ${fmtInt(t.output.exact)}${t.cached.exact ? ` · cached ${fmtInt(t.cached.exact)}` : ''}${t.reasoning.exact ? ` · reasoning ${fmtInt(t.reasoning.exact)}` : ''}`} testId="card-exact" />
                <Card title="Estimated tokens" value={fmtInt(t.total.estimated)} sub={t.total.estimated > 0 ? 'Estimated from text length: not exact, shown separately' : 'No estimates in this range'} testId="card-estimated">
                  {t.total.eventsWithoutTokens > 0 && <p className="mt-1 text-xs text-muted">{t.total.eventsWithoutTokens} request(s) have no token counts at all.</p>}
                </Card>
                <Card title="Cost" value={priced.length === 0 ? 'unavailable' : priced.map((c) => fmtMoney(c.total, c.currency)).join(' + ')} sub={priced.length === 0 ? 'No request has a known cost. Add prices to calculate it.' : undefined} testId="card-cost">
                  {priced.map((c) => (
                    <p key={c.currency} className="mt-1 text-[11px] text-muted">
                      {[c.providerReported && `provider-reported ${fmtMoney(c.providerReported, c.currency)}`, c.calculated && `calculated ${fmtMoney(c.calculated, c.currency)}`, c.supplied && `supplied ${fmtMoney(c.supplied, c.currency)}`, c.estimated && `ESTIMATED ${fmtMoney(c.estimated, c.currency)}`].filter(Boolean).join(' · ')}
                    </p>
                  ))}
                  {costs.reduce((a, c) => a + c.eventsWithoutCost, 0) > 0 && <p className="mt-1 text-[11px] text-muted">{costs.reduce((a, c) => a + c.eventsWithoutCost, 0)} request(s) without a known cost are not included.</p>}
                </Card>
                <Card title="Avg request time" value={fmtMs(t.avgDurationMs)} sub={`${t.durationKnownEvents} of ${t.events} requests report a duration`} />
                <Card title="Retries and corrections" value={`${t.retries} / ${t.corrections}`} sub="Only counted where reported" />
                <Card title="Month-end forecast" value={data.forecast.available ? fmtMoney(data.forecast.projectedMonthEnd, data.forecast.currency) : 'unavailable'} sub={data.forecast.available ? `${data.forecast.confidence} confidence · ${data.forecast.reason}` : data.forecast.reason} testId="card-forecast" />
                <Card title="7-day cost trend" value={data.trend.available ? `${(data.trend.changePercent ?? 0) > 0 ? '+' : ''}${data.trend.changePercent}%` : 'unavailable'} sub={data.trend.available ? `${fmtMoney(data.trend.last7Days, data.trend.currency)} vs ${fmtMoney(data.trend.previous7Days, data.trend.currency)} the 7 days before` : data.trend.reason} testId="card-trend" />
              </section>

              {data.notes.length > 0 && <ul className="space-y-1" aria-label="Notes">{data.notes.map((n) => <li key={n} className="rounded border border-border px-2 py-1 text-xs text-muted">{n}</li>)}</ul>}

              <section className={SECTION} aria-label="Usage trend">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-ink">Usage over time</h3>
                  <div className="inline-flex overflow-hidden rounded-lg border border-border" role="group" aria-label="Chart metric">
                    {(['tokens', 'cost', 'events'] as const).map((m) => (
                      <button key={m} type="button" aria-pressed={metric === m} onClick={() => setMetric(m)} className={`px-3 py-1.5 text-xs font-medium ${metric === m ? 'bg-accent text-white' : 'bg-surface text-ink'}`}>{m === 'events' ? 'Requests' : m === 'tokens' ? 'Tokens' : 'Cost'}</button>
                    ))}
                  </div>
                </div>
                <TrendChart points={data.series} metric={metric} onSelectBucket={(p) => set({ from: p.bucketStart.slice(0, 10), to: bucketEnd(p, filters.bucket) })} />
                <p className="text-[11px] text-muted">Hover or focus a bar for details; click a bar to filter to that period. Empty periods are real gaps, not interpolated.</p>
              </section>

              <section className={SECTION} aria-label="Breakdown">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-ink">Breakdown</h3>
                  <div className="inline-flex overflow-hidden rounded-lg border border-border" role="group" aria-label="Group by">
                    {(['model', 'provider', 'project', 'task'] as const).map((g) => (
                      <button key={g} type="button" aria-pressed={groupBy === g} onClick={() => setGroupBy(g)} className={`px-3 py-1.5 text-xs font-medium capitalize ${groupBy === g ? 'bg-accent text-white' : 'bg-surface text-ink'}`}>{g}</button>
                    ))}
                  </div>
                </div>
                <GroupBars title={`Usage by ${groupBy}`} groups={groups} metric={metric} onSelect={drill} selectedKey={selectedKey} emptyText={`No ${groupBy} data. ${groupBy === 'project' || groupBy === 'task' ? 'Link usage to a project or task to see this breakdown.' : ''}`} />
                <p className="text-[11px] text-muted">Click a row to filter the whole dashboard to it. The chart metric above also applies here.</p>
              </section>

              <section className="grid gap-4 lg:grid-cols-2">
                <div className={SECTION} aria-label="Most expensive tasks">
                  <h3 className="text-sm font-semibold text-ink">Most expensive tasks</h3>
                  <GroupBars title="Top tasks" groups={data.topTasks} metric={metric === 'events' ? 'events' : metric} emptyText="No task-linked usage yet." onSelect={(g) => set({ taskId: g.key })} />
                </div>
                <div className={SECTION} aria-label="Most expensive sessions">
                  <h3 className="text-sm font-semibold text-ink">Most expensive sessions</h3>
                  <GroupBars title="Top sessions" groups={data.topSessions} metric={metric} emptyText="No session-linked usage yet. Import a session to see it here." />
                </div>
              </section>

              <section className={SECTION} aria-label="Data sources">
                <h3 className="text-sm font-semibold text-ink">Where this data comes from</h3>
                <ul className="divide-y divide-border text-xs">
                  {data.sourceMix.map((s) => (
                    <li key={`${s.recordOrigin}-${s.measurementSource}`} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                      <span><strong className="text-ink">{ORIGIN_LABEL[s.recordOrigin]}</strong> · {s.measurementSource.replace(/_/g, ' ')}</span>
                      <span className="text-muted">{s.events} request(s) · {s.confidence}</span>
                    </li>
                  ))}
                </ul>
              </section>

              <section className={SECTION} aria-label="Recent requests">
                <h3 className="text-sm font-semibold text-ink">Recent requests</h3>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[760px] text-left text-xs" aria-label="Recent requests">
                    <thead className="text-muted"><tr>{['When', 'Provider / model', 'Source', 'Tokens', 'Cost', 'Time', 'Status'].map((h) => <th key={h} className="py-1 pr-3 font-medium">{h}</th>)}</tr></thead>
                    <tbody className="divide-y divide-border">
                      {data.recent.map((r) => (
                        <tr key={r.id} title={r.note}>
                          <td className="py-1.5 pr-3 whitespace-nowrap">{formatTime(r.occurredAt)}</td>
                          <td className="pr-3">{r.provider} / {r.model}</td>
                          <td className="pr-3"><span className="block">{ORIGIN_LABEL[r.recordOrigin]}</span><span className="text-[10px] text-muted">confidence {Math.round(r.confidence * 100)}%</span></td>
                          <td className="pr-3"><span className="mr-1 tabular-nums">{fmtInt(r.totalTokens)}</span><TokenQualityBadge quality={r.tokenQuality} /></td>
                          <td className="pr-3"><span className="mr-1 tabular-nums">{fmtMoney(r.costAmount, r.costCurrency)}</span><CostQualityBadge quality={r.costQuality} /></td>
                          <td className="pr-3 tabular-nums">{fmtMs(r.durationMs)}</td>
                          <td>{r.requestStatus}{r.retryCount ? ` · ${r.retryCount} retr${r.retryCount === 1 ? 'y' : 'ies'}` : ''}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}

          <BudgetsPanel progress={data.budgets} alerts={data.alerts} options={options} />
          <EfficiencyPanel queryString={qs} />
          <PricingPanel />
          <RecordUsagePanel options={options} />
        </>
      )}
      {!data && !overviewQuery.isLoading && !overviewQuery.isError && (
        <p className="text-sm text-muted">
          <Link to="/" className="underline">Back to overview</Link>
        </p>
      )}
    </div>
  );
}
