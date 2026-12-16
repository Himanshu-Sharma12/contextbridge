import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { WorkflowDiffDto, WorkflowVersionSummaryDto } from '@contextbridge/shared-types';
import { ErrorAlert } from '../../components/ErrorAlert';
import { apiRequest } from '../../lib/api-client';
import { BUTTON_QUIET, INPUT, formatTime } from '../working-state/ui';
import { DiffView } from './DiffView';

export interface VersionsPanelProps {
  projectId: string;
  viewing: number | null;
  onView: (version: number | null) => void;
}

export function VersionsPanel({ projectId, viewing, onView }: VersionsPanelProps) {
  const base = `/projects/${projectId}/workflow`;
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('live');
  const versionsQuery = useQuery({ queryKey: ['workflow', projectId, 'versions'], queryFn: () => apiRequest<WorkflowVersionSummaryDto[]>(`${base}/versions`) });
  const versions = versionsQuery.data ?? [];
  const diffQuery = useQuery({
    queryKey: ['workflow', projectId, 'diff', from, to],
    enabled: Boolean(from),
    queryFn: () => apiRequest<WorkflowDiffDto>(`${base}/diff?from=${from}${to === 'live' ? '' : `&to=${to}`}`),
  });

  return (
    <section className="space-y-3 rounded-xl border border-border bg-surface p-4" aria-label="Workflow versions">
      <h3 className="text-sm font-semibold text-ink">Versions</h3>
      <ErrorAlert error={versionsQuery.error} />
      {versionsQuery.isSuccess && versions.length === 0 && <p className="text-sm text-muted">No version is saved yet. The graph above is the live workflow computed from current evidence.</p>}
      {versions.length > 0 && (
        <ul className="divide-y divide-border text-sm" aria-label="Saved versions">
          {versions.map((v) => (
            <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
              <span>
                <strong>v{v.version}</strong> <span className="text-xs text-muted">{formatTime(v.createdAt)} · {v.nodeCount} nodes · {v.edgeCount} edges{v.repositoryHead ? ` · ${v.repositoryHead.slice(0, 7)}` : ''}</span>
                {v.summary && <span className="block text-xs text-muted">{v.summary}</span>}
              </span>
              <button type="button" className={BUTTON_QUIET} onClick={() => onView(viewing === v.version ? null : v.version)}>
                {viewing === v.version ? 'Back to live' : 'View'}
              </button>
            </li>
          ))}
        </ul>
      )}
      {versions.length > 0 && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <label className="flex items-center gap-1">
              Compare
              <select aria-label="Compare from version" className={INPUT} value={from} onChange={(e) => setFrom(e.target.value)}>
                <option value="">Choose version...</option>
                {versions.map((v) => (
                  <option key={v.id} value={v.version}>v{v.version}</option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1">
              with
              <select aria-label="Compare to" className={INPUT} value={to} onChange={(e) => setTo(e.target.value)}>
                <option value="live">Live workflow</option>
                {versions.map((v) => (
                  <option key={v.id} value={v.version}>v{v.version}</option>
                ))}
              </select>
            </label>
          </div>
          <ErrorAlert error={diffQuery.error} />
          {diffQuery.data && <DiffView diff={diffQuery.data} />}
        </div>
      )}
    </section>
  );
}
