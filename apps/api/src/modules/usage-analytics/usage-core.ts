import type {
  CostBasis,
  CostQuality,
  TaskCategory,
  TokenMeasurementSource,
  TokenQuality,
  UsageRecordOrigin,
  UsageRequestStatus,
} from '@contextbridge/shared-types';

/** A usage event as the analytics code sees it. Pure data: no database types leak in. */
export interface UsageRow {
  id: string;
  occurredAt: Date;
  recordedAt: Date;
  provider: string;
  model: string;
  projectId: string | null;
  taskId: string | null;
  sessionId: string | null;
  handoffId: string | null;
  recordOrigin: UsageRecordOrigin;
  measurementSource: TokenMeasurementSource;
  confidence: number;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens: number | null;
  reasoningTokens: number | null;
  contextWindowMax: number | null;
  contextUtilizationPct: number | null;
  durationMs: number | null;
  requestStatus: UsageRequestStatus;
  retryCount: number | null;
  correctionCount: number | null;
  taskCategory: TaskCategory | null;
  /** New cost column; null on legacy rows. */
  costAmount: number | null;
  /** Legacy USD cost column from before Step 6. */
  legacyCostUsd: number | null;
  costCurrency: string;
  costBasis: CostBasis | null;
  pricingId: string | null;
}

export interface PriceSnapshot {
  id: string;
  provider: string;
  model: string;
  inputPerMTok: number;
  outputPerMTok: number;
  cachedInputPerMTok: number | null;
  reasoningPerMTok: number | null;
  currency: string;
  effectiveFrom: Date;
}

export const norm = (s: string): string => s.trim().toLowerCase();

/**
 * How reliable the TOKEN COUNTS are.
 *  - exact: the provider (or an imported platform export) reported them.
 *  - estimated: estimated from text length by a tokenizer. Never shown as exact.
 *  - unavailable: no count exists (e.g. subscription-unmetered, or nothing was reported).
 */
export function tokenQuality(row: Pick<UsageRow, 'measurementSource' | 'inputTokens' | 'outputTokens'>): TokenQuality {
  if (row.inputTokens === null && row.outputTokens === null) return 'unavailable';
  if (row.measurementSource === 'subscription_unmetered') return 'unavailable';
  if (row.measurementSource === 'tokenizer_estimate') return 'estimated';
  return 'exact';
}

/** Input + output only. Cached tokens are a part of input; reasoning is a part of output unless billed separately. */
export function totalTokens(row: Pick<UsageRow, 'inputTokens' | 'outputTokens'>): number | null {
  if (row.inputTokens === null && row.outputTokens === null) return null;
  return (row.inputTokens ?? 0) + (row.outputTokens ?? 0);
}

export interface ResolvedCost {
  amount: number | null;
  currency: string;
  basis: CostBasis;
  quality: CostQuality;
}

/** The cost of one event exactly as recorded. Nothing is calculated here and nothing is invented. */
export function resolveCost(row: UsageRow): ResolvedCost {
  const unavailable: ResolvedCost = { amount: null, currency: row.costCurrency, basis: 'unavailable', quality: 'unavailable' };
  // A subscription is not API spend: any figure attached to unmetered usage is not a cost.
  if (row.measurementSource === 'subscription_unmetered') return unavailable;
  let amount: number | null = null;
  let currency = row.costCurrency;
  let basis: CostBasis | null = row.costBasis;
  if (row.costAmount !== null) {
    amount = row.costAmount;
    basis = basis ?? 'supplied';
  } else if (row.legacyCostUsd !== null) {
    amount = row.legacyCostUsd;
    currency = 'USD';
    basis = 'supplied';
  }
  if (amount === null || basis === null || basis === 'unavailable') return unavailable;
  const quality: CostQuality = basis === 'calculated' && tokenQuality(row) === 'estimated' ? 'estimated' : basis;
  return { amount, currency, basis, quality };
}

/** The price in effect at `at`: the latest snapshot whose effective date is not after it. */
export function priceFor(snapshots: PriceSnapshot[], provider: string, model: string, at: Date): PriceSnapshot | null {
  let best: PriceSnapshot | null = null;
  for (const p of snapshots) {
    if (norm(p.provider) !== norm(provider) || norm(p.model) !== norm(model)) continue;
    if (p.effectiveFrom.getTime() > at.getTime()) continue;
    if (!best || p.effectiveFrom.getTime() > best.effectiveFrom.getTime()) best = p;
  }
  return best;
}

export interface CostCalculation {
  amount: number;
  currency: string;
  pricingId: string;
  notes: string[];
}

/**
 * Multiplies recorded tokens by a price snapshot. Returns null (never zero) when the counts needed
 * are missing: a cost is not guessed from partial information.
 *  - `inputTokens` is taken to INCLUDE cached tokens; the cached part is priced at the cached rate
 *    (or the input rate when none is set).
 *  - Reasoning tokens are assumed to be INCLUDED in output tokens, and only charged separately when
 *    the price snapshot sets an explicit reasoning rate.
 */
export function calculateCost(
  row: Pick<UsageRow, 'inputTokens' | 'outputTokens' | 'cachedTokens' | 'reasoningTokens' | 'measurementSource'>,
  price: PriceSnapshot,
): CostCalculation | null {
  if (row.measurementSource === 'subscription_unmetered') return null;
  if (row.inputTokens === null || row.outputTokens === null) return null;
  const cached = Math.min(row.cachedTokens ?? 0, row.inputTokens);
  const freshInput = row.inputTokens - cached;
  const notes: string[] = [];
  let amount = (freshInput * price.inputPerMTok + row.outputTokens * price.outputPerMTok) / 1_000_000;
  if (cached > 0) {
    const rate = price.cachedInputPerMTok ?? price.inputPerMTok;
    if (price.cachedInputPerMTok === null) notes.push('Cached tokens were priced at the input rate (no cached rate in the snapshot).');
    amount += (cached * rate) / 1_000_000;
  }
  if (price.reasoningPerMTok !== null && (row.reasoningTokens ?? 0) > 0) {
    amount += ((row.reasoningTokens ?? 0) * price.reasoningPerMTok) / 1_000_000;
  } else if ((row.reasoningTokens ?? 0) > 0) {
    notes.push('Reasoning tokens are assumed to be included in the output tokens.');
  }
  if (tokenQuality(row as UsageRow) === 'estimated') notes.push('Calculated from ESTIMATED token counts, so this is an estimate.');
  return { amount: Number(amount.toFixed(8)), currency: price.currency, pricingId: price.id, notes };
}

export function confidenceFor(source: TokenMeasurementSource): number {
  return source === 'provider_reported' ? 1 : source === 'imported_metadata' ? 0.9 : source === 'tokenizer_estimate' ? 0.65 : 0.4;
}

export function describeConfidence(source: TokenMeasurementSource): string {
  switch (source) {
    case 'provider_reported': return 'High: counts reported by the provider';
    case 'imported_metadata': return 'High: counts from an imported platform export';
    case 'tokenizer_estimate': return 'Medium: counts ESTIMATED from text length';
    case 'subscription_unmetered': return 'Low: subscription usage is unmetered; no counts exist';
  }
}

/** Succeeded / failed / unknown must come from the sender; it is never assumed. */
export function normaliseStatus(s: string | null | undefined): UsageRequestStatus {
  return s === 'succeeded' || s === 'failed' ? s : 'unknown';
}
