import { type FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  DocumentSummaryDto,
  PaginationMeta,
  ProjectSummary,
  UploadDocumentResult,
} from '@contextbridge/shared-types';
import { ErrorAlert } from '../../components/ErrorAlert';
import { apiRequest } from '../../lib/api-client';

export function DocumentsPage() {
  const queryClient = useQueryClient();
  const [projectId, setProjectId] = useState('');
  const [docType, setDocType] = useState<'project_doc' | 'conversation_import' | 'export'>(
    'project_doc',
  );
  const [filename, setFilename] = useState('notes.md');
  const [mimeType, setMimeType] = useState<'text/markdown' | 'text/plain' | 'application/json'>(
    'text/markdown',
  );
  const [contentText, setContentText] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  const projectsQuery = useQuery({
    queryKey: ['projects'],
    queryFn: () =>
      apiRequest<{ items: ProjectSummary[]; pagination: PaginationMeta }>('/projects?pageSize=50'),
  });

  const docsQuery = useQuery({
    queryKey: ['documents'],
    queryFn: () =>
      apiRequest<{ items: DocumentSummaryDto[]; pagination: PaginationMeta }>(
        '/documents?pageSize=50',
      ),
  });

  const uploadMutation = useMutation({
    mutationFn: () =>
      apiRequest<UploadDocumentResult>(
        '/documents',
        {
          method: 'POST',
          body: {
            ...(projectId ? { projectId } : {}),
            docType,
            filename,
            mimeType,
            contentText,
          },
        },
      ),
    onSuccess: (res) => {
      setContentText('');
      void queryClient.invalidateQueries({ queryKey: ['documents'] });
      setNotice(
        `Uploaded "${res.document.filename}". Secrets redacted: ${res.secretScan.redactedCount}.`,
      );
    },
  });

  const extractMutation = useMutation({
    mutationFn: (docId: string) =>
      apiRequest<{ candidatesCreated: number }>(`/documents/${docId}/extract`, {
        method: 'POST',
      }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['memories'] });
      setNotice(
        `Extracted ${res.candidatesCreated} pending-review candidate memory item(s). Review them in Memory Center.`,
      );
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (docId: string) =>
      apiRequest(`/documents/${docId}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['documents'] });
    },
  });

  function handleUpload(e: FormEvent) {
    e.preventDefault();
    setNotice(null);
    uploadMutation.mutate();
  }

  const activeError =
    docsQuery.error || uploadMutation.error || extractMutation.error || deleteMutation.error;

  return (
    <div className="space-y-6">
      <ErrorAlert error={activeError} />
      {notice && (
        <div className="rounded-lg border border-teal-200 bg-teal-50 px-4 py-2.5 text-sm text-teal-900">
          {notice}
        </div>
      )}

      <form
        onSubmit={handleUpload}
        className="rounded-xl border border-border bg-surface p-6 shadow-sm space-y-4"
      >
        <h2 className="text-base font-semibold text-ink">
          Upload Document (Secret-Scanned Before Storage)
        </h2>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <select
            aria-label="Document project scope"
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            className="rounded-lg border border-border px-3 py-2 text-sm"
          >
            <option value="">Global (Private)</option>
            {(projectsQuery.data?.items ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                Project: {p.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Document type"
            value={docType}
            onChange={(e) => setDocType(e.target.value as typeof docType)}
            className="rounded-lg border border-border px-3 py-2 text-sm"
          >
            <option value="project_doc">Project Doc</option>
            <option value="conversation_import">AI Conversation Import</option>
            <option value="export">Export</option>
          </select>

          <input
            aria-label="Document filename"
            value={filename}
            onChange={(e) => setFilename(e.target.value)}
            placeholder="filename.md"
            className="rounded-lg border border-border px-3 py-2 text-sm"
          />

          <select
            aria-label="Document MIME type"
            value={mimeType}
            onChange={(e) => setMimeType(e.target.value as typeof mimeType)}
            className="rounded-lg border border-border px-3 py-2 text-sm"
          >
            <option value="text/markdown">text/markdown</option>
            <option value="text/plain">text/plain</option>
            <option value="application/json">application/json</option>
          </select>
        </div>

        <textarea
          aria-label="Document content"
          rows={4}
          required
          value={contentText}
          onChange={(e) => setContentText(e.target.value)}
          placeholder="Paste markdown, notes, or exported AI conversation text..."
          className="w-full rounded-lg border border-border px-3 py-2 text-sm font-mono"
        />

        <button
          type="submit"
          disabled={uploadMutation.isPending}
          className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white"
        >
          {uploadMutation.isPending ? 'Uploading...' : 'Upload Document'}
        </button>
      </form>

      <section className="rounded-xl border border-border bg-surface p-6 shadow-sm space-y-3">
        <h2 className="text-base font-semibold text-ink">Stored Documents</h2>
        <div className="space-y-2">
          {(docsQuery.data?.items ?? []).map((doc) => (
            <div
              key={doc.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-canvas p-3 text-sm"
            >
              <div>
                <p className="font-medium text-ink">{doc.filename}</p>
                <p className="text-xs text-muted">
                  {doc.scope} · {doc.docType} · {doc.sizeBytes} bytes · {doc.status}
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => extractMutation.mutate(doc.id)}
                  className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white"
                >
                  Extract Memories
                </button>
                <button
                  type="button"
                  onClick={() => deleteMutation.mutate(doc.id)}
                  className="rounded-md border border-border bg-white px-3 py-1.5 text-xs text-red-600"
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
