import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  DispatchHandoffResultDto,
  HandoffDestination,
  HandoffPackageDto,
  HandoffPlatformDto,
  HandoffProviderAvailabilityDto,
  WorkingStateViewDto,
} from '@contextbridge/shared-types';
import { ErrorAlert } from '../../components/ErrorAlert';
import { ApiClientError, apiRequest } from '../../lib/api-client';
import { BUTTON, BUTTON_QUIET, INPUT, OriginBadge, SECTION, WarningList, formatTime } from './ui';

type DeliveryMethod = 'copied' | 'downloaded' | 'pasted_into_tool' | 'saved_to_workspace_file';
const METHOD_LABEL: Record<DeliveryMethod, string> = {
  copied: 'I copied it',
  downloaded: 'I downloaded it',
  pasted_into_tool: 'I pasted it into the tool',
  saved_to_workspace_file: 'I saved it to a workspace file',
};

const AVAILABILITY_LABEL: Record<string, string> = {
  supported: 'works',
  requires_user_setup: 'needs your setup',
  unverified: 'unverified',
  unsupported: 'not supported',
};

export function HandoffPanel({ projectId, view }: { projectId: string; view: WorkingStateViewDto }) {
  const queryClient = useQueryClient();
  const [destination, setDestination] = useState<HandoffDestination>('claude_code');
  const [refreshRepository, setRefreshRepository] = useState(true);
  const [includeMemories, setIncludeMemories] = useState(true);
  const [note, setNote] = useState('');
  const [prevProvider, setPrevProvider] = useState('');
  const [prevModel, setPrevModel] = useState('');
  const [acknowledgeCompleted, setAcknowledgeCompleted] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [justPrepared, setJustPrepared] = useState<HandoffPackageDto | null>(null);
  const [deliveryMethod, setDeliveryMethod] = useState<DeliveryMethod>('copied');
  const [dispatchProvider, setDispatchProvider] = useState<'ollama' | 'openai' | 'gemini'>('ollama');
  const [consent, setConsent] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [dispatchResult, setDispatchResult] = useState<DispatchHandoffResultDto | null>(null);

  const platformsQuery = useQuery({
    queryKey: ['handoff-platforms'],
    queryFn: () => apiRequest<HandoffPlatformDto[]>('/handoff-platforms'),
  });
  const providersQuery = useQuery({
    queryKey: ['handoff-providers'],
    queryFn: () => apiRequest<HandoffProviderAvailabilityDto[]>('/handoffs/providers'),
  });
  const packagesQuery = useQuery({
    queryKey: ['handoff-packages', projectId],
    queryFn: () => apiRequest<HandoffPackageDto[]>(`/projects/${projectId}/handoff-packages`),
  });

  const packages = packagesQuery.data ?? [];
  // Keep the handoff the user just prepared on screen even before the list refetch completes.
  const selected =
    packages.find((p) => p.id === selectedId) ??
    (justPrepared && justPrepared.id === selectedId ? justPrepared : null) ??
    packages[0] ??
    null;
  const platform = platformsQuery.data?.find((p) => p.platformId === destination);

  useEffect(() => {
    setSelectedId(null);
    setJustPrepared(null);
    setMessage(null);
    setDispatchResult(null);
    setAcknowledgeCompleted(false);
  }, [projectId]);

  const refreshAll = () => {
    void queryClient.invalidateQueries({ queryKey: ['handoff-packages', projectId] });
    void queryClient.invalidateQueries({ queryKey: ['working-state', projectId] });
    void queryClient.invalidateQueries({ queryKey: ['timeline', projectId] });
  };

  const prepare = useMutation({
    mutationFn: () =>
      apiRequest<HandoffPackageDto>(`/projects/${projectId}/handoff-packages`, {
        method: 'POST',
        body: {
          destination,
          refreshRepository,
          includeMemories,
          acknowledgeCompletedTask: acknowledgeCompleted,
          ...(note.trim() ? { note: note.trim() } : {}),
          ...(prevProvider.trim() || prevModel.trim()
            ? { source: { ...(prevProvider.trim() ? { provider: prevProvider.trim() } : {}), ...(prevModel.trim() ? { model: prevModel.trim() } : {}) } }
            : {}),
        },
      }),
    onSuccess: (pkg) => {
      setSelectedId(pkg.id);
      setJustPrepared(pkg);
      setDispatchResult(null);
      setAcknowledgeCompleted(false);
      setMessage(
        pkg.duplicateOfExisting
          ? `Nothing changed since handoff v${pkg.version}, so no new version was created.`
          : `Handoff v${pkg.version} prepared. Review it below before using it.`,
      );
      refreshAll();
    },
  });

  const markDelivered = useMutation({
    mutationFn: (id: string) =>
      apiRequest<HandoffPackageDto>(`/handoff-packages/${id}/delivered`, { method: 'POST', body: { method: deliveryMethod } }),
    onSuccess: () => {
      setMessage('Recorded that you used this handoff. ContextBridge cannot verify the tool received it.');
      refreshAll();
    },
  });

  const dispatch = useMutation({
    mutationFn: (id: string) =>
      apiRequest<DispatchHandoffResultDto>(`/handoff-packages/${id}/dispatch`, {
        method: 'POST',
        body: { provider: dispatchProvider, confirmExternalTransmission: consent },
      }),
    onSuccess: (res) => {
      setDispatchResult(res);
      refreshAll();
    },
  });

  const needsCompletedConfirm = prepare.error instanceof ApiClientError && prepare.error.code === 'TASK_ALREADY_COMPLETED';
  const hosted = dispatchProvider !== 'ollama';
  const providerInfo = providersQuery.data?.find((p) => p.provider === dispatchProvider);

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setMessage('Copied to the clipboard. Paste it as the first message of a new session.');
    } catch {
      setMessage('Could not access the clipboard. Select the text in the box and copy it manually.');
    }
  }

  function download(pkg: HandoffPackageDto) {
    const blob = new Blob([pkg.renderedMarkdown], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = pkg.suggestedFileName ?? 'HANDOFF.md';
    link.click();
    URL.revokeObjectURL(url);
    setMessage(`Downloaded ${link.download}. Save it in your workspace yourself; ContextBridge does not write files into your repository.`);
  }

  return (
    <section className={SECTION} aria-labelledby="ws-handoff-heading">
      <h2 id="ws-handoff-heading" className="text-base font-semibold text-ink">
        Cross-AI handoff
      </h2>
      <p className="text-xs text-muted">
        Prepare a provider-independent summary so another AI tool can continue this work without you re-explaining it. ContextBridge
        never injects it into a tool: you copy, download or send it yourself, after reviewing it.
      </p>

      <ErrorAlert error={needsCompletedConfirm ? null : prepare.error || markDelivered.error || dispatch.error || packagesQuery.error} />
      {needsCompletedConfirm && (
        <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          {prepare.error?.message}{' '}
          <button
            type="button"
            className={BUTTON_QUIET}
            onClick={() => {
              setAcknowledgeCompleted(true);
              setTimeout(() => prepare.mutate(), 0);
            }}
          >
            Prepare anyway
          </button>
        </div>
      )}
      {message && (
        <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
          {message}
        </p>
      )}

      {/* Prepare */}
      <div className="rounded-lg border border-border bg-canvas p-4 space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="text-sm text-ink">
            Destination AI
            <select aria-label="Destination AI" value={destination} onChange={(e) => setDestination(e.target.value as HandoffDestination)} className={`${INPUT} mt-1 w-full`}>
              {(platformsQuery.data ?? []).map((p) => (
                <option key={p.platformId} value={p.platformId}>
                  {p.displayName}
                </option>
              ))}
            </select>
          </label>
          <div className="text-sm text-ink">
            Previous AI <span className="text-xs text-muted">(optional; otherwise detected)</span>
            <div className="mt-1 flex gap-2">
              <input value={prevProvider} onChange={(e) => setPrevProvider(e.target.value)} placeholder="tool, e.g. codex" aria-label="Previous AI tool" className={`${INPUT} min-w-0 flex-1`} />
              <input value={prevModel} onChange={(e) => setPrevModel(e.target.value)} placeholder="model" aria-label="Previous AI model" className={`${INPUT} min-w-0 flex-1`} />
            </div>
          </div>
        </div>

        {platform && (
          <div className="rounded-lg border border-border bg-surface p-3 text-xs text-muted">
            <p className="font-medium text-ink">What this destination supports</p>
            <p>Automatic injection: <strong>none</strong>. You always paste, save or confirm.</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5">
              {platform.deliveryMethods.map((m) => (
                <li key={m.method}>
                  <strong>{m.method.replace('_', ' ')}</strong> ({AVAILABILITY_LABEL[m.availability] ?? m.availability}): {m.note}
                </li>
              ))}
            </ul>
            {platform.limitations.map((l) => (
              <p key={l} className="mt-1">• {l}</p>
            ))}
          </div>
        )}

        <label className="block text-sm text-ink">
          Message to the next AI <span className="text-xs text-muted">(optional, labelled manual)</span>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={2000} className={`${INPUT} mt-1 w-full`} />
        </label>
        <div className="flex flex-wrap items-center gap-4 text-xs text-ink">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={refreshRepository} onChange={(e) => setRefreshRepository(e.target.checked)} />
            Re-read the repository first {view.repository.linked ? '' : '(no repository linked)'}
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={includeMemories} onChange={(e) => setIncludeMemories(e.target.checked)} />
            Include relevant approved memories
          </label>
        </div>
        <button type="button" disabled={prepare.isPending || platformsQuery.isLoading} onClick={() => prepare.mutate()} className={BUTTON}>
          {prepare.isPending ? 'Preparing...' : 'Prepare handoff'}
        </button>
      </div>

      {/* Review */}
      {selected ? (
        <div className="space-y-3" aria-label="Handoff review">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-ink">
              Review: handoff v{selected.version} for {platformsQuery.data?.find((p) => p.platformId === selected.destination)?.displayName ?? selected.destination}
            </h3>
            <span className="text-xs text-muted">
              {selected.status.replace('_', ' ')} · about {selected.estimatedTokens.toLocaleString()} tokens · prepared {formatTime(selected.createdAt)}
            </span>
          </div>

          {selected.staleness.isStale && (
            <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <strong>This handoff may be out of date.</strong>
              <ul className="mt-1 list-disc pl-5">
                {selected.staleness.reasons.map((r) => (
                  <li key={r.code}>{r.message}</li>
                ))}
              </ul>
              <button type="button" className={`${BUTTON_QUIET} mt-2`} onClick={() => { setDestination(selected.destination); prepare.mutate(); }}>
                Prepare a fresh handoff
              </button>
            </div>
          )}
          {selected.status === 'superseded' && (
            <p className="text-xs text-muted">Superseded by a newer version. It is kept for history; use the latest version.</p>
          )}

          <WarningList warnings={selected.snapshot.warnings} />

          <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
            <span>Previous AI:</span>
            <strong className="text-ink">
              {[selected.snapshot.source.provider, selected.snapshot.source.model].filter(Boolean).join(' / ') || 'unknown'}
            </strong>
            <OriginBadge origin={selected.snapshot.source.origin} />
            <span>· next action:</span>
            <OriginBadge origin={selected.snapshot.nextAction.origin} />
            <span className="text-ink">{selected.snapshot.nextAction.text}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
            <span>Information in this handoff:</span>
            <span><OriginBadge origin="automatic" /> {selected.snapshot.provenance.automatic}</span>
            <span><OriginBadge origin="manual" /> {selected.snapshot.provenance.manual}</span>
            <span><OriginBadge origin="inferred" /> {selected.snapshot.provenance.inferred}</span>
          </div>

          <label className="block text-xs text-muted">
            Prepared context (read it before using it)
            <textarea readOnly value={selected.renderedMarkdown} rows={14} aria-label="Prepared handoff text" className={`${INPUT} mt-1 w-full font-mono text-xs`} />
          </label>

          <div className="flex flex-wrap gap-2">
            <button type="button" className={BUTTON} onClick={() => void copy(selected.renderedMarkdown)}>
              Copy to clipboard
            </button>
            <button type="button" className={BUTTON_QUIET} onClick={() => download(selected)}>
              Download {selected.suggestedFileName ?? 'HANDOFF.md'}
            </button>
          </div>

          {selected.status !== 'superseded' && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-border bg-canvas p-3 space-y-2">
                <p className="text-xs font-medium text-ink">Tell ContextBridge you used it</p>
                <select aria-label="How you used it" value={deliveryMethod} onChange={(e) => setDeliveryMethod(e.target.value as DeliveryMethod)} className={`${INPUT} w-full`}>
                  {(Object.keys(METHOD_LABEL) as DeliveryMethod[]).map((m) => (
                    <option key={m} value={m}>
                      {METHOD_LABEL[m]}
                    </option>
                  ))}
                </select>
                <button type="button" className={BUTTON_QUIET} disabled={markDelivered.isPending} onClick={() => markDelivered.mutate(selected.id)}>
                  Mark as used
                </button>
                {selected.deliveredAt && <p className="text-xs text-muted">Marked as used {formatTime(selected.deliveredAt)} ({selected.deliveryMethod}). Not verified.</p>}
              </div>

              <div className="rounded-lg border border-border bg-canvas p-3 space-y-2">
                <p className="text-xs font-medium text-ink">Or send it to a model</p>
                <select aria-label="Send to" value={dispatchProvider} onChange={(e) => { setDispatchProvider(e.target.value as 'ollama'); setConsent(false); }} className={`${INPUT} w-full`}>
                  <option value="ollama">Local Ollama (stays on this machine)</option>
                  <option value="openai">OpenAI (hosted)</option>
                  <option value="gemini">Gemini (hosted)</option>
                </select>
                {providerInfo && <p className="text-xs text-muted">{providerInfo.configured ? 'Configured.' : 'Not configured.'} {providerInfo.note}</p>}
                {hosted && (
                  <label className="flex items-start gap-2 text-xs text-ink">
                    <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5" />
                    <span>
                      I authorize sending this handoff text to {dispatchProvider === 'openai' ? 'OpenAI' : 'Google'}, a third party. It contains project summaries, file
                      paths, test results, instructions and memories, but no source code.
                    </span>
                  </label>
                )}
                <button type="button" className={BUTTON_QUIET} disabled={dispatch.isPending || (hosted && !consent)} onClick={() => dispatch.mutate(selected.id)}>
                  {dispatch.isPending ? 'Sending...' : 'Send'}
                </button>
                {dispatchResult && (
                  <p role="status" className="text-xs text-muted">
                    {dispatchResult.provider}: <strong>{dispatchResult.deliveryStatus.replace(/_/g, ' ')}</strong>. {dispatchResult.deliveryNote}
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      ) : packagesQuery.isLoading ? (
        <p role="status" className="text-sm text-muted">Loading handoffs...</p>
      ) : (
        <p className="text-sm text-muted">No handoff prepared yet. Choose a destination above and prepare one.</p>
      )}

      {/* History */}
      {packages.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold text-ink">Handoff versions</h3>
          <ul className="mt-1 space-y-1">
            {packages.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => { setSelectedId(p.id); setDispatchResult(null); }}
                  aria-current={selected?.id === p.id}
                  className={`flex w-full flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs ${selected?.id === p.id ? 'border-accent bg-teal-50' : 'border-border bg-canvas'}`}
                >
                  <span className="font-medium text-ink">v{p.version} · {platformsQuery.data?.find((x) => x.platformId === p.destination)?.displayName ?? p.destination}</span>
                  <span className="text-muted">
                    {p.status.replace('_', ' ')}{p.staleness.isStale && p.status !== 'superseded' ? ' · may be stale' : ''} · {formatTime(p.createdAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
