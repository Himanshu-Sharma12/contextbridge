import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { WorkflowPreviewDto, WorkflowVersionDto } from '@contextbridge/shared-types';
import { ApiClientError, apiRequest } from '../../lib/api-client';
import { ErrorAlert } from '../../components/ErrorAlert';
import { BUTTON, BUTTON_QUIET, INPUT } from '../working-state/ui';
import { DiffView } from './DiffView';

/** Generate / refresh: read the repository, show a diff, and save a version only after confirmation. */
export function RegeneratePanel({ projectId, canEdit, hasVersions }: { projectId: string; canEdit: boolean; hasVersions: boolean }) {
  const qc = useQueryClient();
  const [preview, setPreview] = useState<WorkflowPreviewDto | null>(null);
  const [summary, setSummary] = useState('');
  const [saved, setSaved] = useState<number | null>(null);
  const base = `/projects/${projectId}/workflow`;

  const previewMutation = useMutation({
    mutationFn: () => apiRequest<WorkflowPreviewDto>(`${base}/preview`, { method: 'POST', body: {} }),
    onMutate: () => setSaved(null),
    onSuccess: async (data) => {
      setPreview(data);
      await qc.invalidateQueries({ queryKey: ['workflow', projectId] });
    },
  });
  const save = useMutation({
    mutationFn: (p: WorkflowPreviewDto) => apiRequest<WorkflowVersionDto>(`${base}/versions`, { method: 'POST', body: { expectedHash: p.expectedHash, ...(summary.trim() ? { summary: summary.trim() } : {}) } }),
    onSuccess: async (v) => {
      setSaved(v.version);
      setPreview(null);
      setSummary('');
      await qc.invalidateQueries({ queryKey: ['workflow', projectId] });
      await qc.invalidateQueries({ queryKey: ['working-state', projectId] });
    },
  });

  const staleError = save.error instanceof ApiClientError && save.error.status === 409;

  return (
    <section className="space-y-3 rounded-xl border border-border bg-surface p-4" aria-label="Generate workflow">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={BUTTON} disabled={!canEdit || previewMutation.isPending} onClick={() => previewMutation.mutate()}>
          {previewMutation.isPending ? 'Reading repository...' : hasVersions ? 'Refresh from repository' : 'Generate project workflow'}
        </button>
        <p className="text-xs text-muted">
          Reads the linked repository (read-only), Project DNA and working state, then shows what would change. Nothing is saved until you confirm.
        </p>
      </div>
      {!canEdit && <p className="text-xs text-muted">Viewers can read the workflow but not regenerate it.</p>}
      <ErrorAlert error={previewMutation.error} />
      {saved !== null && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">Saved workflow version {saved}.</p>}

      {preview && (
        <div className="space-y-3 rounded-lg border border-border bg-canvas p-3" aria-label="Regeneration preview">
          <h3 className="text-sm font-semibold text-ink">Review the changes before saving</h3>
          <p className="text-xs text-muted">
            {preview.refresh.repository ? `Repository: ${preview.refresh.repository.status}. ` : 'No repository was refreshed. '}
            {preview.refresh.analysis.note}
          </p>
          {preview.candidate.gaps.length > 0 && (
            <ul className="space-y-1" aria-label="Missing information">
              {preview.candidate.gaps.map((g) => (
                <li key={g.code} className={`rounded border px-2 py-1 text-xs ${g.severity === 'warning' ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-border text-muted'}`}>
                  {g.message}
                </li>
              ))}
            </ul>
          )}
          <DiffView diff={preview.diff} />
          {staleError && <p role="alert" className="text-sm text-red-800">The project changed while you were reviewing. Refresh to review the latest changes.</p>}
          {!staleError && <ErrorAlert error={save.error} />}
          {preview.canSave ? (
            <div className="flex flex-wrap items-center gap-2">
              <input aria-label="Version summary" className={`${INPUT} min-w-0 flex-1`} placeholder="Summary (optional)" maxLength={500} value={summary} onChange={(e) => setSummary(e.target.value)} />
              <button type="button" className={BUTTON} disabled={save.isPending} onClick={() => save.mutate(preview)}>
                {save.isPending ? 'Saving...' : 'Confirm and save as a new version'}
              </button>
              <button type="button" className={BUTTON_QUIET} onClick={() => setPreview(null)}>Discard</button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm text-muted">{preview.saveBlockedReason ?? 'There is nothing new to save.'}</p>
              <button type="button" className={BUTTON_QUIET} onClick={() => setPreview(null)}>Close</button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
