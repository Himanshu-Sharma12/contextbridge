import { type FormEvent, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ContextPackageDto,
  PaginationMeta,
  ProjectSummary,
  SkillSummaryDto,
  TargetPlatform,
} from '@contextbridge/shared-types';
import { ErrorAlert } from '../../components/ErrorAlert';
import { useActiveProjectId } from '../../lib/active-project';
import { apiRequest } from '../../lib/api-client';

export function ContextStudioPage() {
  const queryClient = useQueryClient();
  const [taskTitle, setTaskTitle] = useState('');
  const [queryText, setQueryText] = useState('');
  const [targetPlatform, setTargetPlatform] = useState<TargetPlatform>('claude_md');
  const [tokenBudget, setTokenBudget] = useState(3000);
  const [selectedSkillSlugs, setSelectedSkillSlugs] = useState<string[]>([]);
  const selectedSkillSet = useMemo(() => new Set(selectedSkillSlugs), [selectedSkillSlugs]);
  const [activePkg, setActivePkg] = useState<ContextPackageDto | null>(null);
  const [editedContext, setEditedContext] = useState('');
  const [editedInstructions, setEditedInstructions] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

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

  const generateMutation = useMutation({
    mutationFn: () =>
      apiRequest<ContextPackageDto>('/context-studio/generate', {
        method: 'POST',
        body: {
          projectId,
          taskTitle,
          queryText,
          targetPlatform,
          tokenBudget,
          ...(selectedSkillSlugs.length > 0 ? { skillSlugs: selectedSkillSlugs } : {}),
        },
      }),
    onSuccess: (pkg) => {
      setActivePkg(pkg);
      setEditedContext(pkg.compiledContext);
      setEditedInstructions(pkg.compiledInstructions);
      setNotice(`Generated context package (Quality Score: ${pkg.qualityScore}/100).`);
      void queryClient.invalidateQueries({ queryKey: ['context-studio'] });
    },
  });

  const saveEditMutation = useMutation({
    mutationFn: () =>
      apiRequest<ContextPackageDto>(`/context-studio/packages/${activePkg!.id}`, {
        method: 'PATCH',
        body: {
          compiledContext: editedContext,
          compiledInstructions: editedInstructions,
        },
      }),
    onSuccess: (updated) => {
      setActivePkg(updated);
      setNotice('Saved your edits to the context package.');
      void queryClient.invalidateQueries({ queryKey: ['context-studio'] });
    },
  });

  function handleGenerate(e: FormEvent) {
    e.preventDefault();
    setNotice(null);
    generateMutation.mutate();
  }

  const activeError =
    projectsQuery.error || skillsQuery.error || generateMutation.error || saveEditMutation.error;

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-border bg-surface p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-ink">Context Studio</h2>
            <p className="mt-0.5 text-xs text-muted">
              Assemble a budgeted, provider-independent context package from your Personal
              Intelligence, approved Coding DNA, Project DNA, and verified memories.
            </p>
          </div>
          <Link to="/personal?tab=coding-dna" className="text-xs font-medium text-accent underline">
            Review Coding DNA preferences
          </Link>
        </div>
      </section>
      <ErrorAlert error={activeError} />
      {notice && (
        <div role="status" className="rounded-lg border border-teal-200 bg-teal-50 px-4 py-2.5 text-sm text-teal-900">
          {notice}
        </div>
      )}

      <form
        onSubmit={handleGenerate}
        className="rounded-xl border border-border bg-surface p-6 shadow-sm space-y-4"
      >
        <h2 className="text-base font-semibold text-ink">Prepare Personalized Task Context</h2>
        {projectsQuery.data && projectsQuery.data.items.length === 0 && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            No projects found yet.{' '}
            <Link to="/projects" className="font-semibold underline">
              Create your first project
            </Link>{' '}
            to assemble context.
          </div>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <select
            aria-label="Project"
            value={projectId}
            onChange={(e) => {
              setProjectId(e.target.value);
              setSelectedSkillSlugs([]);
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
            aria-label="Target AI platform"
            value={targetPlatform}
            onChange={(e) => setTargetPlatform(e.target.value as TargetPlatform)}
            className="rounded-lg border border-border px-3 py-2 text-sm"
          >
            <option value="claude_md">CLAUDE.md</option>
            <option value="agents_md">AGENTS.md</option>
            <option value="cursor_rules">Cursor Rules</option>
            <option value="copilot_instructions">GitHub Copilot Instructions</option>
            <option value="generic_prompt">Generic AI Prompt</option>
          </select>

          <input
            aria-label="Token budget"
            type="number"
            min={400}
            max={16000}
            value={tokenBudget}
            onChange={(e) => {
              const next = Number(e.target.value);
              if (Number.isFinite(next)) {
                setTokenBudget(next);
              }
            }}
            className="rounded-lg border border-border px-3 py-2 text-sm"
          />
        </div>

        <input
          aria-label="Task title"
          value={taskTitle}
          onChange={(e) => setTaskTitle(e.target.value)}
          placeholder="Task title (e.g. Implement rate limiting on auth routes)"
          required
          className="w-full rounded-lg border border-border px-3 py-2 text-sm"
        />

        <textarea
          aria-label="Task details and constraints"
          rows={3}
          required
          value={queryText}
          onChange={(e) => setQueryText(e.target.value)}
          placeholder="Describe the task, goals, and constraints..."
          className="w-full rounded-lg border border-border px-3 py-2 text-sm"
        />

        {skillsQuery.data && skillsQuery.data.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-ink">
                Attach Agent Skills (optional{selectedSkillSlugs.length >= 10 ? ' — max 10 selected' : ''})
              </span>
              <Link to="/skills" className="text-[11px] font-medium text-accent underline">
                Browse all {skillsQuery.data.length} skills
              </Link>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {skillsQuery.data.map((skill) => {
                const selected = selectedSkillSet.has(skill.slug);
                return (
                  <button
                    key={skill.slug}
                    type="button"
                    onClick={() =>
                      setSelectedSkillSlugs((prev) =>
                        selected
                          ? prev.filter((s) => s !== skill.slug)
                          : [...prev, skill.slug].slice(0, 10),
                      )
                    }
                    className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                      selected
                        ? 'border-accent bg-accent text-white'
                        : 'border-border bg-canvas text-ink hover:border-slate-400'
                    }`}
                  >
                    {skill.name}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <button
          type="submit"
          disabled={!projectId || generateMutation.isPending}
          className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          {generateMutation.isPending ? 'Assembling Context...' : 'Generate Context & Instructions'}
        </button>
      </form>

      {activePkg && (
        <div className="space-y-6">
          <section className="rounded-xl border border-border bg-surface p-6 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-ink">
                  Context Quality Score: {activePkg.qualityScore}/100
                </h2>
                <p className="text-xs text-muted">
                  Estimated tokens: ~{activePkg.estimatedTokens} / {activePkg.tokenBudget} budget
                </p>
              </div>
              <Link
                to={`/handoff?projectId=${activePkg.projectId}&packageId=${activePkg.id}`}
                className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white"
              >
                Proceed to AI Handoff
              </Link>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5 text-xs">
              {[
                ['Completeness', activePkg.qualityBreakdown.completeness],
                ['Relevance', activePkg.qualityBreakdown.relevance],
                ['Freshness', activePkg.qualityBreakdown.freshness],
                ['Deduplication', activePkg.qualityBreakdown.deduplication],
                ['Constraints', activePkg.qualityBreakdown.constraintsCoverage],
              ].map(([label, val]) => (
                <div key={String(label)} className="rounded-lg border border-border bg-canvas p-2.5">
                  <div className="text-muted">{label}</div>
                  <div className="mt-0.5 text-sm font-semibold text-ink">{val}%</div>
                </div>
              ))}
            </div>

            <ul className="list-disc space-y-1 pl-5 text-xs text-muted">
              {activePkg.qualityBreakdown.reasoning.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </section>

          <section className="rounded-xl border border-border bg-surface p-6 shadow-sm space-y-3">
            <h3 className="text-sm font-semibold text-ink">Included Sources & Provenance</h3>
            <div className="space-y-2">
              {activePkg.items.map((item) => (
                <div
                  key={item.id}
                  className="flex items-start justify-between gap-3 rounded-lg border border-border bg-canvas p-3 text-xs"
                >
                  <div>
                    <span className="font-semibold text-ink">{item.title}</span>{' '}
                    <span className="text-muted">({item.sourceLabel})</span>
                    <p className="mt-1 text-muted">{item.inclusionReason}</p>
                  </div>
                  <span
                    className={`shrink-0 rounded px-2 py-0.5 font-medium ${
                      item.included
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {item.included ? 'Included' : 'Excluded'}
                  </span>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-xl border border-border bg-surface p-6 shadow-sm space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-ink">
                Review & Edit Compiled Context Before Handoff
              </h3>
              <button
                type="button"
                disabled={saveEditMutation.isPending}
                onClick={() => saveEditMutation.mutate()}
                className="rounded-lg border border-border bg-white px-3 py-1.5 text-xs font-medium text-ink"
              >
                Save Edits
              </button>
            </div>
            <textarea
              aria-label="Compiled context"
              rows={8}
              value={editedContext}
              onChange={(e) => setEditedContext(e.target.value)}
              className="w-full rounded-lg border border-border p-3 text-xs font-mono"
            />
            <textarea
              aria-label="Compiled instructions"
              rows={6}
              value={editedInstructions}
              onChange={(e) => setEditedInstructions(e.target.value)}
              className="w-full rounded-lg border border-border p-3 text-xs font-mono"
            />
          </section>
        </div>
      )}
    </div>
  );
}
