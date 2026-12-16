import { type FormEvent, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  PaginationMeta,
  ProjectSummary,
  SkillDetailDto,
  SkillDiagnosticResultDto,
  SkillRecommendationDto,
  SkillSummaryDto,
} from '@contextbridge/shared-types';
import { ErrorAlert } from '../../components/ErrorAlert';
import { useActiveProjectId } from '../../lib/active-project';
import { apiRequest } from '../../lib/api-client';

const SOURCE_LABELS: Record<string, string> = {
  project: 'Project (.agents/skills)',
  workspace: 'Workspace (.agents/skills)',
  gemini_global: 'Global (~/.gemini/config/skills)',
  agents_global: 'Global (~/.agents/skills)',
};

export function SkillsPage() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [taskQuery, setTaskQuery] = useState('');
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [activeRef, setActiveRef] = useState<string>('SKILL.md');
  const [copiedSlug, setCopiedSlug] = useState<string | null>(null);
  const [reactScope, setReactScope] = useState<'changed' | 'full'>('full');
  const [diagnosticResult, setDiagnosticResult] = useState<SkillDiagnosticResultDto | null>(null);

  const projectsQuery = useQuery({
    queryKey: ['projects'],
    queryFn: () =>
      apiRequest<{ items: ProjectSummary[]; pagination: PaginationMeta }>('/projects?pageSize=50'),
  });
  const [projectId, setProjectId] = useActiveProjectId(projectsQuery.data?.items);

  const skillsQuery = useQuery({
    queryKey: ['skills', projectId],
    queryFn: () =>
      apiRequest<SkillSummaryDto[]>(
        projectId ? `/skills?projectId=${encodeURIComponent(projectId)}` : '/skills',
      ),
  });

  useEffect(() => {
    const firstSkill = skillsQuery.data?.[0];
    if (firstSkill && !selectedSlug) {
      setSelectedSlug(firstSkill.slug);
    }
  }, [skillsQuery.data, selectedSlug]);

  const detailQuery = useQuery({
    queryKey: ['skills', 'detail', selectedSlug, projectId],
    enabled: Boolean(selectedSlug),
    queryFn: () =>
      apiRequest<SkillDetailDto>(
        `/skills/${encodeURIComponent(selectedSlug!)}${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}`,
      ),
  });

  const recommendMutation = useMutation({
    mutationFn: () =>
      apiRequest<SkillRecommendationDto[]>('/skills/recommend', {
        method: 'POST',
        body: {
          query: taskQuery,
          ...(projectId ? { projectId } : {}),
          limit: 5,
        },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['skills'] });
    },
  });

  const runCheckMutation = useMutation({
    mutationFn: (slug: string) =>
      apiRequest<SkillDiagnosticResultDto>(`/skills/${encodeURIComponent(slug)}/run`, {
        method: 'POST',
        body: {
          projectId,
          scope: reactScope,
        },
      }),
    onSuccess: (res) => {
      setDiagnosticResult(res);
      void queryClient.invalidateQueries({ queryKey: ['skills'] });
    },
  });

  function handleRecommend(e: FormEvent) {
    e.preventDefault();
    if (taskQuery.trim().length < 2) return;
    recommendMutation.mutate();
  }

  async function handleCopySkill(detail: SkillDetailDto) {
    try {
      await navigator.clipboard.writeText(detail.content);
      setCopiedSlug(detail.slug);
      setTimeout(() => setCopiedSlug(null), 2000);
    } catch {
      setCopiedSlug(null);
    }
  }

  const filteredSkills = (skillsQuery.data ?? []).filter((s) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      s.name.toLowerCase().includes(q) ||
      s.slug.toLowerCase().includes(q) ||
      s.description.toLowerCase().includes(q)
    );
  });

  const activeError =
    projectsQuery.error ||
    skillsQuery.error ||
    detailQuery.error ||
    recommendMutation.error ||
    runCheckMutation.error;

  const detail = detailQuery.data;

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-border bg-surface p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-ink">Agent Skills &amp; Playbooks</h2>
            <p className="mt-0.5 text-xs text-muted">
              Installed <code>SKILL.md</code> playbooks discovered from your global, workspace, and
              project skill roots. Attach them in Context Studio, query them via MCP, or run
              supported codebase checks.
            </p>
          </div>
          <div className="min-w-[220px]">
            <label htmlFor="skills-project-select" className="block text-[11px] font-medium text-muted">
              Active Project
            </label>
            <select
              id="skills-project-select"
              value={projectId}
              onChange={(e) => {
                setProjectId(e.target.value);
                setSelectedSlug(null);
                setDiagnosticResult(null);
              }}
              className="mt-1 w-full rounded-lg border border-border bg-canvas px-3 py-1.5 text-xs text-ink"
            >
              <option value="">Global skills only</option>
              {(projectsQuery.data?.items ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      <ErrorAlert error={activeError} />

      <section className="rounded-xl border border-border bg-surface p-5 shadow-sm space-y-3">
        <form onSubmit={handleRecommend} className="flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[240px]">
            <label htmlFor="skills-task-query" className="block text-xs font-medium text-ink">
              Recommend Skills for a Task
            </label>
            <input
              id="skills-task-query"
              type="text"
              value={taskQuery}
              onChange={(e) => setTaskQuery(e.target.value)}
              placeholder="e.g. audit React UI accessibility, refactor auth module, review PR..."
              className="mt-1 w-full rounded-lg border border-border bg-canvas px-3 py-2 text-sm text-ink"
            />
          </div>
          <button
            type="submit"
            disabled={recommendMutation.isPending || taskQuery.trim().length < 2}
            className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            {recommendMutation.isPending ? 'Matching...' : 'Match Skills'}
          </button>
        </form>

        {recommendMutation.data && (
          <div className="space-y-2 pt-2">
            <div className="text-xs font-medium text-muted">
              Top matches ({recommendMutation.data.length}):
            </div>
            {recommendMutation.data.length === 0 ? (
              <p className="text-xs text-muted">No strong skill matches for that query.</p>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {recommendMutation.data.map((rec) => (
                  <button
                    key={rec.slug}
                    type="button"
                    onClick={() => {
                      setSelectedSlug(rec.slug);
                      setActiveRef('SKILL.md');
                      setDiagnosticResult(null);
                    }}
                    className="rounded-lg border border-border bg-canvas p-3 text-left transition hover:border-accent"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-ink">{rec.name}</span>
                      <span className="rounded bg-accent/10 px-1.5 py-0.5 text-[10px] font-medium text-accent">
                        Score {rec.score}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-muted">{rec.matchReason}</p>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
        <section className="rounded-xl border border-border bg-surface p-4 shadow-sm space-y-3">
          <input
            type="search"
            aria-label="Filter installed skills"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter installed skills..."
            className="w-full rounded-lg border border-border bg-canvas px-3 py-1.5 text-xs text-ink"
          />

          {skillsQuery.isLoading ? (
            <p className="text-xs text-muted">Scanning installed skills...</p>
          ) : filteredSkills.length === 0 ? (
            <p className="text-xs text-muted">No skills found matching filter.</p>
          ) : (
            <div className="space-y-1.5 max-h-[600px] overflow-y-auto pr-1">
              {filteredSkills.map((skill) => {
                const active = skill.slug === selectedSlug;
                return (
                  <button
                    key={skill.slug}
                    type="button"
                    onClick={() => {
                      setSelectedSlug(skill.slug);
                      setActiveRef('SKILL.md');
                      setDiagnosticResult(null);
                    }}
                    className={`w-full rounded-lg border p-3 text-left transition ${
                      active
                        ? 'border-accent bg-accent/5'
                        : 'border-border bg-canvas hover:border-slate-400'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-ink">{skill.name}</span>
                      {skill.executable && (
                        <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800">
                          Runnable
                        </span>
                      )}
                    </div>
                    <p className="mt-1 line-clamp-2 text-[11px] text-muted">{skill.description}</p>
                    <div className="mt-2 flex items-center justify-between text-[10px] text-muted">
                      <span>{SOURCE_LABELS[skill.source] ?? skill.source}</span>
                      <span>{skill.lineCount}L</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-border bg-surface p-5 shadow-sm space-y-4">
          {!detail ? (
            <p className="text-xs text-muted">Select a skill on the left to inspect its playbook.</p>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-semibold text-ink">{detail.name}</h3>
                    {detail.license && (
                      <span className="rounded border border-border bg-canvas px-2 py-0.5 text-[10px] text-muted">
                        {detail.license}
                      </span>
                    )}
                    <span className="rounded border border-border bg-canvas px-2 py-0.5 text-[10px] text-muted">
                      {SOURCE_LABELS[detail.source] ?? detail.source}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-muted">{detail.description}</p>
                  <p className="mt-1 font-mono text-[11px] text-muted break-all">{detail.path}</p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleCopySkill(detail)}
                    className="rounded-lg border border-border bg-canvas px-3 py-1.5 text-xs font-medium text-ink hover:border-accent"
                  >
                    {copiedSlug === detail.slug ? 'Copied!' : 'Copy SKILL.md'}
                  </button>
                  {detail.executable && !projectId && (
                    <span className="text-[11px] text-muted">
                      Select a project above to run this check.
                    </span>
                  )}
                  {detail.executable && projectId && (
                    <>
                      {detail.slug === 'react-doctor' && (
                        <select
                          aria-label="React Doctor scan scope"
                          value={reactScope}
                          onChange={(e) => setReactScope(e.target.value as 'changed' | 'full')}
                          className="rounded-lg border border-border bg-canvas px-2 py-1.5 text-xs text-ink"
                        >
                          <option value="full">Full codebase</option>
                          <option value="changed">Changed files</option>
                        </select>
                      )}
                      <button
                        type="button"
                        disabled={runCheckMutation.isPending}
                        onClick={() => runCheckMutation.mutate(detail.slug)}
                        className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                      >
                        {runCheckMutation.isPending ? 'Running Check...' : 'Run on Project'}
                      </button>
                    </>
                  )}
                </div>
              </div>

              {diagnosticResult && diagnosticResult.skillSlug === detail.slug && (
                <div className="rounded-lg border border-border bg-canvas p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                        <span>{diagnosticResult.summary}</span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                            diagnosticResult.ok
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-red-100 text-red-700'
                          }`}
                        >
                          {diagnosticResult.ok ? 'Passed' : 'Attention'}
                        </span>
                      </div>
                      <div className="text-[11px] text-muted">
                        Target: <code>{diagnosticResult.targetPath}</code>
                      </div>
                    </div>
                    {diagnosticResult.score !== null && (
                      <span className="rounded-lg bg-accent/10 px-2.5 py-1 text-xs font-semibold text-accent">
                        Score: {diagnosticResult.score}/100
                      </span>
                    )}
                  </div>

                  {diagnosticResult.findings.length > 0 && (
                    <ul className="space-y-1.5 max-h-56 overflow-y-auto text-xs">
                      {diagnosticResult.findings.map((f) => (
                        <li
                          key={`${f.severity}-${f.file ?? 'root'}-${f.line ?? 0}-${f.message}`}
                          className="rounded border border-border bg-surface px-2.5 py-1.5"
                        >
                          <span
                            className={`mr-2 font-semibold uppercase ${
                              f.severity === 'error'
                                ? 'text-red-600'
                                : f.severity === 'warning'
                                  ? 'text-amber-600'
                                  : 'text-sky-600'
                            }`}
                          >
                            {f.severity}
                          </span>
                          {f.file && <code className="mr-1.5 text-ink">{f.file}</code>}
                          <span className="text-muted">{f.message}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {detail.references.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setActiveRef('SKILL.md')}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                      activeRef === 'SKILL.md'
                        ? 'bg-accent text-white'
                        : 'border border-border bg-canvas text-ink'
                    }`}
                  >
                    SKILL.md
                  </button>
                  {detail.references.map((ref) => (
                    <button
                      key={ref.name}
                      type="button"
                      onClick={() => setActiveRef(ref.name)}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                        activeRef === ref.name
                          ? 'bg-accent text-white'
                          : 'border border-border bg-canvas text-ink'
                      }`}
                    >
                      {ref.name}
                    </button>
                  ))}
                </div>
              )}

              <pre className="max-h-[540px] overflow-auto rounded-lg border border-border bg-canvas p-4 font-mono text-xs leading-relaxed text-ink whitespace-pre-wrap">
                {activeRef === 'SKILL.md'
                  ? detail.content
                  : detail.references.find((r) => r.name === activeRef)?.content ?? ''}
              </pre>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
