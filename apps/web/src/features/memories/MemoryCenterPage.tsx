import { type FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  MemorySummaryDto,
  MemoryType,
  PaginationMeta,
  ProjectSummary,
  RetrieveMemoriesResultDto,
} from '@contextbridge/shared-types';
import { ErrorAlert } from '../../components/ErrorAlert';
import { apiRequest } from '../../lib/api-client';

export function MemoryCenterPage() {
  const queryClient = useQueryClient();
  const [projectId, setProjectId] = useState('');
  const [memoryType, setMemoryType] = useState<MemoryType>('semantic');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResult, setSearchResult] = useState<RetrieveMemoriesResultDto | null>(null);

  const projectsQuery = useQuery({
    queryKey: ['projects'],
    queryFn: () =>
      apiRequest<{ items: ProjectSummary[]; pagination: PaginationMeta }>('/projects?pageSize=50'),
  });

  const memoriesQuery = useQuery({
    queryKey: ['memories'],
    queryFn: () =>
      apiRequest<{ items: MemorySummaryDto[]; pagination: PaginationMeta }>('/memories?pageSize=50'),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      apiRequest('/memories', {
        method: 'POST',
        body: {
          ...(projectId ? { projectId } : {}),
          scope: projectId ? 'project' : 'global',
          memoryType,
          title,
          content,
          source: { sourceType: 'user_manual' },
        },
      }),
    onSuccess: () => {
      setTitle('');
      setContent('');
      void queryClient.invalidateQueries({ queryKey: ['memories'] });
    },
  });

  const feedbackMutation = useMutation({
    mutationFn: (params: { id: string; action: 'approve' | 'reject' }) =>
      apiRequest(`/memories/${params.id}/feedback`, {
        method: 'POST',
        body: { action: params.action },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['memories'] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiRequest(`/memories/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['memories'] });
    },
  });

  const retrieveMutation = useMutation({
    mutationFn: () =>
      apiRequest<RetrieveMemoriesResultDto>('/memories/retrieve', {
        method: 'POST',
        body: {
          query: searchQuery,
          ...(projectId ? { projectId } : {}),
          includePendingReview: true,
          limit: 10,
        },
      }),
    onSuccess: (res) => {
      setSearchResult(res);
      void queryClient.invalidateQueries({ queryKey: ['memories'] });
    },
  });

  function handleCreate(e: FormEvent) {
    e.preventDefault();
    createMutation.mutate();
  }

  const activeError =
    memoriesQuery.error ||
    createMutation.error ||
    feedbackMutation.error ||
    deleteMutation.error ||
    retrieveMutation.error;

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-border bg-surface p-5 shadow-sm">
        <h2 className="text-base font-semibold text-ink">Memory Center &amp; Sandbox</h2>
        <p className="mt-0.5 text-xs text-muted">
          Store, search, and review project-scoped or global memories. Pending-review inferences
          stay sandboxed until you explicitly approve them.
        </p>
      </section>
      <ErrorAlert error={activeError} />
      {memoriesQuery.isLoading && (
        <p role="status" className="text-sm text-muted">Loading memories…</p>
      )}
      <section className="rounded-xl border border-border bg-surface p-6 shadow-sm space-y-3">
        <h2 className="text-base font-semibold text-ink">Retrieve Relevant Memories</h2>
        <div className="flex flex-wrap gap-2">
          <input
            aria-label="Search memories"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search memories by task, decision, or topic..."
            className="flex-1 rounded-lg border border-border px-3 py-2 text-sm"
          />
          <button
            type="button"
            disabled={searchQuery.trim().length === 0 || retrieveMutation.isPending}
            onClick={() => retrieveMutation.mutate()}
            className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            Retrieve
          </button>
        </div>

        {searchResult && (
          <div className="space-y-2 pt-2">
            <p className="text-xs text-muted">
              Mode: <strong>{searchResult.retrievalMode}</strong>
              {searchResult.semanticUnavailableReason
                ? ` (${searchResult.semanticUnavailableReason})`
                : ''}
            </p>
            {searchResult.items.map((item) => (
              <div key={item.memory.id} className="rounded-lg border border-border bg-canvas p-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-ink">{item.memory.title}</span>
                  <span className="text-muted">
                    score {item.score} · {item.matchedBy.join(', ')}
                  </span>
                </div>
                <p className="mt-1 text-muted">{item.memory.content}</p>
              </div>
            ))}
          </div>
        )}
      </section>

      <form
        onSubmit={handleCreate}
        className="rounded-xl border border-border bg-surface p-6 shadow-sm space-y-3"
      >
        <h2 className="text-base font-semibold text-ink">Add Verified Memory</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <select
            aria-label="Memory project scope"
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
            aria-label="Memory type"
            value={memoryType}
            onChange={(e) => setMemoryType(e.target.value as MemoryType)}
            className="rounded-lg border border-border px-3 py-2 text-sm"
          >
            <option value="semantic">semantic</option>
            <option value="project">project</option>
            <option value="decision">decision</option>
            <option value="procedural">procedural</option>
            <option value="episodic">episodic</option>
            <option value="failure">failure</option>
            <option value="lesson">lesson</option>
            <option value="gotcha">gotcha</option>
          </select>
          <input
            aria-label="Memory title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Memory title"
            required
            className="rounded-lg border border-border px-3 py-2 text-sm"
          />
        </div>
        <textarea
          aria-label="Memory content"
          rows={2}
          required
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder="Memory content..."
          className="w-full rounded-lg border border-border px-3 py-2 text-sm"
        />
        <button
          type="submit"
          disabled={createMutation.isPending}
          className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white"
        >
          Save Memory
        </button>
      </form>

      <section className="rounded-xl border border-border bg-surface p-6 shadow-sm space-y-3">
        <h2 className="text-base font-semibold text-ink">Memory Ledger</h2>
        <div className="space-y-2">
          {(memoriesQuery.data?.items ?? []).map((mem) => (
            <div
              key={mem.id}
              className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border bg-canvas p-3 text-sm"
            >
              <div className="max-w-2xl">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-ink">{mem.title}</span>
                  <span
                    className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                      mem.verificationStatus === 'approved'
                        ? 'bg-emerald-100 text-emerald-800'
                        : mem.verificationStatus === 'pending_review'
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-red-100 text-red-800'
                    }`}
                  >
                    {mem.verificationStatus}
                  </span>
                  <span className="text-xs text-muted">
                    {mem.scope} · {mem.memoryType} · {mem.origin}
                  </span>
                </div>
                <p className="mt-1 text-xs text-muted">{mem.content}</p>
              </div>
              <div className="flex gap-1.5">
                {mem.verificationStatus === 'pending_review' && (
                  <>
                    <button
                      type="button"
                      onClick={() => feedbackMutation.mutate({ id: mem.id, action: 'approve' })}
                      className="rounded bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white"
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      onClick={() => feedbackMutation.mutate({ id: mem.id, action: 'reject' })}
                      className="rounded bg-slate-200 px-2.5 py-1 text-xs font-medium text-ink"
                    >
                      Reject
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => deleteMutation.mutate(mem.id)}
                  className="rounded border border-border bg-white px-2.5 py-1 text-xs text-red-600"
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
