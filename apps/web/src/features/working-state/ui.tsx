import type { CaptureOrigin, WorkingStateWarningDto } from '@contextbridge/shared-types';

export const SECTION = 'rounded-xl border border-border bg-surface p-6 shadow-sm space-y-4';
export const INPUT = 'rounded-lg border border-border px-3 py-2 text-sm';
export const BUTTON = 'rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white disabled:opacity-50';
export const BUTTON_QUIET =
  'rounded-lg border border-border bg-white px-3 py-1.5 text-sm font-medium text-ink hover:bg-slate-50 disabled:opacity-50';

const ORIGIN: Record<CaptureOrigin | 'unknown', { label: string; hint: string; className: string }> = {
  automatic: {
    label: 'auto',
    hint: 'Captured automatically: reported by a tool or read from the repository. ContextBridge did not guess.',
    className: 'bg-emerald-100 text-emerald-800',
  },
  manual: {
    label: 'manual',
    hint: 'Entered or confirmed by a person.',
    className: 'bg-slate-200 text-ink',
  },
  inferred: {
    label: 'inferred',
    hint: 'Derived by ContextBridge heuristics. Verify before relying on it.',
    className: 'bg-amber-100 text-amber-800',
  },
  unknown: {
    label: 'unknown',
    hint: 'Not recorded.',
    className: 'bg-slate-200 text-ink',
  },
};

export function OriginBadge({ origin }: { origin: CaptureOrigin | 'unknown' }) {
  const o = ORIGIN[origin];
  return (
    <span
      title={o.hint}
      aria-label={`${o.label}: ${o.hint}`}
      className={`inline-flex shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${o.className}`}
    >
      {o.label}
    </span>
  );
}

export function WarningList({ warnings }: { warnings: WorkingStateWarningDto[] }) {
  if (warnings.length === 0) return null;
  const style = (severity: WorkingStateWarningDto['severity']) =>
    severity === 'critical'
      ? 'border-red-200 bg-red-50 text-red-800'
      : severity === 'warning'
        ? 'border-amber-200 bg-amber-50 text-amber-900'
        : 'border-border bg-canvas text-muted';
  return (
    <ul className="space-y-1.5" aria-label="Warnings">
      {warnings.map((w) => (
        <li key={w.code} className={`rounded-lg border px-3 py-2 text-xs ${style(w.severity)}`}>
          <strong className="uppercase">{w.severity}</strong> — {w.message}
        </li>
      ))}
    </ul>
  );
}

export function ActorText({ actor }: { actor: { provider: string | null; model: string | null } }) {
  const text = [actor.provider, actor.model].filter(Boolean).join(' / ');
  return text ? <span className="text-muted">{text}</span> : null;
}

export function formatTime(iso: string): string {
  return new Date(iso).toLocaleString();
}
