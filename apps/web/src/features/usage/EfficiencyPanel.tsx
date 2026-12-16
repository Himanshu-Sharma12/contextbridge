import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { TASK_CATEGORIES, type CategoryEfficiencyDto, type ModelEfficiencyRowDto, type TaskCategory, type TaskUsageRowDto, type UsageEfficiencyDto, type UsageRecommendationDto } from '@contextbridge/shared-types';
import { ErrorAlert } from '../../components/ErrorAlert';
import { apiRequest } from '../../lib/api-client';
import { CONFIDENCE_STYLE, fmtCompact, fmtMoney, fmtMs, fmtPct } from './format';

const CATEGORY_LABEL: Record<TaskCategory, string> = {
  coding: 'Coding', debugging: 'Debugging', code_review: 'Code review', architecture_planning: 'Architecture and planning',
  research: 'Research', documentation: 'Documentation', testing: 'Testing', problem_solving: 'Problem solving',
};
const SUCCESS_STYLE = { success: 'bg-emerald-100 text-emerald-900', partial: 'bg-amber-100 text-amber-900', failure: 'bg-red-100 text-red-900', incomplete: 'bg-slate-200 text-slate-800' } as const;
const SUCCESS_LABEL = { success: 'success', partial: 'partial', failure: 'failed', incomplete: 'not finished' } as const;

export function RecommendationCard({ r }: { r: UsageRecommendationDto }) {
  return (
    <li className="space-y-1.5 rounded-lg border border-border bg-canvas p-3" data-testid={`rec-${r.kind}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="text-sm font-semibold text-ink">{r.title}</p>
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${CONFIDENCE_STYLE[r.confidence]}`}>{r.confidence} confidence</span>
      </div>
      <p className="text-xs text-ink">{r.detail}</p>
      <dl className="grid gap-x-4 gap-y-0.5 text-xs sm:grid-cols-2" aria-label="Evidence">
        {r.evidence.map((e) => (
          <div key={`${e.label}-${e.value}`} className="flex justify-between gap-2 border-b border-border/60 py-0.5">
            <dt className="text-muted">{e.label}</dt>
            <dd className="font-medium tabular-nums text-ink">{e.value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-[11px] text-muted">Suggestion only. ContextBridge never switches a model or changes a provider setting for you.</p>
    </li>
  );
}

function ModelTable({ category }: { category: CategoryEfficiencyDto }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px] text-left text-xs" aria-label={`${category.label} model comparison`}>
        <thead className="text-muted">
          <tr>
            {['Model', 'Tasks', 'Success', 'Avg tokens', 'Avg cost', 'Cost / success', 'Avg request time', 'Retries', 'Corrections', 'Accepted', 'Exact data'].map((h) => <th key={h} className="py-1 pr-3 font-medium">{h}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {category.models.map((m: ModelEfficiencyRowDto) => (
            <tr key={`${m.provider}/${m.model}`} className={m.sampleSufficient ? '' : 'text-muted'}>
              <td className="py-1.5 pr-3 font-medium text-ink">{m.provider} / {m.model}{!m.sampleSufficient && <span className="ml-1 rounded bg-slate-200 px-1 text-[10px]">small sample</span>}</td>
              <td className="pr-3 tabular-nums">{m.tasks}</td>
              <td className="pr-3 tabular-nums" title={`${m.success} success · ${m.partial} partial · ${m.failure} failed · ${m.incomplete} not finished`}>{fmtPct(m.successRate)} <span className="text-muted">({m.success}/{m.tasks})</span></td>
              <td className="pr-3 tabular-nums">{m.avgTokensPerTask === null ? 'unavailable' : fmtCompact(m.avgTokensPerTask)}</td>
              <td className="pr-3 tabular-nums">{fmtMoney(m.avgCostPerTask, m.currency)}</td>
              <td className="pr-3 tabular-nums">{m.costPerSuccess !== null ? fmtMoney(m.costPerSuccess, m.currency) : m.tokensPerSuccess !== null ? `${fmtCompact(m.tokensPerSuccess)} tokens` : 'unavailable'}</td>
              <td className="pr-3 tabular-nums">{fmtMs(m.avgDurationMs)}</td>
              <td className="pr-3 tabular-nums">{m.avgRetries ?? 'unknown'}</td>
              <td className="pr-3 tabular-nums">{m.avgCorrections ?? 'unknown'}</td>
              <td className="pr-3 tabular-nums">{fmtPct(m.acceptanceRate)}</td>
              <td className="tabular-nums">{fmtPct(m.exactShare)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {category.models.some((m) => m.caveats.length > 0) && (
        <details className="mt-1 text-[11px] text-muted">
          <summary className="cursor-pointer">Caveats behind these numbers</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {category.models.flatMap((m) => m.caveats.map((c) => <li key={`${m.model}-${c}`}>{m.model}: {c}</li>))}
          </ul>
        </details>
      )}
    </div>
  );
}

function TaskRow({ t, onSet, canWrite }: { t: TaskUsageRowDto; onSet: (taskId: string, category: TaskCategory | null) => void; canWrite: boolean }) {
  return (
    <tr className={t.flagged ? 'bg-amber-50/60' : ''} data-testid={`task-${t.title}`}>
      <td className="py-1.5 pr-3">
        <span className="font-medium text-ink">{t.title}</span>
        {t.flagged && <span className="ml-1.5 rounded bg-amber-200 px-1 text-[10px] font-semibold text-amber-900">high usage</span>}
      </td>
      <td className="pr-3"><span title={t.successBasis} className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${SUCCESS_STYLE[t.success]}`}>{SUCCESS_LABEL[t.success]}</span></td>
      <td className="pr-3">
        {canWrite ? (
          <select aria-label={`Category for ${t.title}`} className="rounded border border-border bg-transparent px-1 py-0.5 text-xs" value={t.categorySource === 'manual' ? (t.category ?? '') : ''} onChange={(e) => onSet(t.taskId, (e.target.value || null) as TaskCategory | null)}>
            <option value="">{t.category ? `${CATEGORY_LABEL[t.category]} (${t.categorySource})` : 'Not set'}</option>
            {TASK_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
          </select>
        ) : (t.category ? `${CATEGORY_LABEL[t.category]} (${t.categorySource})` : 'Not set')}
      </td>
      <td className="pr-3 tabular-nums">{t.totalTokens === null ? 'unavailable' : fmtCompact(t.totalTokens)}</td>
      <td className="pr-3 tabular-nums">{t.costs.length === 0 ? 'unavailable' : t.costs.map((c) => fmtMoney(c.amount, c.currency)).join(' + ')}</td>
      <td className="pr-3">{t.models.map((m) => m.model).join(', ')}{!t.singleModel && <span className="ml-1 text-[10px] text-muted">(mixed, not compared)</span>}</td>
      <td className="tabular-nums">{t.requests}</td>
    </tr>
  );
}

export function EfficiencyPanel({ queryString, canWrite = true }: { queryString: string; canWrite?: boolean }) {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['usage', 'efficiency', queryString], queryFn: () => apiRequest<UsageEfficiencyDto>(`/usage/analytics/efficiency${queryString}`) });
  const data = query.data;
  const [selected, setSelected] = useState<string>('');
  useEffect(() => {
    if (!data) return;
    if (!data.categories.some((c) => c.category === selected)) setSelected(data.categories.find((c) => c.comparable)?.category ?? data.categories[0]?.category ?? '');
  }, [data, selected]);
  const setCategory = useMutation({
    mutationFn: ({ taskId, category }: { taskId: string; category: TaskCategory | null }) => apiRequest(`/usage/tasks/${taskId}/category`, { method: 'PUT', body: { category } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['usage'] }),
  });
  const category = data?.categories.find((c) => c.category === selected);

  return (
    <section className="space-y-4 rounded-xl border border-border bg-surface p-4 sm:p-6" aria-label="Model efficiency">
      <div>
        <h3 className="text-sm font-semibold text-ink">Model efficiency</h3>
        <p className="text-xs text-muted">Models are compared only on tasks of the same category that used a single model. Success comes first (failed, partial and unfinished tasks never count as successes); cost per success and tokens only break ties. Fewer tokens never ranks a model higher on its own.</p>
      </div>
      {query.isLoading && <p role="status" className="text-sm text-muted">Analysing usage…</p>}
      <ErrorAlert error={query.error ?? setCategory.error} />
      {data && (
        <>
          {data.categories.length === 0 && <p className="text-sm text-muted">No task-linked usage yet. Link usage to tasks (handoffs do this automatically) to compare models.</p>}
          {data.categories.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Task category">
                {data.categories.map((c) => (
                  <button key={c.category} type="button" role="tab" aria-selected={selected === c.category} onClick={() => setSelected(c.category)} className={`rounded-full border px-3 py-1 text-xs font-medium ${selected === c.category ? 'border-accent bg-accent text-white' : 'border-border bg-surface text-ink'}`}>
                    {c.label} <span className="opacity-70">({c.tasksConsidered})</span>
                  </button>
                ))}
              </div>
              {category && (
                <div className="space-y-2" data-testid="category-detail">
                  <p className={`rounded-lg border px-3 py-2 text-xs ${category.comparable ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
                    {category.comparable ? 'Comparable: ' : 'Not comparable yet: '}{category.reason}
                    {category.inferredCategoryShare > 0 && ` ${Math.round(category.inferredCategoryShare * 100)}% of these tasks have a category guessed from their title; set it on the task for a firmer comparison.`}
                  </p>
                  {category.ranking.length > 0 && (
                    <ol className="space-y-1 text-xs" aria-label="Ranking">
                      {category.ranking.map((r) => (
                        <li key={`${r.provider}/${r.model}`} className="flex gap-2"><span className="w-5 shrink-0 text-center font-bold text-ink">{r.rank}</span><span><strong className="text-ink">{r.provider} / {r.model}</strong> <span className="text-muted">— {r.basis}</span></span></li>
                      ))}
                    </ol>
                  )}
                  <ModelTable category={category} />
                </div>
              )}
            </div>
          )}

          <div className="space-y-2">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">Recommendations</h4>
            {data.recommendations.length === 0 ? (
              <p className="text-sm text-muted">No evidence-based recommendation yet. Suggestions appear only when there is enough comparable data.</p>
            ) : (
              <ul className="space-y-2" aria-label="Recommendations">{data.recommendations.map((r) => <RecommendationCard key={r.id} r={r} />)}</ul>
            )}
          </div>

          {data.tasks.length > 0 && (
            <div className="space-y-1">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">Tasks by usage (unusually heavy tasks first)</h4>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-left text-xs" aria-label="Tasks by usage">
                  <thead className="text-muted"><tr>{['Task', 'Result', 'Category', 'Tokens', 'Cost', 'Model', 'Requests'].map((h) => <th key={h} className="py-1 pr-3 font-medium">{h}</th>)}</tr></thead>
                  <tbody className="divide-y divide-border">
                    {data.tasks.slice(0, 25).map((t) => <TaskRow key={t.taskId} t={t} canWrite={canWrite} onSet={(taskId, c) => setCategory.mutate({ taskId, category: c })} />)}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-muted" aria-label="Analysis notes">{data.notes.map((n) => <li key={n}>{n}</li>)}{data.excluded.mixedModelTasks > 0 && <li>{data.excluded.mixedModelTasks} task(s) used more than one model and are excluded from per-model comparison.</li>}</ul>
        </>
      )}
    </section>
  );
}

