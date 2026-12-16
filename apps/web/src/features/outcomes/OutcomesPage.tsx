import { type FormEvent, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  FailureRecordDto,
  PaginationMeta,
  ProjectSummary,
  TaskDto,
  TaskOutcomeDto,
  TaskOutcomeType,
} from '@contextbridge/shared-types';
import { ErrorAlert } from '../../components/ErrorAlert';
import { apiRequest } from '../../lib/api-client';

export function OutcomesPage() {
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const [projectId, setProjectId] = useState(searchParams.get('projectId') ?? '');
  const [taskId, setTaskId] = useState(searchParams.get('taskId') ?? '');
  const handoffId = searchParams.get('handoffId') ?? '';

  const [outcome, setOutcome] = useState<TaskOutcomeType>('success');
  const [summary, setSummary] = useState('');
  const [failedApproach, setFailedApproach] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [workingSolution, setWorkingSolution] = useState('');
  const [lessonsLearned, setLessonsLearned] = useState('');
  const [lastOutcome, setLastOutcome] = useState<TaskOutcomeDto | null>(null);

  const projectsQuery = useQuery({
    queryKey: ['projects'],
    queryFn: () =>
      apiRequest<{ items: ProjectSummary[]; pagination: PaginationMeta }>('/projects?pageSize=50'),
  });

  useEffect(() => {
    const first = projectsQuery.data?.items[0];
    if (first && !projectId) {
      setProjectId(first.id);
    }
  }, [projectsQuery.data, projectId]);

  const tasksQuery = useQuery({
    queryKey: ['tasks', projectId],
    enabled: Boolean(projectId),
    queryFn: () => apiRequest<TaskDto[]>(`/tasks?projectId=${projectId}`),
  });

  useEffect(() => {
    const first = tasksQuery.data?.[0];
    if (first && !taskId) {
      setTaskId(first.id);
    }
  }, [tasksQuery.data, taskId]);

  const outcomesQuery = useQuery({
    queryKey: ['outcomes', projectId],
    enabled: Boolean(projectId),
    queryFn: () =>
      apiRequest<{ outcomes: TaskOutcomeDto[]; failures: FailureRecordDto[] }>(
        `/outcomes?projectId=${projectId}`,
      ),
  });

  const recordMutation = useMutation({
    mutationFn: () =>
      apiRequest<TaskOutcomeDto>('/outcomes', {
        method: 'POST',
        body: {
          taskId,
          ...(handoffId ? { handoffId } : {}),
          outcome,
          summary,
          ...(failedApproach ? { failedApproach } : {}),
          ...(errorMessage ? { errorMessage } : {}),
          ...(workingSolution ? { workingSolution } : {}),
          ...(lessonsLearned ? { lessonsLearned } : {}),
          suggestMemories: true,
        },
      }),
    onSuccess: (res) => {
      setLastOutcome(res);
      setSummary('');
      setFailedApproach('');
      setErrorMessage('');
      setWorkingSolution('');
      setLessonsLearned('');
      void queryClient.invalidateQueries({ queryKey: ['outcomes', projectId] });
      void queryClient.invalidateQueries({ queryKey: ['memories'] });
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    recordMutation.mutate();
  }

  const activeError =
    projectsQuery.error || tasksQuery.error || outcomesQuery.error || recordMutation.error;

  return (
    <div className="space-y-6">
      <ErrorAlert error={activeError} />
      <form
        onSubmit={handleSubmit}
        className="rounded-xl border border-border bg-surface p-6 shadow-sm space-y-4"
      >
        <h2 className="text-base font-semibold text-ink">Record Task Outcome & Learn</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <select
            aria-label="Project"
            value={projectId}
            onChange={(e) => {
              setProjectId(e.target.value);
              setTaskId('');
            }}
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
            aria-label="Task"
            value={taskId}
            onChange={(e) => setTaskId(e.target.value)}
            required
            className="rounded-lg border border-border px-3 py-2 text-sm"
          >
            <option value="">Select task...</option>
            {(tasksQuery.data ?? []).map((t) => (
              <option key={t.id} value={t.id}>
                {t.title} ({t.status})
              </option>
            ))}
          </select>

          <select
            aria-label="Task outcome"
            value={outcome}
            onChange={(e) => setOutcome(e.target.value as TaskOutcomeType)}
            className="rounded-lg border border-border px-3 py-2 text-sm"
          >
            <option value="success">Success</option>
            <option value="partial">Partial</option>
            <option value="failure">Failure</option>
          </select>
        </div>

        <textarea
          aria-label="Outcome summary"
          rows={2}
          required
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
          placeholder="Summary of what happened..."
          className="w-full rounded-lg border border-border px-3 py-2 text-sm"
        />

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <input
            aria-label="Failed approach"
            value={failedApproach}
            onChange={(e) => setFailedApproach(e.target.value)}
            placeholder="Failed approach (optional)"
            className="rounded-lg border border-border px-3 py-2 text-sm"
          />
          <input
            aria-label="Error message encountered"
            value={errorMessage}
            onChange={(e) => setErrorMessage(e.target.value)}
            placeholder="Error message encountered (optional)"
            className="rounded-lg border border-border px-3 py-2 text-sm"
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <textarea
            aria-label="Working solution"
            rows={2}
            value={workingSolution}
            onChange={(e) => setWorkingSolution(e.target.value)}
            placeholder="Working solution (creates a pending_review memory suggestion)"
            className="rounded-lg border border-border px-3 py-2 text-sm"
          />
          <textarea
            aria-label="Lessons learned"
            rows={2}
            value={lessonsLearned}
            onChange={(e) => setLessonsLearned(e.target.value)}
            placeholder="Lessons learned (creates a pending_review memory suggestion)"
            className="rounded-lg border border-border px-3 py-2 text-sm"
          />
        </div>

        <button
          type="submit"
          disabled={!taskId || recordMutation.isPending}
          className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          {recordMutation.isPending ? 'Saving Outcome...' : 'Record Outcome & Suggest Memories'}
        </button>

        {lastOutcome && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
            Outcome recorded. Suggested {lastOutcome.suggestedMemoryIds.length}{' '}
            <code>pending_review</code> memory item(s).{' '}
            <Link to="/memories" className="font-semibold underline">
              Review in Memory Center
            </Link>
          </div>
        )}
      </form>

      <section className="rounded-xl border border-border bg-surface p-6 shadow-sm space-y-3">
        <h2 className="text-base font-semibold text-ink">Tasks</h2>
        {!projectId ? (
          <p className="text-sm text-muted">Select a project to see its tasks.</p>
        ) : tasksQuery.isLoading ? (
          <p role="status" className="text-sm text-muted">
            Loading tasks...
          </p>
        ) : (tasksQuery.data ?? []).length === 0 ? (
          <p className="text-sm text-muted">
            No tasks yet. Tasks are created when you prepare an{' '}
            <Link to="/handoff" className="font-medium underline">
              AI handoff
            </Link>
            .
          </p>
        ) : (
          <ul className="space-y-2">
            {(tasksQuery.data ?? []).map((task) => (
              <li
                key={task.id}
                className="flex items-center justify-between rounded-lg border border-border bg-canvas p-3 text-xs"
              >
                <span className="text-sm text-ink">{task.title}</span>
                <span className="rounded-full bg-slate-200 px-2 py-0.5 font-medium uppercase text-ink">
                  {task.status.replace('_', ' ')}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-xl border border-border bg-surface p-6 shadow-sm space-y-3">
        <h2 className="text-base font-semibold text-ink">Task History & Recorded Outcomes</h2>
        {!projectId ? (
          <p className="text-sm text-muted">
            Select a project to see its recorded outcomes. No projects yet?{' '}
            <Link to="/projects" className="font-medium underline">
              Create one
            </Link>
            .
          </p>
        ) : outcomesQuery.isLoading ? (
          <p role="status" className="text-sm text-muted">
            Loading recorded outcomes...
          </p>
        ) : (outcomesQuery.data?.outcomes ?? []).length === 0 ? (
          <p className="text-sm text-muted">
            No outcomes recorded for this project yet. Record one above after finishing a handoff
            task so ContextBridge can learn from it.
          </p>
        ) : (
          <div className="space-y-2">
            {(outcomesQuery.data?.outcomes ?? []).map((item) => (
              <div key={item.id} className="rounded-lg border border-border bg-canvas p-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold uppercase text-ink">{item.outcome}</span>
                  <span className="text-muted">{new Date(item.createdAt).toLocaleString()}</span>
                </div>
                <p className="mt-1 text-sm text-ink">{item.summary}</p>
                {item.workingSolution && (
                  <p className="mt-1 text-muted">
                    <strong>Solution:</strong> {item.workingSolution}
                  </p>
                )}
                {item.lessonsLearned && (
                  <p className="mt-0.5 text-muted">
                    <strong>Lesson:</strong> {item.lessonsLearned}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="rounded-xl border border-border bg-surface p-6 shadow-sm space-y-3">
        <h2 className="text-base font-semibold text-ink">Failure Memory</h2>
        <p className="text-xs text-muted">
          Failed approaches and the fixes that were tried. A fix stays <strong>unverified</strong>{' '}
          until you confirm it; it is never treated as a proven solution automatically.
        </p>
        {!projectId ? null : outcomesQuery.isLoading ? (
          <p role="status" className="text-sm text-muted">
            Loading failure records...
          </p>
        ) : (outcomesQuery.data?.failures ?? []).length === 0 ? (
          <p className="text-sm text-muted">
            No failures recorded. When you record an outcome with both a failed approach and an
            error message, it appears here.
          </p>
        ) : (
          <div className="space-y-2">
            {(outcomesQuery.data?.failures ?? []).map((failure) => (
              <div
                key={failure.id}
                data-testid="failure-record"
                className="rounded-lg border border-border bg-canvas p-3 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-ink">Failed: {failure.failedApproach}</span>
                  <span
                    className={`rounded-full px-2 py-0.5 font-medium ${
                      failure.solutionStatus === 'confirmed'
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {failure.solutionStatus === 'confirmed' ? 'fix confirmed' : 'fix unverified'}
                  </span>
                </div>
                <p className="mt-1 text-red-700">
                  <strong>Error:</strong> {failure.errorMessage}
                </p>
                {failure.workingSolution ? (
                  <p className="mt-0.5 text-muted">
                    <strong>Attempted fix:</strong> {failure.workingSolution}
                  </p>
                ) : (
                  <p className="mt-0.5 text-muted">No fix recorded yet.</p>
                )}
                <p className="mt-0.5 text-muted">{new Date(failure.createdAt).toLocaleString()}</p>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
