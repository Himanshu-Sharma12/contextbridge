import { useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { AiSessionDto, TaskHandoffDto, TimelineEventType, TimelinePageDto } from '@contextbridge/shared-types';
import { ErrorAlert } from '../../components/ErrorAlert';
import { apiRequest } from '../../lib/api-client';
import { ActorText, INPUT, OriginBadge, SECTION, formatTime } from './ui';

const EVENT_TYPES: TimelineEventType[] = [
  'task_created',
  'task_status',
  'work_item',
  'file_change',
  'test_result',
  'repo_refresh',
  'repo_head_changed',
  'session_imported',
  'handoff_prepared',
  'handoff_delivered',
  'handoff_dispatched',
  'task_handoff',
  'outcome_recorded',
  'conflict_detected',
  'conflict_updated',
  'workflow_saved',
  'workflow_node_updated',
  'workflow_exported',
  'state_updated',
];

export function TimelinePanel({ projectId }: { projectId: string }) {
  const [type, setType] = useState('');
  const [provider, setProvider] = useState('');

  const timeline = useInfiniteQuery({
    queryKey: ['timeline', projectId, type, provider],
    initialPageParam: '' as string,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: '25' });
      if (type) params.set('type', type);
      if (provider.trim()) params.set('provider', provider.trim());
      if (pageParam) params.set('before', pageParam);
      return apiRequest<TimelinePageDto>(`/projects/${projectId}/working-state/timeline?${params.toString()}`);
    },
    getNextPageParam: (last) => last.nextBefore ?? undefined,
  });
  const sessions = useQuery({
    queryKey: ['sessions', projectId],
    queryFn: () => apiRequest<AiSessionDto[]>(`/sessions?projectId=${projectId}`),
  });
  const handoffs = useQuery({
    queryKey: ['handoffs', projectId],
    queryFn: () => apiRequest<TaskHandoffDto[]>(`/handoffs?projectId=${projectId}`),
  });

  const events = timeline.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <section className={SECTION} aria-labelledby="ws-timeline-heading">
      <h2 id="ws-timeline-heading" className="text-base font-semibold text-ink">
        Task timeline
      </h2>
      <p className="text-xs text-muted">Everything recorded for this project, newest first: which AI, which model, which task, files, decisions, tests and outcomes.</p>
      <ErrorAlert error={timeline.error || sessions.error || handoffs.error} />

      <div className="flex flex-wrap gap-2">
        <select aria-label="Filter by event type" value={type} onChange={(e) => setType(e.target.value)} className={INPUT}>
          <option value="">All events</option>
          {EVENT_TYPES.map((t) => (
            <option key={t} value={t}>
              {t.replace(/_/g, ' ')}
            </option>
          ))}
        </select>
        <input value={provider} onChange={(e) => setProvider(e.target.value)} placeholder="Filter by AI tool, e.g. codex" aria-label="Filter by AI tool" className={`${INPUT} min-w-0 flex-1`} />
      </div>

      {timeline.isLoading ? (
        <p role="status" className="text-sm text-muted">Loading timeline...</p>
      ) : events.length === 0 ? (
        <p className="text-sm text-muted">Nothing recorded yet. Events appear here as you create tasks, report progress, refresh the repository or prepare handoffs.</p>
      ) : (
        <ol className="space-y-1.5">
          {events.map((e) => (
            <li key={e.id} data-testid="timeline-event" className="rounded-lg border border-border bg-canvas px-3 py-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <OriginBadge origin={e.origin} />
                <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-medium text-ink">{e.eventType.replace(/_/g, ' ')}</span>
                <ActorText actor={e.actor} />
                <span className="ml-auto text-muted">{formatTime(e.occurredAt)}</span>
              </div>
              <p className="mt-1 text-sm text-ink">{e.summary}</p>
            </li>
          ))}
        </ol>
      )}
      {timeline.hasNextPage && (
        <button type="button" disabled={timeline.isFetchingNextPage} onClick={() => void timeline.fetchNextPage()} className="rounded-lg border border-border bg-white px-3 py-1.5 text-sm font-medium text-ink hover:bg-slate-50 disabled:opacity-50">
          {timeline.isFetchingNextPage ? 'Loading...' : 'Load older events'}
        </button>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <h3 className="text-sm font-semibold text-ink">Previous AI sessions</h3>
          {sessions.isLoading ? (
            <p role="status" className="text-xs text-muted">Loading sessions...</p>
          ) : (sessions.data ?? []).length === 0 ? (
            <p className="text-xs text-muted">No imported AI sessions for this project. Import a transcript from the Personal Intelligence page.</p>
          ) : (
            <ul className="mt-1 space-y-1">
              {(sessions.data ?? []).slice(0, 8).map((s) => (
                <li key={s.id} className="rounded-lg border border-border bg-canvas px-3 py-2 text-xs">
                  <span className="font-medium text-ink">{s.title}</span>{' '}
                  <span className="text-muted">
                    {[s.providerUsed ?? s.platformId, s.modelUsed].filter(Boolean).join(' / ')} · {formatTime(s.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <h3 className="text-sm font-semibold text-ink">Earlier dispatch history</h3>
          {handoffs.isLoading ? (
            <p role="status" className="text-xs text-muted">Loading handoffs...</p>
          ) : (handoffs.data ?? []).length === 0 ? (
            <p className="text-xs text-muted">No handoffs have been sent or copied yet.</p>
          ) : (
            <ul className="mt-1 space-y-1">
              {(handoffs.data ?? []).slice(0, 8).map((h) => (
                <li key={h.id} className="rounded-lg border border-border bg-canvas px-3 py-2 text-xs">
                  <span className="font-medium text-ink">{h.provider.replace('_', ' ')}</span>{' '}
                  <span className="text-muted">{h.deliveryStatus.replace(/_/g, ' ')} · {formatTime(h.createdAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
