import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { PaginationMeta, ProjectSummary, WorkingStateViewDto } from '@contextbridge/shared-types';
import { ErrorAlert } from '../../components/ErrorAlert';
import { apiRequest } from '../../lib/api-client';
import { HandoffPanel } from './HandoffPanel';
import { StatePanel } from './StatePanel';
import { TimelinePanel } from './TimelinePanel';
import { WorkPanel } from './WorkPanel';
import { INPUT, SECTION } from './ui';

export function WorkingStatePage() {
  const [searchParams] = useSearchParams();
  const [projectId, setProjectId] = useState(searchParams.get('projectId') ?? '');

  const projectsQuery = useQuery({
    queryKey: ['projects'],
    queryFn: () => apiRequest<{ items: ProjectSummary[]; pagination: PaginationMeta }>('/projects?pageSize=50'),
  });

  useEffect(() => {
    const first = projectsQuery.data?.items[0];
    if (first && !projectId) setProjectId(first.id);
  }, [projectsQuery.data, projectId]);

  const stateQuery = useQuery({
    queryKey: ['working-state', projectId],
    enabled: Boolean(projectId),
    queryFn: () => apiRequest<WorkingStateViewDto>(`/projects/${projectId}/working-state`),
  });

  const noProjects = projectsQuery.isSuccess && projectsQuery.data.items.length === 0;

  return (
    <div className="space-y-6">
      <section className={SECTION}>
        <h2 className="text-base font-semibold text-ink">Project working state and AI handoff</h2>
        <p className="text-sm text-muted">
          Keep track of what is happening right now, then hand the work to Claude Code, Codex, Gemini, Antigravity or any other tool without
          explaining it all again. Every piece of information is labelled <strong>auto</strong> (captured by a tool or read from the repository),{' '}
          <strong>manual</strong> (entered by you) or <strong>inferred</strong> (a guess to verify).
        </p>
        <ErrorAlert error={projectsQuery.error} />
        {projectsQuery.isLoading ? (
          <p role="status" className="text-sm text-muted">Loading projects...</p>
        ) : noProjects ? (
          <p className="text-sm text-muted">
            You have no projects yet.{' '}
            <Link to="/projects" className="font-medium underline">
              Create one
            </Link>{' '}
            to start tracking its working state.
          </p>
        ) : (
          <select aria-label="Project" value={projectId} onChange={(e) => setProjectId(e.target.value)} className={`${INPUT} w-full sm:w-72`}>
            <option value="">Select project...</option>
            {(projectsQuery.data?.items ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        )}
      </section>

      {projectId && stateQuery.isLoading && (
        <p role="status" className="text-sm text-muted">Loading working state...</p>
      )}
      {projectId && stateQuery.isError && <ErrorAlert error={stateQuery.error} />}

      {projectId && stateQuery.data && (
        <>
          <StatePanel projectId={projectId} view={stateQuery.data} />
          <WorkPanel projectId={projectId} view={stateQuery.data} />
          <HandoffPanel projectId={projectId} view={stateQuery.data} />
          <TimelinePanel projectId={projectId} />
        </>
      )}
    </div>
  );
}
