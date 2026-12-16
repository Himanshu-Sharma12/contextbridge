import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ManualWorkflowStatus, WorkflowNodeDetailDto, WorkflowNodeDto, WorkflowStatus } from '@contextbridge/shared-types';
import { ErrorAlert } from '../../components/ErrorAlert';
import { apiRequest } from '../../lib/api-client';
import { BUTTON, BUTTON_QUIET, INPUT, OriginBadge, formatTime } from '../working-state/ui';
import { KIND_LABEL, StatusBadge, VerificationBadge } from './badges';

const MANUAL_STATUSES: Array<{ value: ManualWorkflowStatus; label: string }> = [
  { value: 'pending', label: 'Pending' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'blocked', label: 'Blocked' },
  { value: 'completed', label: 'Completed (marked by me)' },
];

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-1.5">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">{title}</h4>
      {children}
    </section>
  );
}

function NodeLink({ item, onSelect }: { item: { key: string; title: string; status: WorkflowStatus }; onSelect: (key: string) => void }) {
  return (
    <li className="flex items-center justify-between gap-2">
      <button type="button" className="truncate text-left text-sm text-accent underline" onClick={() => onSelect(item.key)}>
        {item.title}
      </button>
      <StatusBadge status={item.status} />
    </li>
  );
}

export interface NodeDetailPanelProps {
  projectId: string;
  nodeKey: string;
  allNodes: WorkflowNodeDto[];
  readOnly: boolean;
  onSelect: (key: string | null) => void;
}

export function NodeDetailPanel({ projectId, nodeKey, allNodes, readOnly, onSelect }: NodeDetailPanelProps) {
  const qc = useQueryClient();
  const base = `/projects/${projectId}/workflow/nodes/${encodeURIComponent(nodeKey)}`;
  const detailQuery = useQuery({
    queryKey: ['workflow', projectId, 'node', nodeKey],
    queryFn: () => apiRequest<WorkflowNodeDetailDto>(base),
  });
  const detail = detailQuery.data;
  const node = detail?.node;

  const [note, setNote] = useState('');
  const [title, setTitle] = useState('');
  const [objective, setObjective] = useState('');
  const [blockerTitle, setBlockerTitle] = useState('');
  const [blockerDetail, setBlockerDetail] = useState('');
  const [depPick, setDepPick] = useState('');
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    setNote(node?.note ?? '');
    setTitle(node?.title ?? '');
    setObjective(node?.summary ?? '');
    setBlockerTitle('');
    setBlockerDetail('');
    setDepPick('');
  }, [node?.key, node?.note, node?.title, node?.summary]);

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['workflow', projectId] });
    await qc.invalidateQueries({ queryKey: ['working-state', projectId] });
  };
  const patch = useMutation({
    mutationFn: (body: Record<string, unknown>) => apiRequest(base, { method: 'PATCH', body }),
    onSuccess: refresh,
  });
  const setDeps = useMutation({
    mutationFn: (dependsOn: string[]) => apiRequest(`${base}/dependencies`, { method: 'PUT', body: { dependsOn } }),
    onSuccess: refresh,
  });
  const addBlocker = useMutation({
    mutationFn: () => apiRequest(`${base}/blockers`, { method: 'POST', body: { title: blockerTitle, ...(blockerDetail.trim() ? { detail: blockerDetail } : {}) } }),
    onSuccess: async () => {
      setBlockerTitle('');
      setBlockerDetail('');
      await refresh();
    },
  });

  async function copyPath(path: string) {
    try {
      await navigator.clipboard.writeText(path);
      setCopied(path);
    } catch {
      setCopied(null);
    }
  }

  if (detailQuery.isLoading) return <p role="status" className="text-sm text-muted">Loading details...</p>;
  if (detailQuery.isError) return <ErrorAlert error={detailQuery.error} />;
  if (!detail || !node) return null;

  const isPhase = node.kind === 'phase';
  const canEditStatus = node.editable.status && !readOnly;
  const canEditDetails = node.editable.details && !readOnly;
  const canEditDeps = node.editable.dependencies && !readOnly;
  const canBlock = !readOnly && (node.kind === 'task' || node.kind === 'subtask');
  const candidates = allNodes.filter((n) => n.kind !== 'phase' && n.key !== node.key && !node.dependsOn.includes(n.key));
  const mutationError = patch.error ?? setDeps.error ?? addBlocker.error;

  return (
    <div className="space-y-4" data-testid="node-detail">
      <header className="space-y-1.5">
        <p className="text-xs uppercase tracking-wide text-muted">{KIND_LABEL[node.kind]}{node.module ? ` · ${node.module}` : ''}</p>
        <h3 className="text-base font-semibold text-ink">{node.title}</h3>
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusBadge status={node.status} />
          <VerificationBadge node={node} />
          <OriginBadge origin={node.source === 'derived' ? 'automatic' : 'manual'} />
        </div>
        <p className="text-xs text-muted">{node.statusBasis}</p>
        {node.verification.state === 'failed' && (
          <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs text-red-900" role="alert">
            The latest relevant test run failed. {node.verification.basis}
          </p>
        )}
        {node.status === 'completed' && node.verification.state !== 'independently_verified' && node.verification.state !== 'not_applicable' && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-900" role="note">
            Not independently verified. {node.verification.basis}
          </p>
        )}
      </header>

      <ErrorAlert error={mutationError} />

      <Section title="Description and objectives">
        <p className="whitespace-pre-wrap text-sm text-ink">{node.summary || 'No description recorded.'}</p>
      </Section>

      {canEditStatus && (
        <Section title="Update status">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Status"
              className={INPUT}
              value={node.manualStatus ?? (node.status === 'needs_verification' ? '' : node.status)}
              disabled={patch.isPending}
              onChange={(e) => patch.mutate({ status: e.target.value as ManualWorkflowStatus })}
            >
              {node.manualStatus === null && node.status === 'needs_verification' && <option value="">Needs verification (detected)</option>}
              {MANUAL_STATUSES.map((s) => (
                <option key={s.value} value={s.value}>{s.label}</option>
              ))}
            </select>
            {node.source === 'derived' && node.manualStatus && (
              <button type="button" className={BUTTON_QUIET} disabled={patch.isPending} onClick={() => patch.mutate({ status: null })}>
                Clear my override
              </button>
            )}
          </div>
          <p className="text-xs text-muted">“Needs verification” is computed from evidence and cannot be set by hand. Marking something completed is recorded as <em>manual</em>, not verified.</p>
        </Section>
      )}

      {!isPhase && !readOnly && (
        <Section title="Note">
          <textarea aria-label="Note" className={`${INPUT} w-full`} rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
          <button type="button" className={BUTTON_QUIET} disabled={patch.isPending || note === (node.note ?? '')} onClick={() => patch.mutate({ note: note.trim() === '' ? null : note })}>
            Save note
          </button>
        </Section>
      )}

      {canEditDetails && (
        <Section title="Edit task">
          <input aria-label="Task title" className={`${INPUT} w-full`} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
          <textarea aria-label="Task objective" className={`${INPUT} w-full`} rows={3} value={objective} onChange={(e) => setObjective(e.target.value)} maxLength={4000} />
          <button
            type="button"
            className={BUTTON_QUIET}
            disabled={patch.isPending || title.trim().length < 3 || objective.trim().length < 3 || (title === node.title && objective === node.summary)}
            onClick={() => patch.mutate({ title, objective })}
          >
            Save task
          </button>
        </Section>
      )}

      <Section title="Dependencies">
        {detail.dependsOnNodes.length === 0 ? (
          <p className="text-sm text-muted">Depends on nothing.</p>
        ) : (
          <ul className="space-y-1" aria-label="Depends on">
            {detail.dependsOnNodes.map((d) => (
              <li key={d.key} className="flex items-center justify-between gap-2">
                <button type="button" className="min-w-0 truncate text-left text-sm text-accent underline" onClick={() => onSelect(d.key)}>
                  {d.title}
                </button>
                <span className="flex shrink-0 items-center gap-2">
                  <StatusBadge status={d.status} />
                  {canEditDeps && node.dependsOn.includes(d.key) && (
                    <button type="button" className="text-xs text-red-700 underline" aria-label={`Remove dependency on ${d.title}`} disabled={setDeps.isPending} onClick={() => setDeps.mutate(node.dependsOn.filter((k) => k !== d.key))}>
                      remove
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
        {node.waitingOn.length > 0 && <p className="text-xs text-amber-800">Waiting on {node.waitingOn.length} unfinished dependenc{node.waitingOn.length === 1 ? 'y' : 'ies'}.</p>}
        {detail.dependentNodes.length > 0 && (
          <>
            <p className="pt-1 text-xs text-muted">Needed by:</p>
            <ul className="space-y-1" aria-label="Needed by">
              {detail.dependentNodes.map((d) => (
                <NodeLink key={d.key} item={d} onSelect={onSelect} />
              ))}
            </ul>
          </>
        )}
        {canEditDeps && (
          <div className="flex gap-2 pt-1">
            <select aria-label="Add dependency" className={`${INPUT} min-w-0 flex-1`} value={depPick} onChange={(e) => setDepPick(e.target.value)}>
              <option value="">Add a dependency...</option>
              {candidates.map((c) => (
                <option key={c.key} value={c.key}>{`${KIND_LABEL[c.kind]}: ${c.title}`}</option>
              ))}
            </select>
            <button
              type="button"
              className={BUTTON_QUIET}
              disabled={!depPick || setDeps.isPending}
              onClick={() => {
                setDeps.mutate([...node.dependsOn, depPick]);
                setDepPick('');
              }}
            >
              Add
            </button>
          </div>
        )}
      </Section>

      {canBlock && (
        <Section title="Mark a blocker">
          <input aria-label="Blocker title" className={`${INPUT} w-full`} placeholder="What is blocking this?" value={blockerTitle} onChange={(e) => setBlockerTitle(e.target.value)} maxLength={200} />
          <input aria-label="Blocker detail" className={`${INPUT} w-full`} placeholder="Detail (optional)" value={blockerDetail} onChange={(e) => setBlockerDetail(e.target.value)} maxLength={2000} />
          <button type="button" className={BUTTON} disabled={blockerTitle.trim().length < 2 || addBlocker.isPending} onClick={() => addBlocker.mutate()}>
            Add blocker
          </button>
        </Section>
      )}

      <Section title="Related files">
        {node.files.length === 0 ? (
          <p className="text-sm text-muted">No related files recorded.</p>
        ) : (
          <ul className="space-y-1" aria-label="Related files">
            {node.files.slice(0, 30).map((f) => (
              <li key={f} className="flex items-center justify-between gap-2">
                <code className="truncate text-xs" title={f}>{f}</code>
                <button type="button" className="shrink-0 text-xs text-accent underline" onClick={() => void copyPath(f)} aria-label={`Copy path ${f}`}>
                  {copied === f ? 'copied' : 'copy path'}
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-muted">Paths are relative to the repository. ContextBridge copies the path; it cannot open your editor from the browser.</p>
      </Section>

      {detail.previousImplementation.length > 0 && (
        <Section title="Previous implementation">
          <ul className="space-y-1 text-xs">
            {detail.previousImplementation.slice(0, 12).map((c, i) => (
              <li key={`${c.path}-${i}`}>
                <code>{c.path}</code> <span className="text-muted">{c.changeType} · {c.actor ?? 'unknown actor'} · {formatTime(c.occurredAt)}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {(detail.conventions.length > 0 || detail.instructions.length > 0) && (
        <Section title="Conventions and instructions">
          <ul className="list-disc space-y-0.5 pl-4 text-xs text-ink">
            {[...detail.instructions, ...detail.conventions].slice(0, 12).map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="AI provider, model and usage">
        {node.ai.length === 0 ? (
          <p className="text-sm text-muted">No AI provider or model is recorded for this node.</p>
        ) : (
          <ul className="text-sm">
            {node.ai.map((a) => (
              <li key={`${a.provider}/${a.model ?? ''}`}>{a.provider}{a.model ? ` / ${a.model}` : ''}</li>
            ))}
          </ul>
        )}
        {node.usage ? (
          <div className="rounded-lg border border-border bg-canvas px-3 py-2 text-xs" aria-label="Token usage">
            <p>
              Tokens: {node.usage.totalTokens ?? 'unavailable'} (in {node.usage.inputTokens ?? 'unavailable'} / out {node.usage.outputTokens ?? 'unavailable'}) · {node.usage.eventCount} event(s)
            </p>
            <p>Cost supplied: {node.usage.suppliedCostUsd === null ? 'unavailable' : `$${node.usage.suppliedCostUsd.toFixed(4)}`}</p>
            <p className="text-muted">{node.usage.note}</p>
          </div>
        ) : (
          <p className="text-xs text-muted">No token usage is recorded for this node. None is estimated.</p>
        )}
      </Section>

      {node.kind !== 'phase' && (node.verification.tested?.length || node.verification.remaining?.length) ? (
        <Section title="Verification: what was tested and what remains">
          {node.verification.tested?.length ? (
            <div>
              <p className="text-xs font-medium text-ink">Tested</p>
              <ul className="list-disc space-y-0.5 pl-4 text-xs" aria-label="What was tested">
                {node.verification.tested.map((t, i) => (
                  <li key={i}>{t}</li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="text-xs text-muted">Nothing relevant has been tested (or reported).</p>
          )}
          {node.verification.remaining?.length ? (
            <div>
              <p className="text-xs font-medium text-ink">Still unverified</p>
              <ul className="list-disc space-y-0.5 pl-4 text-xs text-amber-900" aria-label="Still unverified">
                {node.verification.remaining.map((t, i) => (
                  <li key={i}>{t}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </Section>
      ) : null}

      <Section title="Test results and evidence">
        {node.tests.length === 0 ? (
          <p className="text-sm text-muted">No test results are recorded for this node.</p>
        ) : (
          <ul className="space-y-1 text-xs" aria-label="Test results">
            {node.tests.map((t, i) => (
              <li key={`${t.command}-${i}`}>
                <code>{t.command}</code> — <strong className={t.outcome === 'passed' ? 'text-emerald-700' : 'text-red-700'}>{t.outcome}</strong>
                {t.possiblyStale ? ' (possibly stale)' : ''} <span className="text-muted">reported {formatTime(t.recordedAt)}</span>
                {t.summary ? <span className="block text-muted">{t.summary}</span> : null}
              </li>
            ))}
          </ul>
        )}
        {node.evidence.length > 0 && (
          <ul className="space-y-0.5 text-xs" aria-label="Evidence">
            {node.evidence.slice(0, 15).map((e, i) => (
              <li key={`${e.ref}-${i}`}>
                <span className="text-muted">{e.type}</span> <code>{e.ref}</code> — {e.detail}
              </li>
            ))}
          </ul>
        )}
      </Section>

      {(detail.failures.length > 0 || detail.outcomes.length > 0) && (
        <Section title="Errors, failed attempts and outcomes">
          <ul className="space-y-1.5 text-xs">
            {detail.failures.map((f, i) => (
              <li key={`f${i}`} className="rounded border border-red-200 bg-red-50 px-2 py-1 text-red-900">
                <strong>{f.failedApproach}</strong>: {f.errorMessage}
                {f.workingSolution ? ` → ${f.workingSolution} (${f.solutionStatus})` : ''}
              </li>
            ))}
            {detail.outcomes.map((o, i) => (
              <li key={`o${i}`}>
                <strong>{o.outcome}</strong>: {o.summary}{o.lessonsLearned ? ` Lesson: ${o.lessonsLearned}` : ''}
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Next actions">
        {detail.suggestedActions.length === 0 && !node.nextAction ? (
          <p className="text-sm text-muted">No next action is suggested.</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {[...(node.nextAction ? [node.nextAction] : []), ...detail.suggestedActions].map((a, i) => (
              <li key={i} className="flex items-start gap-2">
                <OriginBadge origin={a.origin} />
                <span>{a.text} <span className="text-xs text-muted">— {a.reason}</span></span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
