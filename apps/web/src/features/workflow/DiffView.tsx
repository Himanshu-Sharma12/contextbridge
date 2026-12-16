import type { WorkflowDiffDto, WorkflowNodeChangeDto, WorkflowStatusChangeDto } from '@contextbridge/shared-types';
import { STATUS_LABEL, VERIFICATION_LABEL } from './badges';

function Group({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  if (count === 0) return null;
  return (
    <section className="space-y-1">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">{title} ({count})</h4>
      <ul className="space-y-0.5 text-sm">{children}</ul>
    </section>
  );
}

const nodeLine = (n: WorkflowNodeChangeDto) => (
  <li key={n.key}>
    {n.title} <span className="text-xs text-muted">{n.kind} · {STATUS_LABEL[n.status]}{n.source !== 'derived' ? ' · yours' : ''}</span>
  </li>
);
const changeLine = (c: WorkflowStatusChangeDto) => (
  <li key={c.key}>
    {c.title}{' '}
    <span className="text-xs text-muted">
      {STATUS_LABEL[c.from]} → {STATUS_LABEL[c.to]}
      {c.to === 'completed' && VERIFICATION_LABEL[c.verificationTo].label ? ` (${VERIFICATION_LABEL[c.verificationTo].label})` : ''}
    </span>
  </li>
);

/** Shows exactly what changes between two workflows. Used before saving a new version. */
export function DiffView({ diff }: { diff: WorkflowDiffDto }) {
  return (
    <div className="space-y-3" data-testid="workflow-diff">
      <p className="text-sm font-medium text-ink">{diff.summary}</p>
      <p className="text-xs text-muted">
        {diff.from.label} → {diff.to.label}. {diff.unchanged} node(s) unchanged. {diff.userNodesPreserved} of your own task/blocker nodes are preserved.
      </p>
      <Group title="New nodes" count={diff.added.length}>{diff.added.map(nodeLine)}</Group>
      <Group title="Newly completed" count={diff.newlyCompleted.length}>{diff.newlyCompleted.map(changeLine)}</Group>
      <Group title="Lost independent verification" count={diff.lostVerification.length}>{diff.lostVerification.map(changeLine)}</Group>
      <Group title="Newly blocked" count={diff.newlyBlocked.length}>{diff.newlyBlocked.map(changeLine)}</Group>
      <Group title="Unblocked" count={diff.unblocked.length}>{diff.unblocked.map(changeLine)}</Group>
      {(() => {
        const excluded = new Set([...diff.newlyCompleted, ...diff.newlyBlocked, ...diff.unblocked]);
        const otherChanges = diff.statusChanges.filter((c) => !excluded.has(c));
        return (
          <Group title="Other status changes" count={otherChanges.length}>
            {otherChanges.map(changeLine)}
          </Group>
        );
      })()}
      <Group title="No longer detected" count={diff.removed.length}>{diff.removed.map(nodeLine)}</Group>
      <Group title="Dependency changes" count={diff.dependencyChanges.length}>
        {diff.dependencyChanges.map((d) => (
          <li key={d.key}>
            {d.title} <span className="text-xs text-muted">{d.added.length > 0 ? `+${d.added.length} ` : ''}{d.removed.length > 0 ? `−${d.removed.length}` : ''}</span>
          </li>
        ))}
      </Group>
      <Group title="Evidence changes" count={diff.evidenceChanges.length}>
        {diff.evidenceChanges.map((e) => (
          <li key={e.key}>
            {e.title} <span className="text-xs text-muted">{e.before} → {e.after} evidence item(s)</span>
          </li>
        ))}
      </Group>
    </div>
  );
}
