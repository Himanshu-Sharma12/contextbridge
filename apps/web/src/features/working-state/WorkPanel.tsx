import { type FormEvent, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  ConflictDto,
  FileChangeType,
  TestOutcome,
  WorkItemKind,
  WorkItemStatus,
  WorkingStateViewDto,
  WorkingTaskStatus,
} from '@contextbridge/shared-types';
import { ErrorAlert } from '../../components/ErrorAlert';
import { apiRequest } from '../../lib/api-client';
import { ActorText, BUTTON, BUTTON_QUIET, INPUT, OriginBadge, SECTION, formatTime } from './ui';

const ITEM_GROUPS: Array<{ kind: WorkItemKind; title: string }> = [
  { kind: 'subtask', title: 'Subtasks' },
  { kind: 'blocker', title: 'Blockers' },
  { kind: 'issue', title: 'Unresolved issues' },
  { kind: 'decision', title: 'Decisions' },
  { kind: 'note', title: 'Implementation notes' },
];
const ITEM_STATUSES: WorkItemStatus[] = ['pending', 'in_progress', 'completed', 'blocked', 'dropped'];
const TASK_STATUSES: WorkingTaskStatus[] = ['open', 'in_progress', 'blocked', 'completed', 'failed'];

export function WorkPanel({ projectId, view }: { projectId: string; view: WorkingStateViewDto }) {
  const queryClient = useQueryClient();
  const base = `/projects/${projectId}/working-state`;
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['working-state', projectId] });
    void queryClient.invalidateQueries({ queryKey: ['timeline', projectId] });
    // Handoff staleness is computed by the server against the current state.
    void queryClient.invalidateQueries({ queryKey: ['handoff-packages', projectId] });
  };

  const [taskTitle, setTaskTitle] = useState('');
  const [taskObjective, setTaskObjective] = useState('');
  const [itemKind, setItemKind] = useState<WorkItemKind>('subtask');
  const [itemTitle, setItemTitle] = useState('');
  const [testCommand, setTestCommand] = useState('');
  const [testOutcome, setTestOutcome] = useState<TestOutcome>('passed');
  const [testSummary, setTestSummary] = useState('');
  const [filePath, setFilePath] = useState('');
  const [fileType, setFileType] = useState<FileChangeType>('modified');
  const [conflictNote, setConflictNote] = useState('');

  const createTask = useMutation({
    mutationFn: () => apiRequest(`${base}/tasks`, { method: 'POST', body: { title: taskTitle, objective: taskObjective } }),
    onSuccess: () => {
      setTaskTitle('');
      setTaskObjective('');
      refresh();
    },
  });
  const setActive = useMutation({
    mutationFn: (activeTaskId: string) => apiRequest(base, { method: 'PATCH', body: { activeTaskId } }),
    onSuccess: refresh,
  });
  const setTaskStatus = useMutation({
    mutationFn: (v: { id: string; status: WorkingTaskStatus }) =>
      apiRequest(`${base}/tasks/${v.id}`, { method: 'PATCH', body: { status: v.status } }),
    onSuccess: refresh,
  });
  const addItem = useMutation({
    mutationFn: () =>
      apiRequest(`${base}/items`, { method: 'POST', body: { kind: itemKind, title: itemTitle, origin: 'manual' } }),
    onSuccess: () => {
      setItemTitle('');
      refresh();
    },
  });
  const setItemStatus = useMutation({
    mutationFn: (v: { id: string; status: WorkItemStatus }) =>
      apiRequest(`${base}/items/${v.id}`, { method: 'PATCH', body: { status: v.status } }),
    onSuccess: refresh,
  });
  const addTest = useMutation({
    mutationFn: () =>
      apiRequest(`${base}/test-results`, {
        method: 'POST',
        body: { command: testCommand, outcome: testOutcome, origin: 'manual', ...(testSummary ? { summary: testSummary } : {}) },
      }),
    onSuccess: () => {
      setTestCommand('');
      setTestSummary('');
      refresh();
    },
  });
  const addFile = useMutation({
    mutationFn: () =>
      apiRequest(`${base}/file-changes`, { method: 'POST', body: { files: [{ path: filePath, changeType: fileType }], origin: 'manual' } }),
    onSuccess: () => {
      setFilePath('');
      refresh();
    },
  });
  const resolveConflict = useMutation({
    mutationFn: (v: { id: string; status: 'acknowledged' | 'resolved' | 'dismissed' }) =>
      apiRequest<ConflictDto>(`${base}/conflicts/${v.id}`, {
        method: 'PATCH',
        body: { status: v.status, ...(conflictNote ? { note: conflictNote } : {}) },
      }),
    onSuccess: () => {
      setConflictNote('');
      refresh();
    },
  });

  const error =
    createTask.error || setActive.error || setTaskStatus.error || addItem.error || setItemStatus.error || addTest.error || addFile.error || resolveConflict.error;

  const submit = (fn: () => void) => (e: FormEvent) => {
    e.preventDefault();
    fn();
  };

  return (
    <section className={SECTION} aria-labelledby="ws-work-heading">
      <h2 id="ws-work-heading" className="text-base font-semibold text-ink">
        Tasks, progress and verification
      </h2>
      <ErrorAlert error={error} />

      {/* Conflicts first: they need a human decision. */}
      {view.openConflicts.length > 0 && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 space-y-2" role="region" aria-label="File conflicts">
          <h3 className="text-sm font-semibold text-red-800">File conflicts need your review</h3>
          <p className="text-xs text-red-800">
            Two tools (or a tool and the working tree) changed the same file. ContextBridge did <strong>not</strong> merge or overwrite anything; you decide.
          </p>
          <input value={conflictNote} onChange={(e) => setConflictNote(e.target.value)} placeholder="Optional note about your decision" aria-label="Conflict note" className={`${INPUT} w-full`} />
          <ul className="space-y-2">
            {view.openConflicts.map((c) => (
              <li key={c.id} className="rounded-lg border border-red-200 bg-white p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-ink">{c.filePath}</span>
                  <span className="uppercase text-red-800">
                    {c.severity} · {c.kind.replace('_', ' ')} · {c.status}
                  </span>
                </div>
                <p className="mt-1 text-muted">{c.summary}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {c.status === 'open' && (
                    <button type="button" className={BUTTON_QUIET} onClick={() => resolveConflict.mutate({ id: c.id, status: 'acknowledged' })}>
                      Acknowledge
                    </button>
                  )}
                  <button type="button" className={BUTTON_QUIET} onClick={() => resolveConflict.mutate({ id: c.id, status: 'resolved' })}>
                    I resolved it
                  </button>
                  <button type="button" className={BUTTON_QUIET} onClick={() => resolveConflict.mutate({ id: c.id, status: 'dismissed' })}>
                    Dismiss
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Tasks */}
      <div className="rounded-lg border border-border bg-canvas p-4 space-y-3">
        <h3 className="text-sm font-semibold text-ink">Active task</h3>
        {view.tasks.length === 0 ? (
          <p className="text-xs text-muted">No tasks yet. Create one below; handoffs are built around the active task.</p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <select aria-label="Active task" value={view.activeTask?.id ?? ''} onChange={(e) => e.target.value && setActive.mutate(e.target.value)} className={INPUT}>
              <option value="">Select active task...</option>
              {view.tasks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title} ({t.status.replace('_', ' ')})
                </option>
              ))}
            </select>
            {view.activeTask && (
              <select aria-label="Task status" value={view.activeTask.status} onChange={(e) => setTaskStatus.mutate({ id: view.activeTask!.id, status: e.target.value as WorkingTaskStatus })} className={INPUT}>
                {TASK_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s.replace('_', ' ')}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}
        {view.activeTask && <p className="text-xs text-muted">{view.activeTask.objective}</p>}
        <form onSubmit={submit(() => createTask.mutate())} className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_2fr_auto]">
          <input value={taskTitle} onChange={(e) => setTaskTitle(e.target.value)} placeholder="New task title" aria-label="New task title" minLength={3} required className={INPUT} />
          <input value={taskObjective} onChange={(e) => setTaskObjective(e.target.value)} placeholder="Objective" aria-label="New task objective" minLength={3} required className={INPUT} />
          <button type="submit" disabled={createTask.isPending} className={BUTTON}>
            Create task
          </button>
        </form>
      </div>

      {/* Items */}
      <div className="space-y-3">
        {view.items.length === 0 ? (
          <p className="text-sm text-muted">
            No subtasks, blockers or notes recorded. Add them below, or let a configured tool report them (they will be labelled <OriginBadge origin="automatic" />).
          </p>
        ) : (
          ITEM_GROUPS.map((group) => {
            const rows = view.items.filter((i) => i.kind === group.kind);
            if (rows.length === 0) return null;
            return (
              <div key={group.kind}>
                <h3 className="text-sm font-semibold text-ink">{group.title}</h3>
                <ul className="mt-1 space-y-1.5">
                  {rows.map((item) => (
                    <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-canvas px-3 py-2 text-sm">
                      <span className="flex min-w-0 items-center gap-2">
                        <OriginBadge origin={item.origin} />
                        <span className={item.status === 'completed' ? 'text-muted line-through' : 'text-ink'}>{item.title}</span>
                        <ActorText actor={item.actor} />
                      </span>
                      <select aria-label={`Status of ${item.title}`} value={item.status} onChange={(e) => setItemStatus.mutate({ id: item.id, status: e.target.value as WorkItemStatus })} className={`${INPUT} py-1 text-xs`}>
                        {ITEM_STATUSES.map((s) => (
                          <option key={s} value={s}>
                            {s.replace('_', ' ')}
                          </option>
                        ))}
                      </select>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })
        )}
        <form onSubmit={submit(() => addItem.mutate())} className="flex flex-wrap gap-2">
          <select aria-label="Item type" value={itemKind} onChange={(e) => setItemKind(e.target.value as WorkItemKind)} className={INPUT}>
            {ITEM_GROUPS.map((g) => (
              <option key={g.kind} value={g.kind}>
                {g.kind}
              </option>
            ))}
          </select>
          <input value={itemTitle} onChange={(e) => setItemTitle(e.target.value)} placeholder="Add a subtask, blocker, decision or note" aria-label="Item title" minLength={2} required className={`${INPUT} min-w-0 flex-1`} />
          <button type="submit" disabled={addItem.isPending} className={BUTTON}>
            Add
          </button>
        </form>
      </div>

      {/* Tests */}
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-ink">Tests and verification (as reported)</h3>
        <p className="text-xs text-muted">ContextBridge never runs tests. These are results a person or tool reported.</p>
        {view.recentTests.length === 0 ? (
          <p className="text-sm text-muted">No results recorded, so ContextBridge cannot say whether this work was verified.</p>
        ) : (
          <ul className="space-y-1.5">
            {view.recentTests.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-canvas px-3 py-2 text-xs">
                <OriginBadge origin={t.origin} />
                <code className="text-ink">{t.command}</code>
                <strong className={t.outcome === 'passed' ? 'text-emerald-800' : t.outcome === 'skipped' ? 'text-muted' : 'text-red-700'}>{t.outcome}</strong>
                {t.total !== null && <span className="text-muted">{t.passed ?? '?'} / {t.total}</span>}
                <ActorText actor={t.actor} />
                <span className="ml-auto text-muted">{formatTime(t.recordedAt)}</span>
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={submit(() => addTest.mutate())} className="flex flex-wrap gap-2">
          <input value={testCommand} onChange={(e) => setTestCommand(e.target.value)} placeholder="Command, e.g. pnpm test" aria-label="Test command" required className={`${INPUT} min-w-0 flex-1 font-mono`} />
          <select aria-label="Test outcome" value={testOutcome} onChange={(e) => setTestOutcome(e.target.value as TestOutcome)} className={INPUT}>
            {(['passed', 'failed', 'error', 'skipped'] as TestOutcome[]).map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
          <input value={testSummary} onChange={(e) => setTestSummary(e.target.value)} placeholder="Summary (optional)" aria-label="Test summary" className={`${INPUT} min-w-0 flex-1`} />
          <button type="submit" disabled={addTest.isPending} className={BUTTON}>
            Record result
          </button>
        </form>
      </div>

      {/* Files */}
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-ink">Recently changed files</h3>
        {view.recentFileChanges.length === 0 ? (
          <p className="text-sm text-muted">No file changes recorded. Link a repository and refresh, or let a tool report them.</p>
        ) : (
          <ul className="space-y-1">
            {view.recentFileChanges.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center gap-2 text-xs">
                <OriginBadge origin={f.origin} />
                <code className="text-ink">{f.path}</code>
                <span className="text-muted">{f.changeType}</span>
                <ActorText actor={f.actor} />
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={submit(() => addFile.mutate())} className="flex flex-wrap gap-2">
          <input value={filePath} onChange={(e) => setFilePath(e.target.value)} placeholder="path/to/file.ts" aria-label="Changed file path" required className={`${INPUT} min-w-0 flex-1 font-mono`} />
          <select aria-label="Change type" value={fileType} onChange={(e) => setFileType(e.target.value as FileChangeType)} className={INPUT}>
            {(['added', 'modified', 'deleted', 'renamed'] as FileChangeType[]).map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <button type="submit" disabled={addFile.isPending} className={BUTTON_QUIET}>
            Record file change
          </button>
        </form>
      </div>
    </section>
  );
}
