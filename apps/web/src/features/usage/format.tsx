import type { CostQuality, TokenQuality, UsageRecordOrigin } from '@contextbridge/shared-types';

export const fmtInt = (n: number | null | undefined): string => (n === null || n === undefined ? 'unavailable' : n.toLocaleString('en-US'));

export function fmtCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export function fmtMoney(amount: number | null | undefined, currency: string | null | undefined): string {
  if (amount === null || amount === undefined) return 'unavailable';
  const cur = currency ?? 'USD';
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur, minimumFractionDigits: 2, maximumFractionDigits: amount !== 0 && Math.abs(amount) < 0.1 ? 4 : 2 }).format(amount);
  } catch {
    return `${amount.toFixed(4)} ${cur}`;
  }
}

export const fmtMs = (ms: number | null | undefined): string => {
  if (ms === null || ms === undefined) return 'unavailable';
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`;
};

export const fmtPct = (n: number | null | undefined): string => (n === null || n === undefined ? 'n/a' : `${Math.round(n * 100)}%`);

export const ORIGIN_LABEL: Record<UsageRecordOrigin, string> = {
  managed_request: 'ContextBridge request',
  session_import: 'Session import',
  mcp: 'MCP integration',
  manual_entry: 'Manual entry',
  api: 'API',
};

const TOKEN_STYLE: Record<TokenQuality, { label: string; hint: string; className: string }> = {
  exact: { label: 'exact', hint: 'Token counts reported by the provider (or an imported platform export).', className: 'bg-emerald-100 text-emerald-900' },
  estimated: { label: 'estimated', hint: 'Token counts ESTIMATED from text length. Not exact.', className: 'bg-amber-100 text-amber-900' },
  unavailable: { label: 'no counts', hint: 'No token counts exist for this request.', className: 'bg-slate-200 text-slate-800' },
};
const COST_STYLE: Record<CostQuality, { label: string; hint: string; className: string }> = {
  provider_reported: { label: 'cost: provider-reported', hint: "The provider's own response carried this cost.", className: 'bg-emerald-100 text-emerald-900' },
  calculated: { label: 'cost: calculated', hint: 'Recorded tokens multiplied by a price snapshot you entered.', className: 'bg-sky-100 text-sky-900' },
  estimated: { label: 'cost: estimated', hint: 'Calculated from ESTIMATED tokens: an estimate of an estimate.', className: 'bg-amber-100 text-amber-900' },
  supplied: { label: 'cost: supplied', hint: 'Entered or sent by a person or integration. Not verified by ContextBridge.', className: 'bg-violet-100 text-violet-900' },
  unavailable: { label: 'cost unavailable', hint: 'No cost is known. None is invented.', className: 'bg-slate-200 text-slate-800' },
};

export function TokenQualityBadge({ quality }: { quality: TokenQuality }) {
  const s = TOKEN_STYLE[quality];
  return <span title={s.hint} className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${s.className}`}>{s.label}</span>;
}

export function CostQualityBadge({ quality }: { quality: CostQuality }) {
  const s = COST_STYLE[quality];
  return <span title={s.hint} className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${s.className}`}>{s.label}</span>;
}

export const CONFIDENCE_STYLE = { high: 'bg-emerald-100 text-emerald-900', medium: 'bg-amber-100 text-amber-900', low: 'bg-slate-200 text-slate-800' } as const;
