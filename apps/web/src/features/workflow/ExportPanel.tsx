import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { WorkflowExportFilePreviewDto, WorkflowExportPreviewDto, WorkflowExportWriteResultDto } from '@contextbridge/shared-types';
import { ErrorAlert } from '../../components/ErrorAlert';
import { apiRequest } from '../../lib/api-client';
import { BUTTON, BUTTON_QUIET } from '../working-state/ui';

function download(name: string, content: string) {
  const type = name.endsWith('.json') ? 'application/json' : 'text/markdown';
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/** Export reports. Nothing touches the repository until the user previews, selects files and confirms. */
export function ExportPanel({ projectId, canEdit, version }: { projectId: string; canEdit: boolean; version: number | null }) {
  const base = `/projects/${projectId}/workflow`;
  const [preview, setPreview] = useState<WorkflowExportPreviewDto | null>(null);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [overwrite, setOverwrite] = useState<Record<string, boolean>>({});
  const [confirm, setConfirm] = useState(false);
  const [result, setResult] = useState<WorkflowExportWriteResultDto | null>(null);
  const query = version ? { version } : {};

  const previewMutation = useMutation({
    mutationFn: () => apiRequest<WorkflowExportPreviewDto>(`${base}/export/preview`, { method: 'POST', body: query }),
    onSuccess: (p) => {
      setPreview(p);
      setConfirm(false);
      setOverwrite({});
      setSelected(Object.fromEntries(p.files.map((f) => [f.name, !f.identicalToExisting])));
    },
  });
  const write = useMutation({
    mutationFn: (p: WorkflowExportPreviewDto) =>
      apiRequest<WorkflowExportWriteResultDto>(`${base}/export`, {
        method: 'POST',
        body: {
          ...query,
          confirmWrite: true,
          files: p.files
            .filter((f) => selected[f.name])
            .map((f) => ({ name: f.name, overwrite: Boolean(overwrite[f.name]), contentHash: f.contentHash, ...(overwrite[f.name] && f.existingHash ? { existingHash: f.existingHash } : {}) })),
        },
      }),
    onSuccess: async (r) => {
      setResult(r);
      setConfirm(false);
      previewMutation.mutate(); // show the new on-disk state
    },
  });
  const downloadFile = useMutation({
    mutationFn: (f: WorkflowExportFilePreviewDto) =>
      apiRequest<{ name: string; content: string }>(`${base}/export/files/${encodeURIComponent(f.name)}${version ? `?version=${version}` : ''}`),
    onSuccess: (d) => download(d.name, d.content),
  });

  const chosen = preview ? preview.files.filter((f) => selected[f.name]) : [];
  const needsOverwriteTick = chosen.some((f) => f.exists && !overwrite[f.name] && !f.identicalToExisting);
  const canWrite = Boolean(preview && canEdit && preview.repository.writeEnabled && !preview.repository.writeBlockedReason && chosen.length > 0 && confirm);

  return (
    <section className="space-y-3 rounded-xl border border-border bg-surface p-4" aria-label="Export workflow reports">
      <h3 className="text-sm font-semibold text-ink">Export reports</h3>
      <p className="text-xs text-muted">
        Six report files can be written to a <code>contextbridge/</code> folder in your linked repository, or downloaded. Nothing is written until you review the files and confirm.
        Application source files are never modified, and existing reports are never overwritten without your explicit confirmation.
        {version ? ` Exporting saved version ${version}.` : ' Exporting the live workflow.'}
      </p>
      <button type="button" className={BUTTON_QUIET} disabled={!canEdit || previewMutation.isPending} onClick={() => {
          setResult(null);
          previewMutation.mutate();
        }}>
        {previewMutation.isPending ? 'Preparing...' : 'Preview export'}
      </button>
      <ErrorAlert error={previewMutation.error ?? downloadFile.error} />

      {preview && (
        <div className="space-y-3">
          {preview.repository.writeBlockedReason && (
            <p role="note" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">{preview.repository.writeBlockedReason}</p>
          )}
          <ul className="space-y-2" aria-label="Export files">
            {preview.files.map((f) => (
              <li key={f.name} className="rounded-lg border border-border bg-canvas p-2.5 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2 font-medium">
                    <input type="checkbox" checked={Boolean(selected[f.name])} onChange={(e) => setSelected({ ...selected, [f.name]: e.target.checked })} disabled={!preview.repository.writeEnabled || Boolean(preview.repository.writeBlockedReason)} />
                    <span>{f.relativePath}</span>
                  </label>
                  <button type="button" className="text-xs text-accent underline" disabled={downloadFile.isPending} onClick={() => downloadFile.mutate(f)} aria-label={`Download ${f.name}`}>
                    download
                  </button>
                </div>
                <p className="text-xs text-muted">
                  {f.bytes.toLocaleString()} bytes ·{' '}
                  {f.identicalToExisting ? 'already exists and is identical' : f.exists ? 'EXISTS and differs from this report' : 'new file'}
                </p>
                {f.containsPersonalData && <p className="text-xs text-amber-800">Contains personal workstyle information. Do not commit it to a shared repository unless you intend to.</p>}
                {f.exists && !f.identicalToExisting && (
                  <label className="mt-1 flex items-center gap-2 text-xs text-red-800">
                    <input type="checkbox" checked={Boolean(overwrite[f.name])} onChange={(e) => setOverwrite({ ...overwrite, [f.name]: e.target.checked })} />
                    Overwrite the existing {f.name}
                  </label>
                )}
                <details className="mt-1">
                  <summary className="cursor-pointer text-xs text-muted">Show contents</summary>
                  <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap rounded bg-surface p-2 text-[11px]">{f.content}</pre>
                </details>
              </li>
            ))}
          </ul>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} disabled={!preview.repository.writeEnabled || Boolean(preview.repository.writeBlockedReason)} />
            <span>I have reviewed these files and want ContextBridge to write the selected ones into <code>contextbridge/</code> in my repository.</span>
          </label>
          {needsOverwriteTick && <p className="text-xs text-muted">Selected files that already exist will be skipped unless you tick Overwrite.</p>}
          <ErrorAlert error={write.error} />
          <button type="button" className={BUTTON} disabled={!canWrite || write.isPending} onClick={() => write.mutate(preview)}>
            {write.isPending ? 'Writing...' : `Write ${chosen.length} file(s) to contextbridge/`}
          </button>
        </div>
      )}

      {result && (
        <div role="status" className="space-y-1 rounded-lg border border-border bg-canvas px-3 py-2 text-sm">
          {result.written.map((w) => (
            <p key={w.name} className="text-emerald-800">{w.overwritten ? 'Replaced' : 'Created'} {w.relativePath}</p>
          ))}
          {result.skipped.map((s) => (
            <p key={s.name} className="text-amber-900">Skipped {s.name}: {s.reason}</p>
          ))}
        </div>
      )}
    </section>
  );
}
