import type {
  WorkflowDiffDto,
  WorkflowGraphDto,
  WorkflowNodeChangeDto,
  WorkflowNodeDto,
  WorkflowStatusChangeDto,
} from '@contextbridge/shared-types';

const change = (n: WorkflowNodeDto): WorkflowNodeChangeDto => ({
  key: n.key,
  title: n.title,
  kind: n.kind,
  source: n.source,
  status: n.status,
});

const statusChange = (before: WorkflowNodeDto, after: WorkflowNodeDto): WorkflowStatusChangeDto => ({
  key: after.key,
  title: after.title,
  kind: after.kind,
  from: before.status,
  to: after.status,
  verificationFrom: before.verification.state,
  verificationTo: after.verification.state,
});

/** Fields whose change makes a node count as "changed" (everything else is cosmetic). */
const fingerprint = (n: WorkflowNodeDto): string =>
  JSON.stringify([n.title, n.summary, n.status, n.verification.state, [...n.dependsOn].sort(), n.evidence.length, n.files.length, n.phaseKey, n.note]);

/**
 * Compares two workflow graphs. Pure and deterministic.
 *  - `removed` lists derived nodes that evidence no longer supports. Nothing is deleted: the
 *    older saved version keeps them, and user-created nodes are never dropped by a regeneration.
 */
export function diffWorkflowGraphs(
  prev: WorkflowGraphDto | null,
  next: WorkflowGraphDto,
  labels: { from: { label: string; version: number | null }; to: { label: string; version: number | null } },
): WorkflowDiffDto {
  const prevMap = new Map((prev?.nodes ?? []).map((n) => [n.key, n]));
  const nextMap = new Map(next.nodes.map((n) => [n.key, n]));

  const added = next.nodes.filter((n) => !prevMap.has(n.key)).map(change);
  const removed = (prev?.nodes ?? []).filter((n) => !nextMap.has(n.key)).map(change);

  const statusChanges: WorkflowStatusChangeDto[] = [];
  const dependencyChanges: WorkflowDiffDto['dependencyChanges'] = [];
  const evidenceChanges: WorkflowDiffDto['evidenceChanges'] = [];
  let unchanged = 0;

  for (const node of next.nodes) {
    const before = prevMap.get(node.key);
    if (!before) continue;
    let changed = false;
    if (before.status !== node.status || before.verification.state !== node.verification.state) {
      statusChanges.push(statusChange(before, node));
      changed = true;
    }
    const addedDeps = node.dependsOn.filter((d) => !before.dependsOn.includes(d));
    const removedDeps = before.dependsOn.filter((d) => !node.dependsOn.includes(d));
    if (addedDeps.length > 0 || removedDeps.length > 0) {
      dependencyChanges.push({ key: node.key, title: node.title, added: addedDeps, removed: removedDeps });
      changed = true;
    }
    if (before.evidence.length !== node.evidence.length) {
      evidenceChanges.push({ key: node.key, title: node.title, before: before.evidence.length, after: node.evidence.length });
      changed = true;
    }
    if (!changed && fingerprint(before) === fingerprint(node)) unchanged += 1;
  }

  const newlyCompleted = statusChanges.filter((c) => c.to === 'completed' && c.from !== 'completed');
  const newlyBlocked = statusChanges.filter((c) => c.to === 'blocked' && c.from !== 'blocked');
  const unblocked = statusChanges.filter((c) => c.from === 'blocked' && c.to !== 'blocked');
  const lostVerification = statusChanges.filter((c) => c.verificationFrom === 'independently_verified' && c.verificationTo !== 'independently_verified');
  const userNodesPreserved = next.nodes.filter((n) => n.source !== 'derived').length;

  const changedNodeKeys = new Set([...statusChanges.map((c) => c.key), ...dependencyChanges.map((c) => c.key), ...evidenceChanges.map((c) => c.key)]);
  const hasChanges = added.length > 0 || removed.length > 0 || changedNodeKeys.size > 0 ||
    next.edges.length !== (prev?.edges.length ?? 0);

  const parts = [
    added.length ? `${added.length} added` : '',
    removed.length ? `${removed.length} no longer detected` : '',
    statusChanges.length ? `${statusChanges.length} status change(s)` : '',
    newlyCompleted.length ? `${newlyCompleted.length} newly completed` : '',
    newlyBlocked.length ? `${newlyBlocked.length} newly blocked` : '',
    unblocked.length ? `${unblocked.length} unblocked` : '',
    lostVerification.length ? `${lostVerification.length} lost independent verification` : '',
    dependencyChanges.length ? `${dependencyChanges.length} dependency change(s)` : '',
  ].filter(Boolean);

  return {
    from: labels.from,
    to: labels.to,
    added,
    removed,
    statusChanges,
    newlyCompleted,
    newlyBlocked,
    lostVerification,
    unblocked,
    dependencyChanges,
    evidenceChanges,
    userNodesPreserved,
    unchanged,
    hasChanges,
    summary: hasChanges ? parts.join(', ') || 'Only relationships changed' : 'No changes since the previous workflow',
  };
}
