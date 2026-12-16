import { useId, useMemo, useState } from 'react';
import type { UsageGroupDto, UsageSeriesPointDto } from '@contextbridge/shared-types';
import { fmtCompact, fmtInt, fmtMoney } from './format';

export type ChartMetric = 'tokens' | 'cost' | 'events';

const EXACT = '#10b981';
const ESTIMATED = '#f59e0b';
const COST = '#6366f1';

/** Hatched fill for ESTIMATED values, so exact and estimated differ by pattern, not only by colour. */
function Patterns({ id }: { id: string }) {
  return (
    <defs>
      <pattern id={`${id}-est`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="6" height="6" fill={ESTIMATED} fillOpacity="0.25" />
        <line x1="0" y1="0" x2="0" y2="6" stroke={ESTIMATED} strokeWidth="3" />
      </pattern>
    </defs>
  );
}

export function Legend({ items }: { items: Array<{ label: string; color: string; hatched?: boolean }> }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted" aria-label="Chart legend">
      {items.map((i) => (
        <li key={i.label} className="inline-flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 rounded-sm border" style={{ background: i.hatched ? `repeating-linear-gradient(45deg, ${i.color}, ${i.color} 2px, transparent 2px, transparent 4px)` : i.color, borderColor: i.color }} />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

export function primaryCurrency(points: UsageSeriesPointDto[]): string | null {
  const totals = new Map<string, number>();
  for (const p of points) for (const c of p.costs) totals.set(c.currency, (totals.get(c.currency) ?? 0) + c.amount);
  return [...totals.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

export function TrendChart({ points, metric, onSelectBucket }: { points: UsageSeriesPointDto[]; metric: ChartMetric; onSelectBucket?: (p: UsageSeriesPointDto) => void }) {
  const uid = useId().replace(/:/g, '');
  const [hover, setHover] = useState<number | null>(null);
  const currency = useMemo(() => primaryCurrency(points), [points]);
  const W = 640, H = 220, PAD = { l: 44, r: 8, t: 10, b: 26 };
  const cost = (p: UsageSeriesPointDto) => p.costs.find((c) => c.currency === currency)?.amount ?? 0;
  const values = points.map((p) => (metric === 'tokens' ? p.exactTokens + p.estimatedTokens : metric === 'cost' ? cost(p) : p.events));
  const max = Math.max(...values, metric === 'cost' ? 0.0001 : 1);
  const innerW = W - PAD.l - PAD.r, innerH = H - PAD.t - PAD.b;
  const slot = points.length === 0 ? innerW : innerW / points.length;
  const barW = Math.max(1.5, Math.min(28, slot * 0.7));
  const y = (v: number) => PAD.t + innerH - (v / max) * innerH;
  const tick = (v: number) => (metric === 'cost' ? fmtMoney(v, currency) : fmtCompact(Math.round(v)));
  const labelEvery = Math.max(1, Math.ceil(points.length / 6));

  if (points.length === 0) return <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted">No usage in this range.</p>;
  const hp = hover !== null ? points[hover] : null;

  return (
    <div className="space-y-2">
      <div className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`${metric === 'tokens' ? 'Tokens' : metric === 'cost' ? 'Cost' : 'Requests'} per ${points.length > 1 ? 'period' : 'day'}`} data-testid="trend-chart">
          <Patterns id={uid} />
          {[0, 0.5, 1].map((f) => (
            <g key={f}>
              <line x1={PAD.l} x2={W - PAD.r} y1={y(max * f)} y2={y(max * f)} stroke="currentColor" strokeOpacity="0.12" />
              <text x={PAD.l - 4} y={y(max * f) + 3} textAnchor="end" fontSize="9" fill="currentColor" fillOpacity="0.6">{tick(max * f)}</text>
            </g>
          ))}
          {points.map((p, i) => {
            const x = PAD.l + slot * i + (slot - barW) / 2;
            const active = hover === i;
            const common = { tabIndex: 0, role: 'button' as const, 'aria-label': `${p.label}: ${describePoint(p, metric, currency)}`, onMouseEnter: () => setHover(i), onFocus: () => setHover(i), onMouseLeave: () => setHover(null), onBlur: () => setHover(null), onClick: () => onSelectBucket?.(p), style: { cursor: onSelectBucket ? 'pointer' : 'default', outline: 'none' } };
            return (
              <g key={p.bucketStart} data-testid={`bar-${p.label}`} {...common}>
                <rect x={PAD.l + slot * i} y={PAD.t} width={slot} height={innerH} fill="currentColor" fillOpacity={active ? 0.08 : 0} />
                {metric === 'tokens' ? (
                  <>
                    <rect x={x} y={y(p.exactTokens)} width={barW} height={innerH + PAD.t - y(p.exactTokens)} fill={EXACT} />
                    <rect x={x} y={y(p.exactTokens + p.estimatedTokens)} width={barW} height={y(p.exactTokens) - y(p.exactTokens + p.estimatedTokens)} fill={`url(#${uid}-est)`} stroke={ESTIMATED} strokeWidth="0.75" />
                  </>
                ) : (
                  <rect x={x} y={y(values[i]!)} width={barW} height={innerH + PAD.t - y(values[i]!)} fill={metric === 'cost' ? COST : EXACT} />
                )}
                {p.failed > 0 && <circle cx={x + barW / 2} cy={PAD.t + 4} r="3" fill="#ef4444"><title>{`${p.failed} failed request(s)`}</title></circle>}
                {i % labelEvery === 0 && <text x={x + barW / 2} y={H - 8} textAnchor="middle" fontSize="9" fill="currentColor" fillOpacity="0.65">{p.label.slice(5) || p.label}</text>}
              </g>
            );
          })}
        </svg>
        {hp && (
          <div role="status" className="pointer-events-none absolute right-2 top-2 rounded-lg border border-border bg-surface px-3 py-2 text-xs shadow-md" data-testid="trend-tooltip">
            <p className="font-semibold text-ink">{hp.label}</p>
            <p>{fmtInt(hp.events)} request(s){hp.failed > 0 ? ` · ${hp.failed} failed` : ''}</p>
            <p>Exact tokens: {fmtInt(hp.exactTokens)}</p>
            <p>Estimated tokens: {fmtInt(hp.estimatedTokens)}</p>
            <p>Cost: {hp.costs.length === 0 ? 'unavailable' : hp.costs.map((c) => fmtMoney(c.amount, c.currency)).join(' + ')}</p>
          </div>
        )}
      </div>
      <Legend items={metric === 'tokens' ? [{ label: 'Exact tokens', color: EXACT }, { label: 'Estimated tokens', color: ESTIMATED, hatched: true }] : metric === 'cost' ? [{ label: `Cost${currency ? ` (${currency})` : ''}`, color: COST }] : [{ label: 'Requests', color: EXACT }]}
      />
      {metric === 'cost' && points.some((p) => p.costs.some((c) => c.currency !== currency)) && <p className="text-[11px] text-muted">Other currencies are not shown on this chart.</p>}
    </div>
  );
}

function describePoint(p: UsageSeriesPointDto, metric: ChartMetric, currency: string | null): string {
  if (metric === 'cost') return p.costs.length === 0 ? 'cost unavailable' : p.costs.map((c) => fmtMoney(c.amount, c.currency)).join(' + ');
  if (metric === 'events') return `${p.events} requests`;
  return `${fmtInt(p.exactTokens)} exact and ${fmtInt(p.estimatedTokens)} estimated tokens`;
}

export interface BarRow { key: string; label: string; sub?: string; group: UsageGroupDto }

export function GroupBars({ title, groups, metric, onSelect, selectedKey, emptyText }: { title: string; groups: UsageGroupDto[]; metric: ChartMetric; onSelect?: (g: UsageGroupDto) => void; selectedKey?: string | null; emptyText?: string }) {
  const uid = useId().replace(/:/g, '');
  const currency = groups.flatMap((g) => g.costs).sort((a, b) => b.amount - a.amount)[0]?.currency ?? null;
  const valueOf = (g: UsageGroupDto) => (metric === 'tokens' ? g.exactTokens + g.estimatedTokens : metric === 'cost' ? (g.costs.find((c) => c.currency === currency)?.amount ?? 0) : g.events);
  const max = Math.max(...groups.map(valueOf), metric === 'cost' ? 0.0001 : 1);
  const shown = [...groups].sort((a, b) => valueOf(b) - valueOf(a)).slice(0, 8);
  if (groups.length === 0) return <p className="text-sm text-muted">{emptyText ?? 'Nothing to show.'}</p>;
  return (
    <div className="space-y-1.5" aria-label={title}>
      <svg width="0" height="0" aria-hidden="true"><Patterns id={uid} /></svg>
      <ul className="space-y-1.5">
        {shown.map((g) => {
          const v = valueOf(g);
          const exactPart = metric === 'tokens' ? (g.exactTokens / max) * 100 : (v / max) * 100;
          const estPart = metric === 'tokens' ? (g.estimatedTokens / max) * 100 : 0;
          const active = selectedKey === g.key;
          return (
            <li key={g.key}>
              <button type="button" onClick={() => onSelect?.(g)} aria-pressed={active} className={`w-full rounded-md px-1.5 py-1 text-left hover:bg-slate-100/60 ${active ? 'ring-1 ring-accent' : ''}`} title={`${g.label}: ${g.events} request(s), ${fmtInt(g.exactTokens)} exact + ${fmtInt(g.estimatedTokens)} estimated tokens`}>
                <div className="flex items-baseline justify-between gap-2 text-xs">
                  <span className="min-w-0 truncate font-medium text-ink">{g.label}</span>
                  <span className="shrink-0 tabular-nums text-muted">
                    {metric === 'cost' ? (g.costs.length === 0 ? 'unavailable' : g.costs.map((c) => fmtMoney(c.amount, c.currency)).join(' + ')) : metric === 'tokens' ? `${fmtCompact(g.exactTokens + g.estimatedTokens)}${g.estimatedTokens > 0 ? ' (incl. est.)' : ''}` : `${g.events}`}
                  </span>
                </div>
                <div className="mt-0.5 flex h-2.5 w-full overflow-hidden rounded bg-slate-200/60" role="presentation">
                  <div style={{ width: `${exactPart}%`, background: metric === 'cost' ? COST : EXACT }} />
                  {estPart > 0 && <div style={{ width: `${estPart}%`, background: `repeating-linear-gradient(45deg, ${ESTIMATED}, ${ESTIMATED} 2px, transparent 2px, transparent 4px)` }} />}
                </div>
                {metric === 'cost' && g.eventsWithoutCost > 0 && <p className="text-[10px] text-muted">{g.eventsWithoutCost} request(s) without a known cost are not included.</p>}
              </button>
            </li>
          );
        })}
      </ul>
      {groups.length > shown.length && <p className="text-[11px] text-muted">Top {shown.length} of {groups.length} shown.</p>}
    </div>
  );
}
