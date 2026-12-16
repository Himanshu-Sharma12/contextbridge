import { type FormEvent, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AiHandoffProvider,
  ContextPackageDto,
  HandoffProviderAvailabilityDto,
  PaginationMeta,
  ProjectSummary,
  TaskDto,
  TaskHandoffDto,
} from '@contextbridge/shared-types';
import { ErrorAlert } from '../../components/ErrorAlert';
import { apiRequest } from '../../lib/api-client';

export function AiHandoffPage() {
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const initialProjectId = searchParams.get('projectId') ?? '';
  const initialPackageId = searchParams.get('packageId') ?? '';

  const [projectId, setProjectId] = useState(initialProjectId);
  const [contextPackageId, setContextPackageId] = useState(initialPackageId);
  const [provider, setProvider] = useState<AiHandoffProvider>('manual_copy');
  const [taskTitle, setTaskTitle] = useState('');
  const [objective, setObjective] = useState('');
  const [renderedPrompt, setRenderedPrompt] = useState('');
  const [lastHandoff, setLastHandoff] = useState<{ task: TaskDto; handoff: TaskHandoffDto } | null>(
    null,
  );
  const [copiedMsg, setCopiedMsg] = useState<string | null>(null);

  const projectsQuery = useQuery({
    queryKey: ['projects'],
    queryFn: () =>
      apiRequest<{ items: ProjectSummary[]; pagination: PaginationMeta }>('/projects?pageSize=50'),
  });

  const providersQuery = useQuery({
    queryKey: ['handoff-providers'],
    queryFn: () => apiRequest<HandoffProviderAvailabilityDto[]>('/handoffs/providers'),
  });

  const pkgQuery = useQuery({
    queryKey: ['context-package', contextPackageId],
    enabled: Boolean(contextPackageId),
    queryFn: () => apiRequest<ContextPackageDto>(`/context-studio/packages/${contextPackageId}`),
  });

  useEffect(() => {
    const first = projectsQuery.data?.items[0];
    if (first && !projectId) {
      setProjectId(first.id);
    }
  }, [projectsQuery.data, projectId]);

  useEffect(() => {
    const pkg = pkgQuery.data;
    if (!pkg) return;
    setProjectId(pkg.projectId);
    setTaskTitle(pkg.taskTitle);
    setObjective(pkg.queryText);
    setRenderedPrompt(`${pkg.compiledInstructions}\n\n---\n\n${pkg.compiledContext}`);
  }, [pkgQuery.data]);

  const handoffMutation = useMutation({
    mutationFn: () =>
      apiRequest<{ task: TaskDto; handoff: TaskHandoffDto }>('/handoffs', {
        method: 'POST',
        body: {
          projectId,
          ...(contextPackageId ? { contextPackageId } : {}),
          taskTitle,
          objective,
          provider,
          renderedPrompt,
        },
      }),
    onSuccess: (res) => {
      setLastHandoff(res);
      void queryClient.invalidateQueries({ queryKey: ['handoffs'] });
    },
  });

  async function handleCopyPrompt() {
    if (!renderedPrompt) return;
    await navigator.clipboard.writeText(renderedPrompt);
    setCopiedMsg('Context & instructions copied to clipboard.');
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setCopiedMsg(null);
    handoffMutation.mutate();
  }

  const activeError =
    projectsQuery.error || providersQuery.error || pkgQuery.error || handoffMutation.error;

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-border bg-surface p-5 shadow-sm">
        <h2 className="text-base font-semibold text-ink">AI Handoff</h2>
        <p className="mt-0.5 text-xs text-muted">
          Switching between AI tools such as Claude Code, Codex, Gemini or Antigravity? Use{' '}
          <Link to="/working-state" className="font-medium underline">
            Working State &amp; Handoff
          </Link>{' '}
          to track what is happening now and prepare a complete, versioned handoff with your
          confirmed instructions and Coding DNA.
        </p>
      </section>
      <ErrorAlert error={activeError} />
      <section className="rounded-xl border border-border bg-surface p-6 shadow-sm space-y-3">
        <h2 className="text-base font-semibold text-ink">AI Provider Availability</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {(providersQuery.data ?? []).map((p) => (
            <div key={p.provider} className="rounded-lg border border-border bg-canvas p-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold uppercase text-ink">{p.provider}</span>
                <span
                  className={`rounded px-2 py-0.5 font-medium ${
                    p.configured
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-slate-200 text-slate-700'
                  }`}
                >
                  {p.configured ? 'Available' : 'Not configured'}
                </span>
              </div>
              <p className="mt-1 text-muted">{p.note}</p>
            </div>
          ))}
        </div>
      </section>

      <form
        onSubmit={handleSubmit}
        className="rounded-xl border border-border bg-surface p-6 shadow-sm space-y-4"
      >
        <h2 className="text-base font-semibold text-ink">Review & Execute AI Handoff</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <select
            aria-label="Handoff project"
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            required
            className="rounded-lg border border-border px-3 py-2 text-sm"
          >
            <option value="">Select project...</option>
            {(projectsQuery.data?.items ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          <select
            aria-label="AI handoff provider"
            value={provider}
            onChange={(e) => setProvider(e.target.value as AiHandoffProvider)}
            className="rounded-lg border border-border px-3 py-2 text-sm"
          >
            <option value="manual_copy">Manual Copy / Export (Always Available)</option>
            <option value="ollama">Local Ollama (Free, Local Daemon)</option>
            <option value="openai">OpenAI API (Optional, Requires OPENAI_API_KEY)</option>
            <option value="gemini">Google Gemini API (Optional, Requires GEMINI_API_KEY)</option>
          </select>
        </div>

        <input
          aria-label="Task title"
          value={taskTitle}
          onChange={(e) => setTaskTitle(e.target.value)}
          placeholder="Task title"
          required
          className="w-full rounded-lg border border-border px-3 py-2 text-sm"
        />

        <input
          aria-label="Task objective"
          value={objective}
          onChange={(e) => setObjective(e.target.value)}
          placeholder="Task objective"
          required
          className="w-full rounded-lg border border-border px-3 py-2 text-sm"
        />

        <textarea
          aria-label="Rendered handoff prompt"
          rows={10}
          required
          value={renderedPrompt}
          onChange={(e) => setRenderedPrompt(e.target.value)}
          placeholder="Review or edit the full context & instruction bundle before handoff..."
          className="w-full rounded-lg border border-border p-3 text-xs font-mono"
        />

        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => void handleCopyPrompt()}
            className="rounded-lg border border-border bg-white px-4 py-2 text-sm font-medium text-ink"
          >
            Copy to Clipboard
          </button>
          <button
            type="submit"
            disabled={!projectId || handoffMutation.isPending}
            className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            {handoffMutation.isPending ? 'Recording Handoff...' : 'Record / Send Handoff'}
          </button>
        </div>

        {copiedMsg && <p className="text-xs text-emerald-700">{copiedMsg}</p>}
      </form>

      {lastHandoff && (
        <section className="rounded-xl border border-border bg-surface p-6 shadow-sm space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-ink">
                Handoff Recorded ({lastHandoff.handoff.deliveryStatus})
              </h3>
              <p className="text-xs text-muted">{lastHandoff.handoff.deliveryNote}</p>
            </div>
            <Link
              to={`/outcomes?projectId=${lastHandoff.task.projectId}&taskId=${lastHandoff.task.id}&handoffId=${lastHandoff.handoff.id}`}
              className="rounded-lg bg-accent px-3.5 py-2 text-xs font-medium text-white"
            >
              Record Task Outcome
            </Link>
          </div>
          {lastHandoff.handoff.externalResponseSummary && (
            <pre className="whitespace-pre-wrap rounded-lg border border-border bg-canvas p-3 text-xs">
              {lastHandoff.handoff.externalResponseSummary}
            </pre>
          )}
        </section>
      )}
    </div>
  );
}
