import { type FormEvent, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CrossProjectPatternDto,
  PaginationMeta,
  ProjectDnaSnapshotDto,
  ProjectSummary,
} from '@contextbridge/shared-types';
import { ErrorAlert } from '../../components/ErrorAlert';
import { apiRequest } from '../../lib/api-client';

export function ProjectsDnaPage() {
  const queryClient = useQueryClient();
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [scanMode, setScanMode] = useState<'uploaded_docs' | 'local_readonly' | 'inline_files'>(
    'uploaded_docs',
  );
  const [localPath, setLocalPath] = useState('');
  const [inlinePath, setInlinePath] = useState('README.md');
  const [inlineContent, setInlineContent] = useState('');
  const [decTitle, setDecTitle] = useState('');
  const [decContext, setDecContext] = useState('');
  const [decBody, setDecBody] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const projectsQuery = useQuery({
    queryKey: ['projects'],
    queryFn: () =>
      apiRequest<{ items: ProjectSummary[]; pagination: PaginationMeta }>('/projects?pageSize=50'),
  });

  useEffect(() => {
    const first = projectsQuery.data?.items[0];
    if (first && !selectedProjectId) {
      setSelectedProjectId(first.id);
    }
  }, [projectsQuery.data, selectedProjectId]);

  const dnaQuery = useQuery({
    queryKey: ['project-dna', selectedProjectId],
    enabled: Boolean(selectedProjectId),
    queryFn: () => apiRequest<ProjectDnaSnapshotDto>(`/projects/${selectedProjectId}/dna`),
  });

  const patternsQuery = useQuery({
    queryKey: ['cross-project-patterns'],
    queryFn: () => apiRequest<CrossProjectPatternDto[]>('/cross-project/patterns'),
  });

  const reviewPatternMutation = useMutation({
    mutationFn: (params: { id: string; action: 'approve' | 'reject' }) =>
      apiRequest(`/cross-project/patterns/${params.id}/review`, {
        method: 'POST',
        body: { action: params.action },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['cross-project-patterns'] });
    },
  });

  const createProjectMutation = useMutation({
    mutationFn: () =>
      apiRequest<ProjectSummary>('/projects', {
        method: 'POST',
        body: { name: newName, description: newDesc || undefined },
      }),
    onSuccess: (created) => {
      setNewName('');
      setNewDesc('');
      setSelectedProjectId(created.id);
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
      setStatusMsg(`Project "${created.name}" created.`);
    },
  });

  const analyzeMutation = useMutation({
    mutationFn: () =>
      apiRequest<ProjectDnaSnapshotDto>(`/projects/${selectedProjectId}/dna/analyze`, {
        method: 'POST',
        body:
          scanMode === 'local_readonly'
            ? { mode: 'local_readonly', localPath }
            : scanMode === 'inline_files'
              ? { mode: 'inline_files', files: [{ path: inlinePath, content: inlineContent }] }
              : { mode: 'uploaded_docs' },
      }),
    onSuccess: (snapshot) => {
      queryClient.setQueryData(['project-dna', selectedProjectId], snapshot);
      setStatusMsg(
        `Read-only Project DNA scan completed (${snapshot.latestScan?.filesScanned ?? 0} files).`,
      );
    },
  });

  const createDecisionMutation = useMutation({
    mutationFn: () =>
      apiRequest(`/projects/${selectedProjectId}/dna/decisions`, {
        method: 'POST',
        body: { title: decTitle, context: decContext, decision: decBody, status: 'accepted' },
      }),
    onSuccess: () => {
      setDecTitle('');
      setDecContext('');
      setDecBody('');
      void queryClient.invalidateQueries({ queryKey: ['project-dna', selectedProjectId] });
    },
  });

  function handleCreateProject(e: FormEvent) {
    e.preventDefault();
    setStatusMsg(null);
    createProjectMutation.mutate();
  }

  const dna = dnaQuery.data;
  const activeError =
    projectsQuery.error ||
    dnaQuery.error ||
    patternsQuery.error ||
    createProjectMutation.error ||
    analyzeMutation.error ||
    createDecisionMutation.error ||
    reviewPatternMutation.error;

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-border bg-surface p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-ink">Projects &amp; Project DNA</h2>
            <p className="mt-0.5 text-xs text-muted">
              Scan authorized repositories (read-only, respecting .gitignore and secret exclusions)
              to capture stack, architecture, and decisions.
            </p>
          </div>
          <Link to="/personal?tab=coding-dna" className="text-xs font-medium text-accent underline">
            View Personal Coding DNA
          </Link>
        </div>
      </section>
      <ErrorAlert error={activeError} />
      {projectsQuery.isLoading && (
        <p role="status" className="text-sm text-muted">Loading projects…</p>
      )}
      {statusMsg && (
        <div role="status" className="rounded-lg border border-teal-200 bg-teal-50 px-4 py-2.5 text-sm text-teal-900">
          {statusMsg}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <section className="rounded-xl border border-border bg-surface p-5 shadow-sm space-y-4">
          <h2 className="text-base font-semibold text-ink">Projects</h2>
          <form onSubmit={handleCreateProject} className="space-y-2">
            <input
              aria-label="New project name"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="New project name"
              required
              className="w-full rounded-lg border border-border px-3 py-2 text-sm"
            />
            <input
              aria-label="Project description"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder="Short description (optional)"
              className="w-full rounded-lg border border-border px-3 py-2 text-sm"
            />
            <button
              type="submit"
              disabled={createProjectMutation.isPending}
              className="w-full rounded-lg bg-accent px-3 py-2 text-sm font-medium text-white"
            >
              Create Project
            </button>
          </form>

          <ul className="space-y-1.5">
            {(projectsQuery.data?.items ?? []).map((proj) => (
              <li key={proj.id}>
                <button
                  type="button"
                  onClick={() => setSelectedProjectId(proj.id)}
                  className={`w-full rounded-lg border px-3 py-2 text-left text-sm ${
                    selectedProjectId === proj.id
                      ? 'border-accent bg-teal-50 font-semibold text-ink'
                      : 'border-border bg-canvas text-ink hover:bg-slate-50'
                  }`}
                >
                  <div>{proj.name}</div>
                  <div className="text-[11px] text-muted">
                    {proj.myRole} · {proj.status}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section className="rounded-xl border border-border bg-surface p-6 shadow-sm space-y-5 lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-ink">Read-Only Project DNA Analyzer</h2>
              <p className="text-xs text-muted">
                Inspects uploaded docs, pasted files, or a local directory in strict read-only mode.
              </p>
            </div>
          </div>

          {!selectedProjectId ? (
            <p className="text-sm text-muted">Create or select a project to inspect Project DNA.</p>
          ) : (
            <>
              <div className="rounded-lg border border-border bg-canvas p-4 space-y-3">
                <div className="flex flex-wrap gap-2">
                  {(['uploaded_docs', 'local_readonly', 'inline_files'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setScanMode(m)}
                      className={`rounded-md px-3 py-1.5 text-xs font-medium ${
                        scanMode === m
                          ? 'bg-accent text-white'
                          : 'border border-border bg-white text-ink'
                      }`}
                    >
                      {m === 'uploaded_docs'
                        ? 'Analyze Project Docs'
                        : m === 'local_readonly'
                          ? 'Read-Only Local Directory'
                          : 'Paste File Content'}
                    </button>
                  ))}
                </div>

                {scanMode === 'local_readonly' && (
                  <div className="space-y-2">
                    <input
                      aria-label="Local repository path"
                      value={localPath}
                      onChange={(e) => setLocalPath(e.target.value)}
                      placeholder="/absolute/path/to/repository"
                      className="w-full rounded-lg border border-border bg-white px-3 py-2 text-sm font-mono"
                    />
                    <p className="text-xs text-muted">
                      For safety the folder must be inside a directory the server administrator has
                      authorized with <code>PROJECT_SCAN_ROOTS</code> (comma-separated absolute
                      paths in <code>.env</code>). Local scanning is off until it is set. Files
                      listed in <code>.gitignore</code>, dependency and build folders, and secret
                      files (<code>.env</code>, keys) are never read.
                    </p>
                  </div>
                )}

                {scanMode === 'inline_files' && (
                  <div className="space-y-2">
                    <input
                      aria-label="File path"
                      value={inlinePath}
                      onChange={(e) => setInlinePath(e.target.value)}
                      placeholder="README.md or package.json"
                      className="w-full rounded-lg border border-border bg-white px-3 py-2 text-sm font-mono"
                    />
                    <textarea
                      aria-label="File content"
                      rows={4}
                      value={inlineContent}
                      onChange={(e) => setInlineContent(e.target.value)}
                      placeholder="Paste README.md or package.json content..."
                      className="w-full rounded-lg border border-border bg-white px-3 py-2 text-sm font-mono"
                    />
                  </div>
                )}

                <button
                  type="button"
                  disabled={analyzeMutation.isPending}
                  onClick={() => analyzeMutation.mutate()}
                  className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
                >
                  {analyzeMutation.isPending ? 'Analyzing...' : 'Run Read-Only Analysis'}
                </button>
              </div>

              {dna?.technologyProfile && (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="rounded-lg border border-border p-4 text-xs space-y-1.5">
                    <h3 className="text-sm font-semibold text-ink">Technology Stack</h3>
                    <p>
                      <strong>Languages:</strong>{' '}
                      {dna.technologyProfile.languages.join(', ') || 'None detected'}
                    </p>
                    <p>
                      <strong>Frameworks:</strong>{' '}
                      {dna.technologyProfile.frameworks.join(', ') || 'None detected'}
                    </p>
                    <p>
                      <strong>Databases:</strong>{' '}
                      {dna.technologyProfile.databases.join(', ') || 'None detected'}
                    </p>
                  </div>
                  <div className="rounded-lg border border-border p-4 text-xs space-y-1.5">
                    <h3 className="text-sm font-semibold text-ink">Architecture & Conventions</h3>
                    <p className="text-ink">{dna.architecture?.summary}</p>
                    <p>
                      <strong>Conventions:</strong>{' '}
                      {dna.architecture?.conventions.join('; ') || 'None detected'}
                    </p>
                  </div>
                </div>
              )}

              <div className="space-y-3 border-t border-border pt-4">
                <h3 className="text-sm font-semibold text-ink">Project Decisions</h3>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <input
                    aria-label="Decision title"
                    value={decTitle}
                    onChange={(e) => setDecTitle(e.target.value)}
                    placeholder="Decision title"
                    className="rounded-lg border border-border px-3 py-1.5 text-sm"
                  />
                  <input
                    aria-label="Decision context"
                    value={decContext}
                    onChange={(e) => setDecContext(e.target.value)}
                    placeholder="Context"
                    className="rounded-lg border border-border px-3 py-1.5 text-sm"
                  />
                  <div className="flex gap-2">
                    <input
                      aria-label="Chosen decision"
                      value={decBody}
                      onChange={(e) => setDecBody(e.target.value)}
                      placeholder="Chosen decision"
                      className="flex-1 rounded-lg border border-border px-3 py-1.5 text-sm"
                    />
                    <button
                      type="button"
                      disabled={!decTitle || !decContext || !decBody}
                      onClick={() => createDecisionMutation.mutate()}
                      className="rounded-lg border border-border bg-white px-3 py-1.5 text-xs font-medium text-ink"
                    >
                      Add
                    </button>
                  </div>
                </div>
                <ul className="space-y-2">
                  {(dna?.decisions ?? []).map((dec) => (
                    <li key={dec.id} className="rounded-lg border border-border bg-canvas p-3 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-ink">{dec.title}</span>
                        <span className="rounded bg-emerald-100 px-2 py-0.5 text-emerald-800">
                          {dec.verificationStatus}
                        </span>
                      </div>
                      <p className="mt-1 text-muted">{dec.decision}</p>
                    </li>
                  ))}
                </ul>
              </div>
            </>
          )}
        </section>
      </div>

      <section className="rounded-xl border border-border bg-surface p-6 shadow-sm space-y-3">
        <h2 className="text-base font-semibold text-ink">
          Cross-Project Patterns (Reusable Across Projects)
        </h2>
        <p className="text-xs text-muted">
          Patterns detected across multiple projects. Project-specific decisions are never blindly
          imposed.
        </p>
        {(patternsQuery.data ?? []).length === 0 ? (
          <p className="text-xs text-muted">
            No cross-project patterns detected yet. Analyze 2+ projects and run learning analysis.
          </p>
        ) : (
          <div className="space-y-2">
            {(patternsQuery.data ?? []).map((pat) => (
              <div
                key={pat.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-canvas p-3 text-xs"
              >
                <div>
                  <span className="font-semibold text-ink">{pat.title}</span> ·{' '}
                  <span className="rounded bg-slate-200 px-1.5 py-0.5">{pat.status}</span>
                  <p className="mt-1 text-muted">{pat.description}</p>
                </div>
                {pat.status === 'pending_review' && (
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => reviewPatternMutation.mutate({ id: pat.id, action: 'approve' })}
                      className="rounded bg-emerald-600 px-2.5 py-1 text-white"
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      onClick={() => reviewPatternMutation.mutate({ id: pat.id, action: 'reject' })}
                      className="rounded bg-slate-200 px-2.5 py-1 text-ink"
                    >
                      Reject
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
