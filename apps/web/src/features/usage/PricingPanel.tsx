import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CalculateCostsResultDto, PricingSnapshotDto } from '@contextbridge/shared-types';
import { ErrorAlert } from '../../components/ErrorAlert';
import { apiRequest } from '../../lib/api-client';
import { BUTTON, BUTTON_QUIET, INPUT, formatTime } from '../working-state/ui';

export function PricingPanel({ canWrite = true }: { canWrite?: boolean }) {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['usage', 'pricing'], queryFn: () => apiRequest<PricingSnapshotDto[]>('/usage/pricing') });
  const [f, setF] = useState({ provider: '', model: '', input: '', output: '', cached: '', reasoning: '', currency: 'USD', effectiveFrom: '', note: '', source: 'user_entered' });
  const [calc, setCalc] = useState<CalculateCostsResultDto | null>(null);
  const add = useMutation({
    mutationFn: () =>
      apiRequest('/usage/pricing', {
        method: 'POST',
        body: {
          provider: f.provider.trim(), model: f.model.trim(), inputPerMTok: Number(f.input), outputPerMTok: Number(f.output), currency: f.currency.toUpperCase(), source: f.source,
          ...(f.cached !== '' ? { cachedInputPerMTok: Number(f.cached) } : {}), ...(f.reasoning !== '' ? { reasoningPerMTok: Number(f.reasoning) } : {}),
          ...(f.effectiveFrom ? { effectiveFrom: new Date(`${f.effectiveFrom}T00:00:00Z`).toISOString() } : {}), ...(f.note.trim() ? { note: f.note.trim() } : {}),
        },
      }),
    onSuccess: async () => { setF({ ...f, input: '', output: '', cached: '', reasoning: '', note: '', effectiveFrom: '' }); await qc.invalidateQueries({ queryKey: ['usage', 'pricing'] }); },
  });
  const calculate = useMutation({
    mutationFn: () => apiRequest<CalculateCostsResultDto>('/usage/costs/calculate', { method: 'POST' }),
    onSuccess: async (r) => { setCalc(r); await qc.invalidateQueries({ queryKey: ['usage'] }); },
  });
  const rows = query.data ?? [];
  const groups = new Map<string, PricingSnapshotDto[]>();
  for (const p of rows) groups.set(`${p.provider} / ${p.model}`, [...(groups.get(`${p.provider} / ${p.model}`) ?? []), p]);
  const now = Date.now();
  const valid = f.provider.trim() && f.model.trim() && f.input !== '' && f.output !== '' && Number(f.input) >= 0 && Number(f.output) >= 0;

  return (
    <section className="space-y-4 rounded-xl border border-border bg-surface p-4 sm:p-6" aria-label="Pricing">
      <div>
        <h3 className="text-sm font-semibold text-ink">Model prices</h3>
        <p className="text-xs text-muted">ContextBridge ships no prices. Enter the per-million-token prices from your provider's price list; costs are then calculated from recorded tokens. Prices are <strong>never edited</strong>: a change is a new entry with a later effective date, so past costs stay reproducible. Local models can be entered at 0 to record “no API charge”.</p>
      </div>
      <ErrorAlert error={query.error ?? add.error ?? calculate.error} />
      {query.isSuccess && rows.length === 0 && <p className="text-sm text-muted">No prices entered yet, so no cost can be calculated.</p>}
      {[...groups.entries()].map(([name, list]) => {
        const current = list.find((p) => new Date(p.effectiveFrom).getTime() <= now);
        return (
          <div key={name} className="rounded-lg border border-border p-3" data-testid={`pricing-${name}`}>
            <p className="text-sm font-medium text-ink">{name}</p>
            <ul className="mt-1 divide-y divide-border text-xs">
              {list.map((p) => (
                <li key={p.id} className="flex flex-wrap justify-between gap-2 py-1">
                  <span>
                    from {new Date(p.effectiveFrom).toISOString().slice(0, 10)}: in {p.inputPerMTok} / out {p.outputPerMTok}
                    {p.cachedInputPerMTok !== null ? ` / cached ${p.cachedInputPerMTok}` : ''}{p.reasoningPerMTok !== null ? ` / reasoning ${p.reasoningPerMTok}` : ''} {p.currency} per 1M tokens
                    {p.note ? ` — ${p.note}` : ''}
                  </span>
                  <span className="text-muted">{p.id === current?.id ? 'in effect now' : new Date(p.effectiveFrom).getTime() > now ? 'scheduled' : 'superseded'} · {p.source.replace(/_/g, ' ')} · added {formatTime(p.createdAt)}</span>
                </li>
              ))}
            </ul>
          </div>
        );
      })}

      {canWrite && (
        <>
          <form className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4" aria-label="Add price" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
            <input aria-label="Price provider" list="usage-providers" className={INPUT} placeholder="Provider" value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value })} />
            <input aria-label="Price model" list="usage-models" className={INPUT} placeholder="Model" value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} />
            <input aria-label="Input price per million tokens" type="number" min="0" step="any" className={INPUT} placeholder="Input / 1M tokens" value={f.input} onChange={(e) => setF({ ...f, input: e.target.value })} />
            <input aria-label="Output price per million tokens" type="number" min="0" step="any" className={INPUT} placeholder="Output / 1M tokens" value={f.output} onChange={(e) => setF({ ...f, output: e.target.value })} />
            <input aria-label="Cached input price per million tokens" type="number" min="0" step="any" className={INPUT} placeholder="Cached input (optional)" value={f.cached} onChange={(e) => setF({ ...f, cached: e.target.value })} />
            <input aria-label="Reasoning price per million tokens" type="number" min="0" step="any" className={INPUT} placeholder="Reasoning, billed extra (optional)" value={f.reasoning} onChange={(e) => setF({ ...f, reasoning: e.target.value })} />
            <input aria-label="Price currency" className={INPUT} maxLength={3} value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })} />
            <input aria-label="Effective from" type="date" className={INPUT} value={f.effectiveFrom} onChange={(e) => setF({ ...f, effectiveFrom: e.target.value })} />
            <select aria-label="Price source" className={INPUT} value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })}>
              <option value="user_entered">Entered by me</option><option value="provider_published">From the provider's price list</option><option value="local_no_api_cost">Local model (no API charge)</option>
            </select>
            <input aria-label="Price note" className={`${INPUT} sm:col-span-2`} placeholder="Note (optional)" maxLength={300} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
            <button type="submit" className={BUTTON} disabled={!valid || add.isPending}>Add price</button>
          </form>
          <p className="text-[11px] text-muted">Input tokens are taken to include cached tokens; reasoning tokens are assumed to be included in output tokens unless you enter a separate reasoning price.</p>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={BUTTON_QUIET} onClick={() => calculate.mutate()} disabled={calculate.isPending}>Calculate missing costs</button>
            <span className="text-xs text-muted">Prices past events that have token counts but no cost, using the price in effect at each event's time. Existing costs are never changed.</span>
          </div>
        </>
      )}
      {calc && (
        <div role="status" className="rounded-lg border border-border bg-canvas px-3 py-2 text-xs">
          <p><strong>{calc.priced}</strong> event(s) priced.</p>
          {calc.skipped.map((s) => <p key={s.reason} className="text-muted">{s.count} skipped: {s.reason}.</p>)}
        </div>
      )}
    </section>
  );
}
