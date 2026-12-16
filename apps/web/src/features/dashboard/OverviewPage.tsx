import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { HealthLive, HealthReady, OverviewDashboardDto } from '@contextbridge/shared-types';
import { apiRequest } from '../../lib/api-client';
import { useAuth } from '../auth/AuthContext';

export function OverviewPage() {
  const { user } = useAuth();

  const liveQuery = useQuery({
    queryKey: ['health', 'live'],
    queryFn: () => apiRequest<HealthLive>('/health/live'),
    refetchInterval: 30_000,
  });

  const readyQuery = useQuery({
    queryKey: ['health', 'ready'],
    queryFn: () => apiRequest<HealthReady>('/health/ready'),
    refetchInterval: 30_000,
  });

  const overviewQuery = useQuery({
    queryKey: ['overview'],
    queryFn: () => apiRequest<OverviewDashboardDto>('/overview'),
  });

  function handleRefreshHealth() {
    void liveQuery.refetch();
    void readyQuery.refetch();
    void overviewQuery.refetch();
  }

  const ov = overviewQuery.data;

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-border bg-surface p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-ink">Authenticated Session</h2>
            <p className="mt-1 text-sm text-muted">
              Welcome back, {user?.displayName || user?.email}. ContextBridge connects your profile,
              project DNA, verified memories, and AI handoffs.
            </p>
          </div>
          <Link
            to="/context-studio"
            className="rounded-lg bg-accent px-3.5 py-2 text-sm font-medium text-white hover:opacity-95"
          >
            Open Context Studio
          </Link>
        </div>

        <dl className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-5">
          <div className="rounded-lg border border-border bg-canvas p-3">
            <dt className="text-xs font-medium text-muted">Profile</dt>
            <dd className="mt-1 text-sm font-semibold tabular-nums text-ink">
              {ov ? (ov.profileConfigured ? 'Configured' : 'Needs setup') : '—'}
            </dd>
          </div>
          <div className="rounded-lg border border-border bg-canvas p-3">
            <dt className="text-xs font-medium text-muted">Projects</dt>
            <dd className="mt-1 text-sm font-semibold tabular-nums text-ink">{ov?.projectsCount ?? '—'}</dd>
          </div>
          <div className="rounded-lg border border-border bg-canvas p-3">
            <dt className="text-xs font-medium text-muted">Memories</dt>
            <dd className="mt-1 text-sm font-semibold tabular-nums text-ink">
              {ov ? `${ov.memoriesCount} (${ov.pendingReviewMemoriesCount} pending)` : '—'}
            </dd>
          </div>
          <div className="rounded-lg border border-border bg-canvas p-3">
            <dt className="text-xs font-medium text-muted">AI Handoffs</dt>
            <dd className="mt-1 text-sm font-semibold tabular-nums text-ink">{ov?.handoffsCount ?? '—'}</dd>
          </div>
          <div className="rounded-lg border border-border bg-canvas p-3">
            <dt className="text-xs font-medium text-muted">Outcomes</dt>
            <dd className="mt-1 text-sm font-semibold tabular-nums text-ink">{ov?.outcomesCount ?? '—'}</dd>
          </div>
        </dl>
        {ov && ov.projectsCount === 0 && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-canvas px-4 py-3 text-xs">
            <p className="text-ink">
              No projects yet. Create or scan a repository in Projects &amp; Project DNA to populate your workspace.
            </p>
            <Link to="/projects" className="font-medium text-accent underline">
              Add your first project
            </Link>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-border bg-surface p-6 shadow-sm">
        <h2 className="text-base font-semibold text-ink">End-to-End Intelligence Workflow</h2>
        <p className="mt-1 text-sm text-muted">
          Follow these connected stages to build personalized project context and learn from outcomes.
        </p>
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {[
            {
              step: '1. Personal Intelligence & Coding DNA',
              desc: 'Set skills, coding style, instructions, and review Coding DNA patterns with evidence.',
              to: '/personal',
            },
            {
              step: '2. Projects & Project DNA',
              desc: 'Create a project and run read-only analysis to extract stack & conventions.',
              to: '/projects',
            },
            {
              step: '3. Memory Center & Docs',
              desc: 'Import docs, approve candidate memories, and retrieve relevant knowledge.',
              to: '/memories',
            },
            {
              step: '4. Context Studio',
              desc: 'Assemble scored task context and instructions with full provenance.',
              to: '/context-studio',
            },
            {
              step: '5. Working State & AI Handoff',
              desc: 'Track live implementation state, prepare versioned handoffs, or dispatch to a provider.',
              to: '/working-state',
            },
            {
              step: '6. Project Workflow',
              desc: 'Inspect the interactive dependency graph, verification status, and exportable reports.',
              to: '/workflow',
            },
            {
              step: '7. AI Usage & Efficiency',
              desc: 'Monitor exact vs. estimated tokens, historical costs, budgets, and model efficiency.',
              to: '/ai-usage',
            },
            {
              step: '8. Outcomes & Learning',
              desc: 'Record solutions, failures, and review suggested memory updates.',
              to: '/outcomes',
            },
          ].map((card) => (
            <Link
              key={card.to}
              to={card.to}
              className="rounded-lg border border-border bg-canvas p-4 transition hover:border-accent"
            >
              <p className="text-sm font-semibold text-ink">{card.step}</p>
              <p className="mt-1 text-xs text-muted">{card.desc}</p>
            </Link>
          ))}
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-border bg-surface p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-ink">API & Database Health</h2>
              <p className="mt-1 text-sm text-muted">
                Live status from <code className="text-xs">/api/v1/health/live</code> and{' '}
                <code className="text-xs">/api/v1/health/ready</code>.
              </p>
            </div>
            <button
              type="button"
              onClick={handleRefreshHealth}
              className="rounded-lg border border-border bg-white px-3 py-1.5 text-sm font-medium text-ink hover:bg-slate-50"
            >
              Refresh status
            </button>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="rounded-lg border border-border p-4">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-ink">API Liveness</span>
                {liveQuery.isLoading ? (
                  <span className="text-xs text-muted">Checking...</span>
                ) : liveQuery.isError ? (
                  <span className="rounded-full bg-red-100 px-2.5 py-0.5 text-xs font-medium text-red-800">
                    unreachable
                  </span>
                ) : (
                  <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
                    {liveQuery.data?.status ?? 'ok'}
                  </span>
                )}
              </div>
              <p className="mt-2 text-xs text-muted">
                Service: {liveQuery.data?.service ?? 'contextbridge-api'}
              </p>
            </div>

            <div className="rounded-lg border border-border p-4">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-ink">Database & pgvector</span>
                {readyQuery.isLoading ? (
                  <span className="text-xs text-muted">Checking...</span>
                ) : readyQuery.isError ? (
                  <span className="rounded-full bg-red-100 px-2.5 py-0.5 text-xs font-medium text-red-800">
                    not ready
                  </span>
                ) : (
                  <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
                    {readyQuery.data?.status ?? 'ready'}
                  </span>
                )}
              </div>
              <p className="mt-2 text-xs text-muted">
                PostgreSQL: {readyQuery.data?.database ?? '—'} · pgvector:{' '}
                {readyQuery.data?.pgvector ?? '—'}
              </p>
            </div>
          </div>
        </section>

        <section className="rounded-xl border border-border bg-surface p-6 shadow-sm">
          <h2 className="text-base font-semibold text-ink">Recent Activity</h2>
          <p className="mt-1 text-sm text-muted">Audited actions from your account.</p>
          {ov && ov.recentActivity.length > 0 ? (
            <ul className="mt-3 divide-y divide-border text-xs">
              {ov.recentActivity.slice(0, 6).map((act) => (
                <li key={act.id} className="flex items-center justify-between py-2">
                  <span className="font-medium text-ink">{act.action}</span>
                  <span className="text-muted">
                    {act.outcome} · {new Date(act.createdAt).toLocaleTimeString()}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-4 text-xs text-muted">No recent activity recorded yet.</p>
          )}
        </section>
      </div>
    </div>
  );
}
