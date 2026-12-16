import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { BudgetDto, BudgetProgressDto, UsageBudgetsDto, UsageOverviewDto } from '@contextbridge/shared-types';
import { BUDGET_THRESHOLDS } from '@contextbridge/shared-types';
import { ErrorAlert } from '../../components/ErrorAlert';
import { apiRequest } from '../../lib/api-client';
import { BUTTON, BUTTON_QUIET, INPUT, formatTime } from '../working-state/ui';
import { fmtInt, fmtMoney } from './format';

const STATUS_STYLE: Record<BudgetProgressDto['status'], { bar: string; label: string; badge: string }> = {
  ok: { bar: '#10b981', label: 'On track', badge: 'bg-emerald-100 text-emerald-900' },
  warning: { bar: '#f59e0b', label: 'Warning', badge: 'bg-amber-100 text-amber-900' },
  critical: { bar: '#f97316', label: 'Critical', badge: 'bg-orange-100 text-orange-900' },
  exceeded: { bar: '#ef4444', label: 'Exceeded', badge: 'bg-red-100 text-red-900' },
};

export function describeScope(b: BudgetDto, options: UsageOverviewDto['options']): string {
  const period = b.period === 'daily' ? 'Daily' : 'Monthly';
  if (b.scope === 'all') return `${period} · all usage`;
  if (b.scope === 'project') return `${period} · project ${options.projects.find((p) => p.id === b.projectId)?.name ?? ''}`.trim();
  if (b.scope === 'provider') return `${period} · provider ${b.provider}`;
  return `${period} · model ${b.model}`;
}

const fmtValue = (b: BudgetDto, n: number) => (b.metric === 'cost' ? fmtMoney(n, b.currency) : `${fmtInt(Math.round(n))} tokens`);

export function BudgetBar({ p }: { p: BudgetProgressDto }) {
  const s = STATUS_STYLE[p.status];
  const width = Math.min(100, p.percent);
  return (
    <div>
      <div className="relative h-3 w-full overflow-hidden rounded-full bg-slate-200" role="progressbar" aria-valuenow={Math.round(p.percent)} aria-valuemin={0} aria-valuemax={100} aria-label={`${p.budget.name}: ${p.percent}% of budget`}>
        <div className="h-full transition-[width]" style={{ width: `${width}%`, background: s.bar }} />
        {BUDGET_THRESHOLDS.filter((t) => t < 100).map((t) => (
          <span key={t} className="absolute top-0 h-full w-px bg-white/80" style={{ left: `${t}%` }} aria-hidden="true" />
        ))}
      </div>
      <div className="mt-0.5 flex justify-between text-[10px] text-muted" aria-hidden="true">
        {BUDGET_THRESHOLDS.map((t) => <span key={t}>{t}%</span>)}
      </div>
    </div>
  );
}

export function BudgetsPanel({ progress, alerts, options, canWrite = true }: { progress: BudgetProgressDto[]; alerts: UsageOverviewDto['alerts']; options: UsageOverviewDto['options']; canWrite?: boolean }) {
  const qc = useQueryClient();
  const budgetsQuery = useQuery({ queryKey: ['usage', 'budgets'], queryFn: () => apiRequest<UsageBudgetsDto>('/usage/budgets') });
  const [form, setForm] = useState({ name: '', period: 'monthly', scope: 'all', projectId: '', provider: '', model: '', metric: 'cost', limit: '', currency: 'USD' });
  const refresh = () => qc.invalidateQueries({ queryKey: ['usage'] });
  const create = useMutation({
    mutationFn: () =>
      apiRequest('/usage/budgets', {
        method: 'POST',
        body: {
          period: form.period, scope: form.scope, metric: form.metric, limit: Number(form.limit), currency: form.currency.toUpperCase(),
          ...(form.name.trim() ? { name: form.name.trim() } : {}),
          ...(form.scope === 'project' ? { projectId: form.projectId } : {}), ...(form.scope === 'provider' ? { provider: form.provider } : {}), ...(form.scope === 'model' ? { model: form.model } : {}),
        },
      }),
    onSuccess: async () => { setForm({ ...form, name: '', limit: '' }); await refresh(); },
  });
  const toggle = useMutation({ mutationFn: (b: BudgetDto) => apiRequest(`/usage/budgets/${b.id}`, { method: 'PATCH', body: { active: !b.active } }), onSuccess: refresh });
  const remove = useMutation({ mutationFn: (b: BudgetDto) => apiRequest(`/usage/budgets/${b.id}`, { method: 'DELETE' }), onSuccess: refresh });
  const ack = useMutation({ mutationFn: (id: string) => apiRequest(`/usage/alerts/${id}/acknowledge`, { method: 'POST' }), onSuccess: refresh });

  const all = budgetsQuery.data?.budgets ?? [];
  const progressById = new Map(progress.map((p) => [p.budget.id, p]));
  const needsTarget = (form.scope === 'project' && !form.projectId) || (form.scope === 'provider' && !form.provider.trim()) || (form.scope === 'model' && !form.model.trim());
  const open = alerts.filter((a) => !a.acknowledged);

  return (
    <section className="space-y-4 rounded-xl border border-border bg-surface p-4 sm:p-6" aria-label="Budgets">
      <div>
        <h3 className="text-sm font-semibold text-ink">Budgets and alerts</h3>
        <p className="text-xs text-muted">Daily or monthly (UTC) limits on cost or tokens, for everything or for one project, provider or model. Alerts fire once per period at 50%, 75%, 90% and 100%. Only events with a known cost count toward a cost budget.</p>
      </div>
      <ErrorAlert error={budgetsQuery.error ?? create.error ?? toggle.error ?? remove.error ?? ack.error} />

      {open.length > 0 && (
        <ul className="space-y-1.5" aria-label="Budget alerts">
          {open.slice(0, 8).map((a) => (
            <li key={a.id} className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${a.threshold >= 100 ? 'border-red-200 bg-red-50 text-red-900' : a.threshold >= 90 ? 'border-orange-200 bg-orange-50 text-orange-900' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
              <span><strong>{a.threshold}%</strong> of “{a.budgetName}” reached ({a.metric === 'cost' ? fmtMoney(a.valueAtTrigger, a.currency) : `${fmtInt(Math.round(a.valueAtTrigger))} tokens`} of {a.metric === 'cost' ? fmtMoney(a.limit, a.currency) : fmtInt(a.limit)}) · {formatTime(a.triggeredAt)}</span>
              {canWrite && <button type="button" className="underline" onClick={() => ack.mutate(a.id)} aria-label={`Acknowledge ${a.threshold}% alert for ${a.budgetName}`}>Acknowledge</button>}
            </li>
          ))}
        </ul>
      )}

      {budgetsQuery.isSuccess && all.length === 0 && <p className="text-sm text-muted">No budgets yet. Create one below to get alerts as you approach a limit.</p>}
      <ul className="space-y-3">
        {all.map((b) => {
          const p = progressById.get(b.id);
          return (
            <li key={b.id} className="space-y-1.5 rounded-lg border border-border p-3" data-testid={`budget-${b.name}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-medium text-ink">{b.name}</p>
                  <p className="text-xs text-muted">{describeScope(b, options)} · limit {fmtValue(b, b.limit)}</p>
                </div>
                <div className="flex items-center gap-2">
                  {p ? <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATUS_STYLE[p.status].badge}`}>{STATUS_STYLE[p.status].label}</span> : <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px]">Paused</span>}
                  {canWrite && <button type="button" className={BUTTON_QUIET} onClick={() => toggle.mutate(b)}>{b.active ? 'Pause' : 'Resume'}</button>}
                  {canWrite && <button type="button" className="text-xs text-red-700 underline" onClick={() => remove.mutate(b)} aria-label={`Delete budget ${b.name}`}>Delete</button>}
                </div>
              </div>
              {p && (
                <>
                  <BudgetBar p={p} />
                  <p className="text-xs text-ink">
                    {fmtValue(b, p.spent)} of {fmtValue(b, b.limit)} ({p.percent}%){p.reachedThreshold ? ` · reached ${p.reachedThreshold}%` : ''}{p.nextThreshold ? ` · next alert at ${p.nextThreshold}%` : ''}
                  </p>
                  <p className="text-[11px] text-muted">{p.note}</p>
                </>
              )}
            </li>
          );
        })}
      </ul>

      {canWrite && (
        <form className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4" aria-label="Create budget" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <input aria-label="Budget name" className={INPUT} placeholder="Name (optional)" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} maxLength={80} />
          <select aria-label="Budget period" className={INPUT} value={form.period} onChange={(e) => setForm({ ...form, period: e.target.value })}>
            <option value="monthly">Monthly</option><option value="daily">Daily</option>
          </select>
          <select aria-label="Budget scope" className={INPUT} value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value })}>
            <option value="all">All usage</option><option value="project">One project</option><option value="provider">One provider</option><option value="model">One model</option>
          </select>
          {form.scope === 'project' && (
            <select aria-label="Budget project" className={INPUT} value={form.projectId} onChange={(e) => setForm({ ...form, projectId: e.target.value })}>
              <option value="">Choose project…</option>{options.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          )}
          {form.scope === 'provider' && <input aria-label="Budget provider" list="usage-providers" className={INPUT} placeholder="Provider" value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value })} />}
          {form.scope === 'model' && <input aria-label="Budget model" list="usage-models" className={INPUT} placeholder="Model" value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} />}
          <select aria-label="Budget metric" className={INPUT} value={form.metric} onChange={(e) => setForm({ ...form, metric: e.target.value })}>
            <option value="cost">Cost</option><option value="tokens">Tokens</option>
          </select>
          <input aria-label="Budget limit" type="number" min="0" step="any" className={INPUT} placeholder="Limit" value={form.limit} onChange={(e) => setForm({ ...form, limit: e.target.value })} />
          {form.metric === 'cost' && <input aria-label="Budget currency" className={INPUT} maxLength={3} value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} />}
          <button type="submit" className={BUTTON} disabled={!(Number(form.limit) > 0) || needsTarget || create.isPending}>Add budget</button>
        </form>
      )}
    </section>
  );
}
