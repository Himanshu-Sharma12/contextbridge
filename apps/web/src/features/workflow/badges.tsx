import type { WorkflowNodeDto, WorkflowStatus, WorkflowVerificationState } from '@contextbridge/shared-types';

export const STATUS_LABEL: Record<WorkflowStatus, string> = {
  completed: 'Completed',
  in_progress: 'In progress',
  pending: 'Pending',
  blocked: 'Blocked',
  needs_verification: 'Needs verification',
};

export const STATUS_STYLE: Record<WorkflowStatus, { badge: string; accent: string; stroke: string }> = {
  completed: { badge: 'bg-emerald-100 text-emerald-900', accent: 'border-l-emerald-500', stroke: '#10b981' },
  in_progress: { badge: 'bg-sky-100 text-sky-900', accent: 'border-l-sky-500', stroke: '#0ea5e9' },
  pending: { badge: 'bg-slate-200 text-slate-800', accent: 'border-l-slate-400', stroke: '#94a3b8' },
  blocked: { badge: 'bg-red-100 text-red-900', accent: 'border-l-red-500', stroke: '#ef4444' },
  needs_verification: { badge: 'bg-amber-100 text-amber-900', accent: 'border-l-amber-500', stroke: '#f59e0b' },
};

/** How a state is known. Never merge these: manually completed is not verified, and passing tests are not independent verification. */
export const VERIFICATION_LABEL: Record<WorkflowVerificationState, { label: string; hint: string; className: string }> = {
  independently_verified: { label: 'independently verified', hint: 'A scoped, tool-reported, commit-bound passing run on a clean tree with nothing changed since. ContextBridge did not run it.', className: 'bg-emerald-600 text-white' },
  tests_passing: { label: 'tests passing', hint: 'A passing, non-stale run is recorded, but it does not meet every condition for independent verification.', className: 'bg-sky-100 text-sky-900' },
  tool_reported: { label: 'tool-reported', hint: 'An AI tool reported this done. Not verified.', className: 'bg-teal-100 text-teal-900' },
  manually_marked: { label: 'manually completed', hint: 'A person marked this completed. Not verified.', className: 'bg-violet-100 text-violet-900' },
  detected: { label: 'detected', hint: 'Found in the repository. Nothing says it works.', className: 'bg-slate-200 text-slate-800' },
  needs_verification: { label: 'needs verification', hint: 'The evidence is stale, missing or contradicted.', className: 'bg-amber-100 text-amber-900' },
  failed: { label: 'failed', hint: 'The latest relevant test run failed.', className: 'bg-red-600 text-white' },
  not_applicable: { label: '', hint: '', className: '' },
};

/** The verification badge is shown unless it would only repeat the status badge. */
export function showVerification(node: Pick<WorkflowNodeDto, 'verification' | 'status'>): boolean {
  const v = node.verification.state;
  if (v === 'not_applicable') return false;
  return !(v === 'needs_verification' && node.status === 'needs_verification');
}

export function StatusBadge({ status }: { status: WorkflowStatus }) {
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATUS_STYLE[status].badge}`}>{STATUS_LABEL[status]}</span>;
}

export function VerificationBadge({ node }: { node: Pick<WorkflowNodeDto, 'verification' | 'status'> }) {
  const v = VERIFICATION_LABEL[node.verification.state];
  if (!v.label || !showVerification(node)) return null;
  return (
    <span title={`${v.hint} ${node.verification.basis}`} className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${v.className}`}>
      {v.label}
    </span>
  );
}

export const KIND_LABEL: Record<WorkflowNodeDto['kind'], string> = {
  phase: 'Phase',
  module: 'Module',
  api: 'API',
  database: 'Database',
  integration: 'Integration',
  documentation: 'Docs',
  task: 'Task',
  subtask: 'Subtask',
  blocker: 'Blocker',
  verification: 'Verification',
  decision: 'Decision',
  lesson: 'Lesson',
  failure: 'Failure',
  conflict: 'Conflict',
  ai_activity: 'AI activity',
};
