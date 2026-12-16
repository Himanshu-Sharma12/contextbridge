import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { WORKFLOW_PHASE_KEYS, type PaginationMeta, type ProjectSummary, type WorkflowGraphDto, type WorkflowNodeDto, type WorkflowStatus, type WorkflowVersionDto } from '@contextbridge/shared-types';
import { ErrorAlert } from '../../components/ErrorAlert';
import { apiRequest } from '../../lib/api-client';
import { BUTTON, BUTTON_QUIET, INPUT, SECTION } from '../working-state/ui';
import { ExportPanel } from './ExportPanel';
import { NodeDetailPanel } from './NodeDetailPanel';
import { RegeneratePanel } from './RegeneratePanel';
import { VersionsPanel } from './VersionsPanel';
import { WorkflowCanvas } from './WorkflowCanvas';
import { KIND_LABEL, STATUS_LABEL, STATUS_STYLE, StatusBadge, VerificationBadge } from './badges';
import { EMPTY_FILTERS, isFiltering, laneOf, visibleNodes, type WorkflowFilters } from './layout';

const STATUSES: WorkflowStatus[] = ['completed', 'in_progress', 'pending', 'blocked', 'needs_verification'];
const PHASE_LABEL = (key: string, nodes: WorkflowNodeDto[]) => nodes.find((n) => n.key === key)?.title ?? key;

function ProgressBar({ graph }: { graph: WorkflowGraphDto }) {
  const p = graph.progress;
  const pct = (n: number) => (p.totalNodes === 0 ? 0 : (n / p.totalNodes) * 100);
  return (
    <div className="space-y-2" aria-label="Overall progress">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-semibold text-ink">
          {p.percentComplete}% complete <span className="font-normal text-muted">({p.completed} of {p.totalNodes} work items)</span>
        </p>
        <p className="text-xs text-muted">
          {p.independentlyVerified} independently verified · {p.testsPassingCompleted} tests passing · {p.manuallyCompleted} manually completed · {p.toolReportedCompleted} tool-reported
        </p>
      </div>
      <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-slate-200" role="img" aria-label={`${p.percentComplete}% complete, ${p.percentIndependentlyVerified}% independently verified`}>
        <div style={{ width: `${pct(p.independentlyVerified)}%`, background: STATUS_STYLE.completed.stroke }} title="Independently verified" />
        <div style={{ width: `${pct(p.completed - p.independentlyVerified)}%`, background: '#a78bfa' }} title="Completed, not independently verified" />
        <div style={{ width: `${pct(p.inProgress)}%`, background: STATUS_STYLE.in_progress.stroke }} title="In progress" />
        <div style={{ width: `${pct(p.needsVerification)}%`, background: STATUS_STYLE.needs_verification.stroke }} title="Needs verification" />
        <div style={{ width: `${pct(p.blocked)}%`, background: STATUS_STYLE.blocked.stroke }} title="Blocked" />
      </div>
      <p className="text-xs text-muted">
        {p.inProgress} in progress · {p.pending} pending · {p.blocked} blocked · {p.needsVerification} need verification. “Complete” includes work marked by a person; “independently verified” needs a scoped, tool-reported, commit-bound passing run on a clean tree.
      </p>
    </div>
  );
}

function AddTaskForm({ projectId, onDone }: { projectId: string; onDone: (key: string) => void }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [objective, setObjective] = useState('');
  const [phaseKey, setPhaseKey] = useState('');
  const create = useMutation({
    mutationFn: () => apiRequest<WorkflowNodeDto>(`/projects/${projectId}/workflow/tasks`, { method: 'POST', body: { title, objective, ...(phaseKey ? { phaseKey } : {}) } }),
    onSuccess: async (node) => {
      setTitle('');
      setObjective('');
      setPhaseKey('');
      setOpen(false);
      await qc.invalidateQueries({ queryKey: ['workflow', projectId] });
      await qc.invalidateQueries({ queryKey: ['working-state', projectId] });
      onDone(node.key);
    },
  });
  if (!open) return <button type="button" className={BUTTON_QUIET} onClick={() => setOpen(true)}>Add task</button>;
  return (
    <form
      className="w-full space-y-2 rounded-lg border border-border bg-canvas p-3"
      aria-label="Add task"
      onSubmit={(e) => {
        e.preventDefault();
        create.mutate();
      }}
    >
      <input aria-label="New task title" className={`${INPUT} w-full`} placeholder="Task title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
      <textarea aria-label="New task objective" className={`${INPUT} w-full`} rows={2} placeholder="Objective" value={objective} onChange={(e) => setObjective(e.target.value)} maxLength={4000} />
      <select aria-label="New task phase" className={INPUT} value={phaseKey} onChange={(e) => setPhaseKey(e.target.value)}>
        <option value="">Phase: automatic</option>
        {WORKFLOW_PHASE_KEYS.map((k) => (
          <option key={k} value={k}>{k.replace('phase:', '')}</option>
        ))}
      </select>
      <ErrorAlert error={create.error} />
      <div className="flex gap-2">
        <button type="submit" className={BUTTON} disabled={title.trim().length < 3 || objective.trim().length < 3 || create.isPending}>Create task</button>
        <button type="button" className={BUTTON_QUIET} onClick={() => setOpen(false)}>Cancel</button>
      </div>
      <p className="text-xs text-muted">The task is stored in your project's working state, the same place Handoff and the AI tools read from.</p>
    </form>
  );
}

function Outline({ nodes, selectedKey, onSelect }: { nodes: WorkflowNodeDto[]; selectedKey: string | null; onSelect: (k: string) => void }) {
  const lanes = [...new Set(nodes.filter((n) => n.kind !== 'phase').map(laneOf))];
  return (
    <div className="space-y-3" data-testid="workflow-outline">
      {lanes.map((lane) => (
        <section key={lane} className="rounded-xl border border-border bg-surface p-3">
          <h3 className="text-sm font-semibold text-ink">{PHASE_LABEL(lane, nodes)}</h3>
          <ul className="mt-1 divide-y divide-border">
            {nodes.filter((n) => n.kind !== 'phase' && laneOf(n) === lane).map((n) => (
              <li key={n.key}>
                <button type="button" onClick={() => onSelect(n.key)} aria-pressed={selectedKey === n.key} className={`flex w-full flex-wrap items-center justify-between gap-2 py-2 text-left text-sm ${selectedKey === n.key ? 'font-semibold' : ''}`}>
                  <span className="min-w-0"><span className="text-xs text-muted">{KIND_LABEL[n.kind]} · </span>{n.title}</span>
                  <span className="flex items-center gap-1"><StatusBadge status={n.status} /><VerificationBadge node={n} /></span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export function WorkflowPage() {
  const [searchParams] = useSearchParams();
  const [projectId, setProjectId] = useState(searchParams.get('projectId') ?? '');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [filters, setFilters] = useState<WorkflowFilters>(EMPTY_FILTERS);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [view, setView] = useState<'graph' | 'outline'>('graph');
  const [viewing, setViewing] = useState<number | null>(null);

  const projectsQuery = useQuery({
    queryKey: ['projects'],
    queryFn: () => apiRequest<{ items: ProjectSummary[]; pagination: PaginationMeta }>('/projects?pageSize=50'),
  });
  useEffect(() => {
    const first = projectsQuery.data?.items[0];
    if (first && !projectId) setProjectId(first.id);
  }, [projectsQuery.data, projectId]);
  useEffect(() => {
    setSelectedKey(null);
    setViewing(null);
    setFilters(EMPTY_FILTERS);
    setCollapsed(new Set());
  }, [projectId]);

  const project = projectsQuery.data?.items.find((p) => p.id === projectId);
  const canEdit = project ? project.myRole !== 'viewer' : false;

  const liveQuery = useQuery({
    queryKey: ['workflow', projectId, 'live'],
    enabled: Boolean(projectId) && viewing === null,
    queryFn: () => apiRequest<WorkflowGraphDto>(`/projects/${projectId}/workflow`),
  });
  const versionQuery = useQuery({
    queryKey: ['workflow', projectId, 'version', viewing],
    enabled: Boolean(projectId) && viewing !== null,
    queryFn: () => apiRequest<WorkflowVersionDto>(`/projects/${projectId}/workflow/versions/${viewing}`),
  });
  const graph: WorkflowGraphDto | undefined = viewing === null ? liveQuery.data : versionQuery.data?.graph;
  const loadError = viewing === null ? liveQuery.error : versionQuery.error;

  const togglePhase = useCallback((key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const nodes = graph?.nodes ?? [];
  const shown = useMemo(() => visibleNodes(nodes, filters, collapsed), [nodes, filters, collapsed]);
  const selectedStillExists = selectedKey !== null && nodes.some((n) => n.key === selectedKey);
  const noProjects = projectsQuery.isSuccess && projectsQuery.data.items.length === 0;
  const modules = graph?.modules ?? [];
  const providers = graph?.providers ?? [];

  return (
    <div className="space-y-6">
      <section className={SECTION}>
        <h2 className="text-base font-semibold text-ink">Project workflow</h2>
        <p className="text-sm text-muted">
          An interactive map of how this project is built, derived only from evidence: the repository analysis, Project DNA, and your working state (tasks, tests, decisions, handoffs).
          ContextBridge never invents architecture or completed work. Detected code starts as <strong>needs verification</strong>; only a scoped, tool-reported passing run tied to the current commit makes something <strong>independently verified</strong> (test files existing is never enough).
        </p>
        <ErrorAlert error={projectsQuery.error} />
        {projectsQuery.isLoading ? (
          <p role="status" className="text-sm text-muted">Loading projects...</p>
        ) : noProjects ? (
          <p className="text-sm text-muted">
            You have no projects yet. <Link to="/projects" className="font-medium underline">Create one</Link> to generate its workflow.
          </p>
        ) : (
          <select aria-label="Project" value={projectId} onChange={(e) => setProjectId(e.target.value)} className={`${INPUT} w-full sm:w-72`}>
            <option value="">Select project...</option>
            {(projectsQuery.data?.items ?? []).map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        )}
      </section>

      {projectId && (
        <>
          <RegeneratePanel projectId={projectId} canEdit={canEdit} hasVersions={(graph?.basis.latestSavedVersion ?? 0) > 0} />

          {viewing !== null && (
            <p role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-violet-200 bg-violet-50 px-3 py-2 text-sm text-violet-900">
              Viewing saved version {viewing} (read-only history).
              <button type="button" className={BUTTON_QUIET} onClick={() => setViewing(null)}>Back to live workflow</button>
            </p>
          )}
          {(liveQuery.isLoading || versionQuery.isLoading) && <p role="status" className="text-sm text-muted">Loading workflow...</p>}
          <ErrorAlert error={loadError} />

          {graph && (
            <>
              <section className={SECTION}>
                <ProgressBar graph={graph} />
                {graph.gaps.length > 0 && (
                  <ul className="space-y-1" aria-label="What is missing">
                    {graph.gaps.map((g) => (
                      <li key={g.code} className={`rounded border px-2 py-1 text-xs ${g.severity === 'warning' ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-border text-muted'}`}>{g.message}</li>
                    ))}
                  </ul>
                )}
              </section>

              {nodes.length > 0 && (
                <section className="space-y-3" aria-label="Workflow">
                  <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filters">
                    <div className="flex flex-wrap gap-1" role="group" aria-label="Filter by status">
                      {STATUSES.map((s) => {
                        const on = filters.statuses.includes(s);
                        return (
                          <button
                            key={s}
                            type="button"
                            aria-pressed={on}
                            className={`rounded-full border px-2.5 py-1 text-xs font-medium ${on ? 'border-accent bg-accent text-white' : 'border-border bg-surface text-ink'}`}
                            onClick={() => setFilters({ ...filters, statuses: on ? filters.statuses.filter((x) => x !== s) : [...filters.statuses, s] })}
                          >
                            {STATUS_LABEL[s]}
                          </button>
                        );
                      })}
                    </div>
                    <select aria-label="Filter by module" className={INPUT} value={filters.module} onChange={(e) => setFilters({ ...filters, module: e.target.value })}>
                      <option value="">All modules</option>
                      {modules.map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                    <select aria-label="Filter by AI provider" className={INPUT} value={filters.provider} onChange={(e) => setFilters({ ...filters, provider: e.target.value })}>
                      <option value="">All AI providers</option>
                      {providers.map((p) => (
                        <option key={p} value={p}>{p}</option>
                      ))}
                    </select>
                    <input aria-label="Search nodes" type="search" className={`${INPUT} w-40`} placeholder="Search..." value={filters.search} onChange={(e) => setFilters({ ...filters, search: e.target.value })} />
                    {isFiltering(filters) && (
                      <button type="button" className={BUTTON_QUIET} onClick={() => setFilters(EMPTY_FILTERS)}>Clear filters</button>
                    )}
                    <div className="ml-auto flex items-center gap-2">
                      <div className="inline-flex overflow-hidden rounded-lg border border-border" role="group" aria-label="View">
                        {(['graph', 'outline'] as const).map((v) => (
                          <button key={v} type="button" aria-pressed={view === v} className={`px-3 py-1.5 text-xs font-medium ${view === v ? 'bg-accent text-white' : 'bg-surface text-ink'}`} onClick={() => setView(v)}>
                            {v === 'graph' ? 'Graph' : 'Outline'}
                          </button>
                        ))}
                      </div>
                      {view === 'graph' && (
                        <button
                          type="button"
                          className={BUTTON_QUIET}
                          onClick={() => setCollapsed(collapsed.size > 0 ? new Set() : new Set(nodes.filter((n) => n.kind === 'phase').map((n) => n.key)))}
                        >
                          {collapsed.size > 0 ? 'Expand all phases' : 'Collapse all phases'}
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="text-xs text-muted" role="status">
                    Showing {shown.filter((n) => n.kind !== 'phase').length} of {nodes.filter((n) => n.kind !== 'phase').length} items. Click a node for details; its dependencies are highlighted.
                  </p>

                  <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
                    <div className="min-w-0">
                      {view === 'graph' ? (
                        <WorkflowCanvas nodes={shown} edges={graph.edges} allNodes={nodes} selectedKey={selectedStillExists ? selectedKey : null} collapsed={collapsed} onSelect={setSelectedKey} onTogglePhase={togglePhase} />
                      ) : (
                        <Outline nodes={shown} selectedKey={selectedKey} onSelect={setSelectedKey} />
                      )}
                      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted" aria-label="Legend">
                        {STATUSES.map((s) => (
                          <span key={s} className="inline-flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: STATUS_STYLE[s].stroke }} />{STATUS_LABEL[s]}</span>
                        ))}
                        <span>Indigo arrows: dependencies · red: blockers · dashed: evidence/links</span>
                      </div>
                    </div>
                    <aside className="rounded-xl border border-border bg-surface p-4 lg:max-h-[75vh] lg:overflow-y-auto" aria-label="Node details">
                      {selectedStillExists && selectedKey ? (
                        <NodeDetailPanel projectId={projectId} nodeKey={selectedKey} allNodes={nodes} readOnly={!canEdit || viewing !== null} onSelect={setSelectedKey} />
                      ) : (
                        <p className="text-sm text-muted">Select a node to see its objectives, dependencies, evidence, tests, AI usage and next actions.</p>
                      )}
                    </aside>
                  </div>
                </section>
              )}

              {canEdit && viewing === null && (
                <section className={SECTION}>
                  <h3 className="text-sm font-semibold text-ink">Add work</h3>
                  <div className="flex flex-wrap gap-2"><AddTaskForm projectId={projectId} onDone={setSelectedKey} /></div>
                </section>
              )}

              <VersionsPanel projectId={projectId} viewing={viewing} onView={setViewing} />
              <ExportPanel projectId={projectId} canEdit={canEdit} version={viewing} />
            </>
          )}
        </>
      )}
    </div>
  );
}
