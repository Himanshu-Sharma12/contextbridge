import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { TASK_CATEGORIES, type UsageImportResultDto, type UsageOverviewDto, type UsageRecordResultDto } from '@contextbridge/shared-types';
import { ErrorAlert } from '../../components/ErrorAlert';
import { apiRequest } from '../../lib/api-client';
import { BUTTON, BUTTON_QUIET, INPUT } from '../working-state/ui';
import { CostQualityBadge, TokenQualityBadge } from './format';

const num = (v: string) => (v.trim() === '' ? undefined : Number(v));

/** Manual entry and import. Only what the user types is recorded: blanks stay unknown, never zero. */
export function RecordUsagePanel({ options }: { options: UsageOverviewDto['options'] }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ provider: '', model: '', source: 'provider_reported', input: '', output: '', cached: '', reasoning: '', duration: '', status: '', retries: '', corrections: '', category: '', taskId: '', cost: '', currency: 'USD', providerCost: false });
  const [json, setJson] = useState('');
  const [result, setResult] = useState<UsageRecordResultDto | null>(null);
  const [imported, setImported] = useState<UsageImportResultDto | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);

  const body = () => {
    const out: Record<string, unknown> = { provider: f.provider.trim(), model: f.model.trim(), measurementSource: f.source, recordOrigin: 'manual_entry' };
    const add = (k: string, v: unknown) => { if (v !== undefined && v !== '' && !(typeof v === 'number' && Number.isNaN(v))) out[k] = v; };
    if (f.source !== 'subscription_unmetered') { add('inputTokens', num(f.input)); add('outputTokens', num(f.output)); add('cachedTokens', num(f.cached)); add('reasoningTokens', num(f.reasoning)); }
    add('durationMs', num(f.duration)); add('requestStatus', f.status); add('retryCount', num(f.retries)); add('correctionCount', num(f.corrections));
    add('taskCategory', f.category); add('taskId', f.taskId);
    if (f.source !== 'subscription_unmetered') { add('costAmount', num(f.cost)); if (f.cost.trim() !== '') { out.costCurrency = f.currency.toUpperCase(); if (f.providerCost) out.costReportedByProvider = true; } }
    return out;
  };
  const refresh = () => qc.invalidateQueries({ queryKey: ['usage'] });
  const record = useMutation({ mutationFn: () => apiRequest<UsageRecordResultDto>('/usage/analytics/events', { method: 'POST', body: body() }), onSuccess: async (r) => { setResult(r); await refresh(); } });
  const importMutation = useMutation({
    mutationFn: (events: unknown[]) => apiRequest<UsageImportResultDto>('/usage/analytics/import', { method: 'POST', body: { events } }),
    onSuccess: async (r) => { setImported(r); await refresh(); },
  });
  function runImport() {
    setParseError(null);
    try {
      const parsed = JSON.parse(json) as unknown;
      const events = Array.isArray(parsed) ? parsed : (parsed as { events?: unknown[] }).events;
      if (!Array.isArray(events) || events.length === 0) throw new Error('Expected a non-empty JSON array of events.');
      importMutation.mutate(events);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Invalid JSON');
    }
  }

  return (
    <section className="space-y-3 rounded-xl border border-border bg-surface p-4 sm:p-6" aria-label="Record usage">
      <div>
        <h3 className="text-sm font-semibold text-ink">Record or import usage</h3>
        <p className="text-xs text-muted">Usage from ContextBridge's own requests, session imports and MCP integrations is recorded automatically. Not every AI platform exposes token counts: enter only numbers you actually have. Leave a field blank if it is unknown; it is stored as unknown, not zero. Never paste prompts or code here.</p>
      </div>
      <form className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4" aria-label="Manual usage entry" onSubmit={(e) => { e.preventDefault(); record.mutate(); }}>
        <input aria-label="Provider" list="usage-providers" className={INPUT} placeholder="Provider" value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value })} />
        <input aria-label="Model" list="usage-models" className={INPUT} placeholder="Model" value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} />
        <select aria-label="Measurement source" className={INPUT} value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })}>
          <option value="provider_reported">Counts reported by the provider (exact)</option>
          <option value="imported_metadata">Counts from a platform export (exact)</option>
          <option value="tokenizer_estimate">Counts I estimated (estimate)</option>
          <option value="subscription_unmetered">Subscription: no counts available</option>
        </select>
        <select aria-label="Task" className={INPUT} value={f.taskId} onChange={(e) => setF({ ...f, taskId: e.target.value })}>
          <option value="">No task</option>{options.tasks.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
        </select>
        {f.source !== 'subscription_unmetered' && (
          <>
            <input aria-label="Input tokens" type="number" min="0" className={INPUT} placeholder="Input tokens" value={f.input} onChange={(e) => setF({ ...f, input: e.target.value })} />
            <input aria-label="Output tokens" type="number" min="0" className={INPUT} placeholder="Output tokens" value={f.output} onChange={(e) => setF({ ...f, output: e.target.value })} />
            <input aria-label="Cached tokens" type="number" min="0" className={INPUT} placeholder="Cached tokens" value={f.cached} onChange={(e) => setF({ ...f, cached: e.target.value })} />
            <input aria-label="Reasoning tokens" type="number" min="0" className={INPUT} placeholder="Reasoning tokens" value={f.reasoning} onChange={(e) => setF({ ...f, reasoning: e.target.value })} />
          </>
        )}
        <input aria-label="Duration in milliseconds" type="number" min="0" className={INPUT} placeholder="Duration (ms)" value={f.duration} onChange={(e) => setF({ ...f, duration: e.target.value })} />
        <select aria-label="Request status" className={INPUT} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
          <option value="">Status unknown</option><option value="succeeded">Succeeded</option><option value="failed">Failed</option>
        </select>
        <input aria-label="Retries" type="number" min="0" className={INPUT} placeholder="Retries" value={f.retries} onChange={(e) => setF({ ...f, retries: e.target.value })} />
        <input aria-label="Corrections" type="number" min="0" className={INPUT} placeholder="Corrections" value={f.corrections} onChange={(e) => setF({ ...f, corrections: e.target.value })} />
        <select aria-label="Task category" className={INPUT} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
          <option value="">Category unknown</option>{TASK_CATEGORIES.map((c) => <option key={c} value={c}>{c.replace(/_/g, ' ')}</option>)}
        </select>
        {f.source !== 'subscription_unmetered' && (
          <>
            <input aria-label="Cost amount" type="number" min="0" step="any" className={INPUT} placeholder="Cost, only if known" value={f.cost} onChange={(e) => setF({ ...f, cost: e.target.value })} />
            <input aria-label="Cost currency" className={INPUT} maxLength={3} value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })} />
            <label className="flex items-center gap-2 text-xs text-ink sm:col-span-2"><input type="checkbox" checked={f.providerCost} onChange={(e) => setF({ ...f, providerCost: e.target.checked })} /> This cost came from the provider's own response</label>
          </>
        )}
        <button type="submit" className={BUTTON} disabled={!f.provider.trim() || !f.model.trim() || record.isPending}>Record usage</button>
      </form>
      <ErrorAlert error={record.error ?? importMutation.error} />
      {result && (
        <div role="status" className="space-y-1 rounded-lg border border-border bg-canvas px-3 py-2 text-xs">
          <p>{result.duplicate ? 'Already recorded (duplicate key); nothing new was created.' : 'Recorded.'}</p>
          <p className="flex flex-wrap items-center gap-1.5"><TokenQualityBadge quality={result.record.tokenQuality} /><CostQualityBadge quality={result.record.costQuality} /><span className="text-muted">{result.record.note}</span></p>
        </div>
      )}
      <details>
        <summary className="cursor-pointer text-xs font-medium text-ink">Import a JSON list of events</summary>
        <div className="mt-2 space-y-2">
          <textarea aria-label="Events JSON" className={`${INPUT} w-full font-mono text-xs`} rows={4} placeholder='[{"provider":"openai","model":"gpt-4o-mini","measurementSource":"imported_metadata","inputTokens":1200,"outputTokens":300}]' value={json} onChange={(e) => setJson(e.target.value)} />
          <div className="flex items-center gap-2"><button type="button" className={BUTTON_QUIET} onClick={runImport} disabled={!json.trim() || importMutation.isPending}>Import events</button><span className="text-[11px] text-muted">Up to 200 events. Add a dedupeKey to make re-importing safe.</span></div>
          {parseError && <p role="alert" className="text-xs text-red-700">{parseError}</p>}
          {imported && <p role="status" className="text-xs">{imported.created} created · {imported.duplicates} duplicate(s) skipped{imported.failed.length > 0 ? ` · ${imported.failed.length} failed (${imported.failed.map((x) => `#${x.index + 1}: ${x.reason}`).join('; ')})` : ''}.</p>}
        </div>
      </details>
    </section>
  );
}
