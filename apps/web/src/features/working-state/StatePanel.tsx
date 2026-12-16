import { type FormEvent, useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { RepositoryRefreshResultDto, WorkingStateViewDto } from '@contextbridge/shared-types';
import { ErrorAlert } from '../../components/ErrorAlert';
import { apiRequest } from '../../lib/api-client';
import { BUTTON, BUTTON_QUIET, INPUT, OriginBadge, SECTION, WarningList, formatTime } from './ui';

export function StatePanel({ projectId, view }: { projectId: string; view: WorkingStateViewDto }) {
  const queryClient = useQueryClient();
  const base = `/projects/${projectId}/working-state`;
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['working-state', projectId] });
    void queryClient.invalidateQueries({ queryKey: ['timeline', projectId] });
    // Handoff staleness is computed by the server against the current state.
    void queryClient.invalidateQueries({ queryKey: ['handoff-packages', projectId] });
  };

  const [phase, setPhase] = useState(view.currentPhase ?? '');
  const [summary, setSummary] = useState(view.summary);
  const [nextAction, setNextAction] = useState(view.nextAction ?? '');
  const [repoPath, setRepoPath] = useState('');
  const [lastRefresh, setLastRefresh] = useState<RepositoryRefreshResultDto | null>(null);

  // Re-sync the form when the server state moves on (another tool or a refresh).
  useEffect(() => {
    setPhase(view.currentPhase ?? '');
    setSummary(view.summary);
    setNextAction(view.nextAction ?? '');
  }, [view.version, view.currentPhase, view.summary, view.nextAction]);

  const save = useMutation({
    mutationFn: () =>
      apiRequest(base, {
        method: 'PATCH',
        body: {
          currentPhase: phase.trim() || null,
          summary: summary.trim() || null,
          nextAction: nextAction.trim() || null,
          expectedVersion: view.version || undefined,
        },
      }),
    onSuccess: refresh,
  });
  const link = useMutation({
    mutationFn: () => apiRequest(`${base}/repository`, { method: 'PUT', body: { localPath: repoPath } }),
    onSuccess: () => {
      setRepoPath('');
      refresh();
    },
  });
  const unlink = useMutation({
    mutationFn: () => apiRequest(`${base}/repository`, { method: 'DELETE' }),
    onSuccess: () => {
      setLastRefresh(null);
      refresh();
    },
  });
  const refreshRepo = useMutation({
    mutationFn: () => apiRequest<RepositoryRefreshResultDto>(`${base}/repository/refresh`, { method: 'POST' }),
    onSuccess: (res) => {
      setLastRefresh(res);
      refresh();
    },
  });

  const repo = view.repository;
  const error = save.error || link.error || unlink.error || refreshRepo.error;

  function onSave(e: FormEvent) {
    e.preventDefault();
    save.mutate();
  }

  return (
    <section className={SECTION} aria-labelledby="ws-state-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="ws-state-heading" className="text-base font-semibold text-ink">
          Current working state
        </h2>
        <span className="text-xs text-muted">
          Version {view.version} · updated {view.version ? formatTime(view.updatedAt) : 'never'}
        </span>
      </div>
      <p className="text-xs text-muted">
        What is happening on this project <strong>right now</strong>. It is separate from long-term memory,
        which keeps durable facts.
      </p>

      <ErrorAlert error={error} />
      <WarningList warnings={view.warnings} />

      <div className="flex flex-wrap items-center gap-2 text-xs text-muted" aria-label="Provenance">
        <span>Where this information came from:</span>
        <span>
          <OriginBadge origin="automatic" /> {view.provenance.automatic}
        </span>
        <span>
          <OriginBadge origin="manual" /> {view.provenance.manual}
        </span>
        <span>
          <OriginBadge origin="inferred" /> {view.provenance.inferred}
        </span>
      </div>

      <form onSubmit={onSave} className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="text-sm text-ink">
            Development phase
            <input value={phase} onChange={(e) => setPhase(e.target.value)} maxLength={120} placeholder="e.g. Implementation" className={`${INPUT} mt-1 w-full`} />
          </label>
          <label className="text-sm text-ink">
            Next action <span className="text-xs text-muted">(manual; otherwise inferred)</span>
            <input value={nextAction} onChange={(e) => setNextAction(e.target.value)} maxLength={500} placeholder="What should happen next?" className={`${INPUT} mt-1 w-full`} />
          </label>
        </div>
        <label className="block text-sm text-ink">
          Summary
          <textarea value={summary} onChange={(e) => setSummary(e.target.value)} rows={3} maxLength={4000} placeholder="Where does the work stand?" className={`${INPUT} mt-1 w-full`} />
        </label>
        <button type="submit" disabled={save.isPending} className={BUTTON}>
          {save.isPending ? 'Saving...' : 'Save working state'}
        </button>
      </form>

      <div className="rounded-lg border border-border bg-canvas p-4 space-y-3">
        <h3 className="text-sm font-semibold text-ink">Repository</h3>
        {repo.linked ? (
          <>
            <dl className="grid grid-cols-1 gap-2 text-xs text-muted sm:grid-cols-4">
              <div>
                <dt>Folder</dt>
                <dd className="font-mono text-ink">{repo.label}</dd>
              </div>
              <div>
                <dt>Branch · commit</dt>
                <dd className="font-mono text-ink">
                  {repo.branch ?? '—'} · {repo.head ? repo.head.slice(0, 8) : '—'}
                </dd>
              </div>
              <div>
                <dt>Uncommitted changes</dt>
                <dd className="text-ink">{repo.dirty === null ? 'unknown' : repo.dirty ? 'yes' : 'no'}</dd>
              </div>
              <div>
                <dt>Last read</dt>
                <dd className="text-ink">
                  {repo.lastRefreshAt ? `${formatTime(repo.lastRefreshAt)} (${repo.lastRefreshStatus})` : 'never'}
                </dd>
              </div>
            </dl>
            {repo.note && <p className="text-xs text-muted">{repo.note}</p>}
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={refreshRepo.isPending} onClick={() => refreshRepo.mutate()} className={BUTTON}>
                {refreshRepo.isPending ? 'Reading...' : 'Refresh repository'}
              </button>
              <button type="button" disabled={unlink.isPending} onClick={() => unlink.mutate()} className={BUTTON_QUIET}>
                Unlink
              </button>
            </div>
            {lastRefresh && (
              <p role="status" className="text-xs text-muted">
                Refresh {lastRefresh.status}
                {lastRefresh.reason ? `: ${lastRefresh.reason}` : ''} — {lastRefresh.changedFiles.length} changed file(s)
                {lastRefresh.omittedSensitiveFiles > 0 ? `, ${lastRefresh.omittedSensitiveFiles} secret-like file(s) left out` : ''}
                {lastRefresh.newConflicts > 0 ? `, ${lastRefresh.newConflicts} new conflict(s)` : ''}.
              </p>
            )}
          </>
        ) : (
          <div className="space-y-2">
            <p className="text-xs text-muted">
              Link the project folder so handoffs can include the current branch, commit and changed files. The folder must be inside a directory
              authorized with <code>PROJECT_SCAN_ROOTS</code>. ContextBridge only runs read-only git commands, never reads secret files, and
              never stores file contents.
            </p>
            <div className="flex flex-wrap gap-2">
              <input
                value={repoPath}
                onChange={(e) => setRepoPath(e.target.value)}
                placeholder="/absolute/path/to/repository"
                aria-label="Repository folder"
                className={`${INPUT} min-w-0 flex-1 font-mono`}
              />
              <button type="button" disabled={!repoPath.trim() || link.isPending} onClick={() => link.mutate()} className={BUTTON}>
                Link repository
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
