import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CODING_DNA_CATEGORIES,
  type AnalyzeCodingDnaResultDto,
  type CodingDnaAuthorship,
  type CodingDnaCategory,
  type CodingPatternHistoryDto,
  type PersonalCodingDnaSnapshotDto,
  type PersonalCodingPatternDto,
} from '@contextbridge/shared-types';
import { ErrorAlert } from '../../components/ErrorAlert';
import { apiRequest } from '../../lib/api-client';
import { BUTTON, BUTTON_QUIET, INPUT, SECTION, formatTime } from '../working-state/ui';

const CATEGORY_LABELS: Record<CodingDnaCategory, string> = {
  language_framework: 'Languages & Frameworks',
  naming_formatting: 'Naming & Formatting',
  project_structure: 'Project Structure',
  code_organization: 'Code Organization',
  api_database: 'API & Database',
  error_handling_logging: 'Error Handling & Logging',
  testing_debugging: 'Testing & Debugging',
  architecture_design: 'Architecture & Design',
  refactoring_workflow: 'Refactoring & Workflow',
};

const STATUS_BADGE: Record<PersonalCodingPatternDto['status'], { label: string; cls: string }> = {
  confirmed: { label: 'Confirmed preference', cls: 'bg-emerald-100 text-emerald-900' },
  awaiting_review: { label: 'Awaiting review', cls: 'bg-amber-100 text-amber-900' },
  inferred: { label: 'Inferred', cls: 'bg-slate-200 text-slate-800' },
  rejected: { label: 'Rejected', cls: 'bg-red-100 text-red-900' },
};

const AUTHORSHIP_LABEL: Record<CodingDnaAuthorship, string> = {
  user_authored: 'User-authored',
  ai_generated: 'AI-generated',
  mixed: 'Mixed authorship',
  unknown: 'Authorship unknown',
};

function PatternEvidenceAndHistory({ pattern }: { pattern: PersonalCodingPatternDto }) {
  const [open, setOpen] = useState(false);
  const historyQuery = useQuery({
    queryKey: ['coding-dna-history', pattern.id],
    queryFn: () =>
      apiRequest<CodingPatternHistoryDto[]>(
        `/personal-intelligence/coding-dna/patterns/${pattern.id}/history`,
      ),
    enabled: open,
  });

  return (
    <div className="pt-1">
      <button
        type="button"
        className="text-xs font-medium text-accent underline"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        {open ? 'Hide evidence & history' : `Inspect evidence (${pattern.evidence.length}) & history`}
      </button>

      {open && (
        <div className="mt-2 space-y-3 rounded-lg border border-border bg-canvas p-3 text-xs">
          <div>
            <p className="font-semibold text-ink">Supporting evidence</p>
            {pattern.evidence.length === 0 ? (
              <p className="mt-1 text-muted">No file-level evidence recorded.</p>
            ) : (
              <ul className="mt-1.5 space-y-1.5">
                {pattern.evidence.map((ev, idx) => (
                  <li key={`${ev.projectId}-${idx}`} className="rounded border border-border bg-surface p-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-ink">
                        {ev.projectName}
                        {ev.filePath ? ` · ${ev.filePath}` : ''}
                      </span>
                      <span className="text-[11px] text-muted">
                        {AUTHORSHIP_LABEL[ev.authorship]} · {formatTime(ev.observedAt)}
                      </span>
                    </div>
                    <p className="mt-1 text-muted">{ev.excerpt}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <p className="font-semibold text-ink">Provenance & review history</p>
            {historyQuery.isLoading && <p className="mt-1 text-muted">Loading history…</p>}
            {historyQuery.isError && <ErrorAlert error={historyQuery.error} />}
            {historyQuery.data && historyQuery.data.length === 0 && (
              <p className="mt-1 text-muted">No history entries yet.</p>
            )}
            {historyQuery.data && historyQuery.data.length > 0 && (
              <ul className="mt-1 space-y-1">
                {historyQuery.data.map((h) => (
                  <li key={h.id} className="flex flex-wrap justify-between gap-2 border-b border-border/60 py-1">
                    <span className="text-ink">
                      <strong className="capitalize">{h.action.replace(/_/g, ' ')}</strong>
                      {h.note ? ` — ${h.note}` : ''}
                    </span>
                    <span className="text-muted">{formatTime(h.createdAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function CodingDnaPanel() {
  const qc = useQueryClient();
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [scopeFilter, setScopeFilter] = useState<string>('all');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [saveToMemory, setSaveToMemory] = useState(true);
  const [banner, setBanner] = useState<string | null>(null);

  const dnaQuery = useQuery({
    queryKey: ['coding-dna'],
    queryFn: () => apiRequest<PersonalCodingDnaSnapshotDto>('/personal-intelligence/coding-dna'),
  });

  const analyzeMutation = useMutation({
    mutationFn: () =>
      apiRequest<AnalyzeCodingDnaResultDto>('/personal-intelligence/coding-dna/analyze', {
        method: 'POST',
        body: {},
      }),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['coding-dna'] });
      setBanner(
        `Scanned ${res.projectsScanned} project(s): ${res.created} new, ${res.updated} updated, ${res.skippedDuplicates} duplicate observation(s) skipped.`,
      );
    },
  });

  const reviewMutation = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) =>
      apiRequest<PersonalCodingPatternDto>(`/personal-intelligence/coding-dna/patterns/${id}`, {
        method: 'PATCH',
        body,
      }),
    onSuccess: (_updated, vars) => {
      void qc.invalidateQueries({ queryKey: ['coding-dna'] });
      void qc.invalidateQueries({ queryKey: ['coding-dna-history', vars.id] });
      void qc.invalidateQueries({ queryKey: ['memories'] });
      setEditingId(null);
      setBanner('Pattern updated.');
    },
  });

  const data = dnaQuery.data;
  const ov = data?.overview;

  const filtered = (data?.patterns ?? []).filter((p) => {
    if (categoryFilter !== 'all' && p.category !== categoryFilter) return false;
    if (statusFilter !== 'all' && p.status !== statusFilter) return false;
    if (scopeFilter !== 'all' && p.scope !== scopeFilter) return false;
    return true;
  });

  return (
    <div className="space-y-6">
      <section className={SECTION} aria-label="Personal Coding DNA overview">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-ink">Personal Coding DNA</h2>
            <p className="mt-0.5 text-sm text-muted">
              Observed coding conventions, architecture preferences, and testing habits across your
              authorized projects. Inferred patterns never become confirmed preferences or modify your
              Personal AI Identity without your explicit approval.
            </p>
          </div>
          <button
            type="button"
            className={BUTTON}
            onClick={() => analyzeMutation.mutate()}
            disabled={analyzeMutation.isPending}
          >
            {analyzeMutation.isPending ? 'Analyzing projects…' : 'Analyze projects for Coding DNA'}
          </button>
        </div>

        <ErrorAlert error={dnaQuery.error ?? analyzeMutation.error ?? reviewMutation.error} />
        {banner && (
          <p role="status" className="rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-xs text-teal-900">
            {banner}
          </p>
        )}

        {dnaQuery.isLoading && (
          <p role="status" className="text-sm text-muted">Loading Coding DNA…</p>
        )}

        {ov && (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border border-border bg-canvas p-3">
                <p className="text-xs font-medium text-muted">Confirmed vs inferred</p>
                <p className="mt-1 text-lg font-semibold tabular-nums text-ink">
                  {ov.confirmedCount} confirmed · {ov.awaitingReviewCount + ov.inferredCount} unconfirmed
                </p>
                <p className="text-xs tabular-nums text-muted">{ov.rejectedCount} rejected</p>
              </div>
              <div className="rounded-lg border border-border bg-canvas p-3">
                <p className="text-xs font-medium text-muted">Scope</p>
                <p className="mt-1 text-lg font-semibold tabular-nums text-ink">
                  {ov.globalCount} global · {ov.projectSpecificCount} project-specific
                </p>
                <p className="text-xs tabular-nums text-muted">{ov.enabledForContextCount} enabled for context</p>
              </div>
              <div className="rounded-lg border border-border bg-canvas p-3">
                <p className="text-xs font-medium text-muted">Authorship</p>
                <p className="mt-1 text-sm font-semibold tabular-nums text-ink">
                  {ov.authorshipBreakdown.user_authored} user · {ov.authorshipBreakdown.ai_generated} AI · {ov.authorshipBreakdown.mixed} mixed
                </p>
                <p className="text-xs tabular-nums text-muted">{ov.authorshipBreakdown.unknown} unknown</p>
              </div>
              <div className="rounded-lg border border-border bg-canvas p-3">
                <p className="text-xs font-medium text-muted">Contradictions</p>
                <p className="mt-1 text-lg font-semibold tabular-nums text-ink">{ov.contradictionsCount}</p>
                <p className="text-xs text-muted">
                  {ov.contradictionsCount > 0 ? 'Conflicting conventions detected across projects' : 'No conflicts detected'}
                </p>
              </div>
            </div>

            {(ov.languages.length > 0 || ov.frameworks.length > 0) && (
              <div className="flex flex-wrap gap-2 text-xs">
                {ov.languages.map((l) => (
                  <span key={l} className="rounded-full bg-teal-50 px-2.5 py-1 font-medium text-accent">
                    {l}
                  </span>
                ))}
                {ov.frameworks.map((f) => (
                  <span key={f} className="rounded-full bg-slate-100 px-2.5 py-1 font-medium text-ink">
                    {f}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {data && data.recentlyDiscovered.length > 0 && (
        <section className={SECTION} aria-label="Recently discovered patterns">
          <h3 className="text-sm font-semibold text-ink">Recently discovered patterns</h3>
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {data.recentlyDiscovered.slice(0, 3).map((p) => (
              <li key={p.id} className="rounded-lg border border-border bg-canvas p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-ink">{p.title}</span>
                  <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${STATUS_BADGE[p.status].cls}`}>
                    {STATUS_BADGE[p.status].label}
                  </span>
                </div>
                <p className="mt-1 text-muted">{CATEGORY_LABELS[p.category]} · {Math.round(p.confidence * 100)}% confidence</p>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className={SECTION} aria-label="Coding DNA patterns">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-ink">
            Coding conventions & patterns ({filtered.length})
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter by category"
              className={INPUT}
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
            >
              <option value="all">All categories</option>
              {CODING_DNA_CATEGORIES.map((c) => (
                <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>
              ))}
            </select>
            <select
              aria-label="Filter by status"
              className={INPUT}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="all">All statuses</option>
              <option value="confirmed">Confirmed</option>
              <option value="awaiting_review">Awaiting review</option>
              <option value="inferred">Inferred</option>
              <option value="rejected">Rejected</option>
            </select>
            <select
              aria-label="Filter by scope"
              className={INPUT}
              value={scopeFilter}
              onChange={(e) => setScopeFilter(e.target.value)}
            >
              <option value="all">All scopes</option>
              <option value="global">Global preferences</option>
              <option value="project">Project-specific</option>
            </select>
          </div>
        </div>

        <label className="flex items-center gap-2 text-xs text-muted">
          <input
            type="checkbox"
            checked={saveToMemory}
            onChange={(e) => setSaveToMemory(e.target.checked)}
          />
          Also save newly approved patterns to Memory Sandbox with evidence
        </label>

        {data && filtered.length === 0 && (
          <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted">
            {data.patterns.length === 0
              ? 'No Coding DNA patterns discovered yet. Scan a project in Projects & Project DNA, then click "Analyze projects for Coding DNA".'
              : 'No patterns match the selected filters.'}
          </p>
        )}

        <ul className="space-y-3">
          {filtered.map((p) => {
            const badge = STATUS_BADGE[p.status];
            const isEditing = editingId === p.id;
            return (
              <li
                key={p.id}
                data-testid={`coding-pattern-${p.id}`}
                className="space-y-2 rounded-lg border border-border p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-semibold text-ink">{p.title}</span>
                      <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${badge.cls}`}>
                        {badge.label}
                      </span>
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-ink">
                        {p.scope === 'global' ? 'Global' : `Project: ${p.projectName ?? 'scoped'}`}
                      </span>
                      <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted">
                        {AUTHORSHIP_LABEL[p.authorship]}
                      </span>
                      {!p.enabledForContext && (
                        <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] text-slate-700">
                          Disabled in context
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-muted">
                      {CATEGORY_LABELS[p.category]} · {Math.round(p.confidence * 100)}% confidence ·{' '}
                      {p.observationCount} observation(s) · first {formatTime(p.firstObservedAt)} · last{' '}
                      {formatTime(p.lastObservedAt)}
                    </p>
                  </div>
                </div>

                {p.contradictsPatternIds.length > 0 && p.status !== 'rejected' && (
                  <p className="rounded border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs text-amber-900">
                    Contradicts {p.contradictsPatternIds.length} other observed pattern(s) across your projects. Review and confirm which preference applies.
                  </p>
                )}

                {isEditing ? (
                  <div className="space-y-2 rounded border border-border bg-canvas p-3">
                    <input
                      aria-label="Edit pattern title"
                      className={`${INPUT} w-full`}
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                    />
                    <textarea
                      aria-label="Edit pattern description"
                      className={`${INPUT} w-full`}
                      rows={2}
                      value={editDesc}
                      onChange={(e) => setEditDesc(e.target.value)}
                    />
                    <div className="flex gap-2">
                      <button
                        type="button"
                        className={BUTTON}
                        onClick={() =>
                          reviewMutation.mutate({
                            id: p.id,
                            body: { action: 'edit', title: editTitle, description: editDesc },
                          })
                        }
                      >
                        Save changes
                      </button>
                      <button
                        type="button"
                        className={BUTTON_QUIET}
                        onClick={() => setEditingId(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-ink">{p.description}</p>
                )}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {p.status !== 'confirmed' && (
                    <button
                      type="button"
                      className="rounded-md bg-emerald-700 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-800"
                      onClick={() =>
                        reviewMutation.mutate({
                          id: p.id,
                          body: { action: 'approve', saveToMemory },
                        })
                      }
                    >
                      Approve
                    </button>
                  )}
                  {p.status !== 'rejected' && (
                    <button
                      type="button"
                      className="rounded-md border border-red-300 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                      onClick={() =>
                        reviewMutation.mutate({ id: p.id, body: { action: 'reject' } })
                      }
                    >
                      Reject
                    </button>
                  )}
                  <button
                    type="button"
                    className={BUTTON_QUIET}
                    onClick={() => {
                      setEditingId(p.id);
                      setEditTitle(p.title);
                      setEditDesc(p.description);
                    }}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className={BUTTON_QUIET}
                    onClick={() =>
                      reviewMutation.mutate({
                        id: p.id,
                        body: {
                          action: 'set_scope',
                          scope: p.scope === 'global' ? 'project' : 'global',
                          ...(p.scope === 'global' && (p.projectId ?? data?.projects[0]?.id)
                            ? { projectId: p.projectId ?? data?.projects[0]?.id }
                            : {}),
                        },
                      })
                    }
                  >
                    {p.scope === 'global' ? 'Make project-specific' : 'Make global'}
                  </button>
                  <button
                    type="button"
                    className={BUTTON_QUIET}
                    onClick={() =>
                      reviewMutation.mutate({
                        id: p.id,
                        body: {
                          action: 'toggle_context',
                          enabledForContext: !p.enabledForContext,
                        },
                      })
                    }
                  >
                    {p.enabledForContext ? 'Disable in context' : 'Enable in context'}
                  </button>
                </div>

                <PatternEvidenceAndHistory pattern={p} />
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
