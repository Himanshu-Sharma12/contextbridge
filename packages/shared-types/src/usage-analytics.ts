import { z } from 'zod';
import { RecordAiUsageEventSchema, TokenMeasurementSourceSchema } from './universal-intelligence';
import type { TokenMeasurementSource } from './universal-intelligence';

// ---------------------------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------------------------

export const TASK_CATEGORIES = [
  'coding',
  'debugging',
  'code_review',
  'architecture_planning',
  'research',
  'documentation',
  'testing',
  'problem_solving',
] as const;
export const TaskCategorySchema = z.enum(TASK_CATEGORIES);
export type TaskCategory = z.infer<typeof TaskCategorySchema>;

/** Where a usage record came from. Shown next to every record; never hidden. */
export const UsageRecordOriginSchema = z.enum(['managed_request', 'session_import', 'mcp', 'manual_entry', 'api']);
export type UsageRecordOrigin = z.infer<typeof UsageRecordOriginSchema>;

export const UsageRequestStatusSchema = z.enum(['succeeded', 'failed', 'unknown']);
export type UsageRequestStatus = z.infer<typeof UsageRequestStatusSchema>;

/**
 * How a COST figure is known:
 *  - provider_reported: the provider's own response carried the cost.
 *  - calculated: ContextBridge multiplied the recorded tokens by a price snapshot YOU entered.
 *  - supplied: a person or integration typed/sent the number.
 *  - unavailable: no cost is known. It is never filled in.
 */
export const CostBasisSchema = z.enum(['provider_reported', 'calculated', 'supplied', 'unavailable']);
export type CostBasis = z.infer<typeof CostBasisSchema>;

/** Derived, user-facing quality of a cost figure. `estimated` = calculated from ESTIMATED tokens. */
export type CostQuality = 'provider_reported' | 'calculated' | 'estimated' | 'supplied' | 'unavailable';
/** Derived, user-facing quality of token counts. */
export type TokenQuality = 'exact' | 'estimated' | 'unavailable';

export const BudgetPeriodSchema = z.enum(['daily', 'monthly']);
export type BudgetPeriod = z.infer<typeof BudgetPeriodSchema>;
export const BudgetScopeSchema = z.enum(['all', 'project', 'provider', 'model']);
export type BudgetScope = z.infer<typeof BudgetScopeSchema>;
export const BudgetMetricSchema = z.enum(['cost', 'tokens']);
export type BudgetMetric = z.infer<typeof BudgetMetricSchema>;
export const BUDGET_THRESHOLDS = [50, 75, 90, 100] as const;
export type BudgetThreshold = (typeof BUDGET_THRESHOLDS)[number];

// ---------------------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------------------

const nonNegInt = z.coerce.number().int().min(0).nullable().optional();

/**
 * The richer usage record. It extends the original usage event (all original fields keep working)
 * with the fields analytics needs. Every new field is optional: absent means unknown, never zero.
 */
export const RecordUsageEventV2Schema = RecordAiUsageEventSchema.extend({
  taskId: z.string().uuid().optional(),
  taskCategory: TaskCategorySchema.optional(),
  durationMs: z.coerce.number().int().min(0).max(86_400_000).nullable().optional(),
  requestStatus: UsageRequestStatusSchema.optional(),
  retryCount: nonNegInt,
  correctionCount: nonNegInt,
  recordOrigin: UsageRecordOriginSchema.optional(),
  /** When the request happened. Defaults to now. Must not be in the future. */
  occurredAt: z.string().datetime().optional(),
  /** Idempotency key: re-sending the same key never creates a second record. */
  dedupeKey: z.string().trim().min(8).max(128).optional(),
  /** A cost amount in `costCurrency`, as supplied by the sender. */
  costAmount: z.coerce.number().min(0).nullable().optional(),
  costCurrency: z.string().trim().length(3).toUpperCase().optional(),
  /** True only when the PROVIDER's own response carried this cost. */
  costReportedByProvider: z.boolean().optional(),
});
export type RecordUsageEventV2Payload = z.infer<typeof RecordUsageEventV2Schema>;

export const ImportUsageEventsSchema = z.object({
  events: z.array(RecordUsageEventV2Schema).min(1).max(200),
});
export type ImportUsageEventsPayload = z.infer<typeof ImportUsageEventsSchema>;

export const CreatePricingSchema = z.object({
  provider: z.string().trim().min(1).max(64),
  model: z.string().trim().min(1).max(128),
  /** Price per ONE MILLION tokens, in `currency`. Entered by you from the provider's price list. */
  inputPerMTok: z.coerce.number().min(0).max(100_000),
  outputPerMTok: z.coerce.number().min(0).max(100_000),
  cachedInputPerMTok: z.coerce.number().min(0).max(100_000).nullable().optional(),
  /** If omitted, reasoning tokens are priced at the output rate. */
  reasoningPerMTok: z.coerce.number().min(0).max(100_000).nullable().optional(),
  currency: z.string().trim().length(3).toUpperCase().default('USD'),
  /** When this price takes effect. Defaults to now. Earlier prices are never changed. */
  effectiveFrom: z.string().datetime().optional(),
  source: z.enum(['user_entered', 'provider_published', 'local_no_api_cost']).default('user_entered'),
  note: z.string().trim().max(300).optional(),
});
export type CreatePricingPayload = z.infer<typeof CreatePricingSchema>;

export const CreateBudgetSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    period: BudgetPeriodSchema,
    scope: BudgetScopeSchema.default('all'),
    projectId: z.string().uuid().optional(),
    provider: z.string().trim().min(1).max(64).optional(),
    model: z.string().trim().min(1).max(128).optional(),
    metric: BudgetMetricSchema.default('cost'),
    limit: z.coerce.number().positive().max(1_000_000_000),
    currency: z.string().trim().length(3).toUpperCase().default('USD'),
  })
  .superRefine((v, ctx) => {
    if (v.scope === 'project' && !v.projectId) ctx.addIssue({ code: 'custom', path: ['projectId'], message: 'A project budget needs projectId' });
    if (v.scope === 'provider' && !v.provider) ctx.addIssue({ code: 'custom', path: ['provider'], message: 'A provider budget needs provider' });
    if (v.scope === 'model' && !v.model) ctx.addIssue({ code: 'custom', path: ['model'], message: 'A model budget needs model' });
  });
export type CreateBudgetPayload = z.infer<typeof CreateBudgetSchema>;

export const UpdateBudgetSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  limit: z.coerce.number().positive().max(1_000_000_000).optional(),
  active: z.boolean().optional(),
});
export type UpdateBudgetPayload = z.infer<typeof UpdateBudgetSchema>;

export const UsageBucketSchema = z.enum(['day', 'week', 'month']);
export type UsageBucket = z.infer<typeof UsageBucketSchema>;

export const UsageAnalyticsQuerySchema = z.object({
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  provider: z.string().trim().min(1).max(64).optional(),
  model: z.string().trim().min(1).max(128).optional(),
  projectId: z.string().uuid().optional(),
  taskId: z.string().uuid().optional(),
  category: TaskCategorySchema.optional(),
  bucket: UsageBucketSchema.default('day'),
});
export type UsageAnalyticsQuery = z.infer<typeof UsageAnalyticsQuerySchema>;

export const SetTaskCategorySchema = z.object({ category: TaskCategorySchema.nullable() });
export type SetTaskCategoryPayload = z.infer<typeof SetTaskCategorySchema>;

export { TokenMeasurementSourceSchema };
export type { TokenMeasurementSource };

// ---------------------------------------------------------------------------------------------
// Read models
// ---------------------------------------------------------------------------------------------

export interface UsageRecordDto {
  id: string;
  occurredAt: string;
  recordedAt: string;
  provider: string;
  model: string;
  projectId: string | null;
  taskId: string | null;
  sessionId: string | null;
  handoffId: string | null;
  recordOrigin: UsageRecordOrigin;
  measurementSource: TokenMeasurementSource;
  tokenQuality: TokenQuality;
  confidence: number;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens: number | null;
  reasoningTokens: number | null;
  /** Only the sum of counts that are actually present; null when none are. */
  totalTokens: number | null;
  contextWindowMax: number | null;
  contextUtilizationPct: number | null;
  durationMs: number | null;
  requestStatus: UsageRequestStatus;
  retryCount: number | null;
  correctionCount: number | null;
  taskCategory: TaskCategory | null;
  costAmount: number | null;
  costCurrency: string;
  costBasis: CostBasis;
  costQuality: CostQuality;
  pricingId: string | null;
  note: string;
}

export interface TokenTotalsDto {
  /** Counts the provider (or an imported platform export) reported. */
  exact: number;
  /** Counts estimated from text length. Never merged into `exact`. */
  estimated: number;
  /** Events that carry no usable token count at all (e.g. subscription-unmetered). */
  eventsWithoutTokens: number;
  /** `exact + estimated`, with the honest flag. */
  combined: number;
  includesEstimates: boolean;
}

export interface CostBreakdownDto {
  currency: string;
  providerReported: number;
  calculated: number;
  supplied: number;
  /** Calculated from estimated token counts: an estimate of an estimate. */
  estimated: number;
  total: number;
  eventsWithCost: number;
  eventsWithoutCost: number;
}

export interface UsageTotalsDto {
  events: number;
  succeeded: number;
  failed: number;
  statusUnknown: number;
  input: TokenTotalsDto;
  output: TokenTotalsDto;
  cached: TokenTotalsDto;
  reasoning: TokenTotalsDto;
  total: TokenTotalsDto;
  costs: CostBreakdownDto[];
  avgDurationMs: number | null;
  durationKnownEvents: number;
  retries: number;
  corrections: number;
}

export interface UsageSeriesPointDto {
  /** ISO date of the bucket start (UTC). */
  bucketStart: string;
  label: string;
  events: number;
  exactTokens: number;
  estimatedTokens: number;
  /** Cost per currency for this bucket. */
  costs: Array<{ currency: string; amount: number }>;
  failed: number;
}

export interface UsageGroupDto {
  key: string;
  label: string;
  provider?: string;
  model?: string;
  events: number;
  exactTokens: number;
  estimatedTokens: number;
  costs: Array<{ currency: string; amount: number }>;
  eventsWithoutCost: number;
  failed: number;
  avgDurationMs: number | null;
  /** Share of this group's events whose tokens are exact. */
  exactShare: number;
}

export interface UsageSourceMixDto {
  recordOrigin: UsageRecordOrigin;
  measurementSource: TokenMeasurementSource;
  events: number;
  confidence: string;
}

export interface BudgetDto {
  id: string;
  name: string;
  period: BudgetPeriod;
  scope: BudgetScope;
  projectId: string | null;
  provider: string | null;
  model: string | null;
  metric: BudgetMetric;
  limit: number;
  currency: string;
  active: boolean;
  createdAt: string;
}

export interface BudgetProgressDto {
  budget: BudgetDto;
  periodStart: string;
  periodEnd: string;
  spent: number;
  percent: number;
  /** The highest threshold (50/75/90/100) currently reached, or null. */
  reachedThreshold: BudgetThreshold | null;
  nextThreshold: BudgetThreshold | null;
  status: 'ok' | 'warning' | 'critical' | 'exceeded';
  /** Events in scope whose cost is unknown. They are NOT counted, so the real figure may be higher. */
  eventsWithUnknownCost: number;
  eventsCounted: number;
  note: string;
}

export interface BudgetAlertDto {
  id: string;
  budgetId: string;
  budgetName: string;
  threshold: BudgetThreshold;
  periodStart: string;
  valueAtTrigger: number;
  limit: number;
  currency: string;
  metric: BudgetMetric;
  triggeredAt: string;
  acknowledged: boolean;
}

export interface CostForecastDto {
  available: boolean;
  reason: string;
  method: 'linear_run_rate';
  currency: string | null;
  spentSoFar: number | null;
  projectedMonthEnd: number | null;
  dailyAverage: number | null;
  basisDays: number;
  basisEvents: number;
  confidence: 'low' | 'medium' | null;
}

export interface CostTrendDto {
  available: boolean;
  reason: string;
  currency: string | null;
  last7Days: number | null;
  previous7Days: number | null;
  changePercent: number | null;
}

export interface PricingSnapshotDto {
  id: string;
  provider: string;
  model: string;
  inputPerMTok: number;
  outputPerMTok: number;
  cachedInputPerMTok: number | null;
  reasoningPerMTok: number | null;
  currency: string;
  effectiveFrom: string;
  source: 'user_entered' | 'provider_published' | 'local_no_api_cost';
  note: string;
  createdAt: string;
}

export interface UsageOverviewDto {
  range: { from: string | null; to: string | null; bucket: UsageBucket };
  filters: { provider: string | null; model: string | null; projectId: string | null; taskId: string | null; category: TaskCategory | null };
  totals: UsageTotalsDto;
  series: UsageSeriesPointDto[];
  byProvider: UsageGroupDto[];
  byModel: UsageGroupDto[];
  byProject: UsageGroupDto[];
  byTask: UsageGroupDto[];
  topSessions: UsageGroupDto[];
  topTasks: UsageGroupDto[];
  sourceMix: UsageSourceMixDto[];
  recent: UsageRecordDto[];
  budgets: BudgetProgressDto[];
  alerts: BudgetAlertDto[];
  forecast: CostForecastDto;
  trend: CostTrendDto;
  /** Dropdown options for the filters (all values seen for this user). */
  options: {
    providers: string[];
    models: string[];
    projects: Array<{ id: string; name: string }>;
    tasks: Array<{ id: string; title: string }>;
  };
  notes: string[];
}

// ----- efficiency ----------------------------------------------------------------------------

export type TaskSuccess = 'success' | 'partial' | 'failure' | 'incomplete';

export interface ModelEfficiencyRowDto {
  provider: string;
  model: string;
  tasks: number;
  success: number;
  partial: number;
  failure: number;
  incomplete: number;
  /** success / (tasks that reached a final state). Incomplete tasks are NOT counted as successes. */
  successRate: number | null;
  avgTokensPerTask: number | null;
  avgCostPerTask: number | null;
  /** Total cost of the model's tasks divided by the number of SUCCESSFUL tasks. */
  costPerSuccess: number | null;
  tokensPerSuccess: number | null;
  currency: string | null;
  avgDurationMs: number | null;
  avgRetries: number | null;
  avgCorrections: number | null;
  /** Accepted turns / (accepted + rejected) from linked sessions, when recorded. */
  acceptanceRate: number | null;
  requests: number;
  exactShare: number;
  sampleSufficient: boolean;
  caveats: string[];
}

export interface CategoryEfficiencyDto {
  category: TaskCategory | 'uncategorized';
  label: string;
  tasksConsidered: number;
  inferredCategoryShare: number;
  models: ModelEfficiencyRowDto[];
  comparable: boolean;
  reason: string;
  /** Present only when at least two models have enough comparable tasks. */
  ranking: Array<{ rank: number; provider: string; model: string; basis: string }>;
}

export interface UsageRecommendationDto {
  id: string;
  kind: 'prefer_model' | 'cheaper_model_may_suffice' | 'compress_context' | 'repeated_context' | 'high_usage_task' | 'retry_heavy' | 'collect_more_data';
  title: string;
  detail: string;
  /** The numbers behind the suggestion. Every recommendation has at least one. */
  evidence: Array<{ label: string; value: string }>;
  confidence: 'low' | 'medium' | 'high';
  subject: { category?: string; provider?: string; model?: string; taskId?: string; sessionId?: string; projectId?: string };
  /** ContextBridge only suggests. It never switches a model or changes provider settings. */
  action: 'suggestion_only';
}

export interface TaskUsageRowDto {
  taskId: string;
  title: string;
  projectId: string | null;
  category: TaskCategory | null;
  categorySource: 'manual' | 'reported' | 'inferred' | 'none';
  success: TaskSuccess;
  successBasis: string;
  requests: number;
  totalTokens: number | null;
  costs: Array<{ currency: string; amount: number }>;
  models: Array<{ provider: string; model: string; requests: number }>;
  singleModel: boolean;
  durationMs: number | null;
  retries: number | null;
  corrections: number | null;
  /** Higher than the typical task of its category; see recommendations. */
  flagged: boolean;
}

export interface UsageEfficiencyDto {
  categories: CategoryEfficiencyDto[];
  tasks: TaskUsageRowDto[];
  recommendations: UsageRecommendationDto[];
  minimumTasksPerModel: number;
  excluded: { mixedModelTasks: number; tasksWithoutUsage: number };
  notes: string[];
}

export interface UsageBudgetsDto {
  budgets: BudgetDto[];
  progress: BudgetProgressDto[];
  alerts: BudgetAlertDto[];
}

export interface UsageImportResultDto {
  created: number;
  duplicates: number;
  failed: Array<{ index: number; reason: string }>;
}

export interface CalculateCostsResultDto {
  priced: number;
  skipped: Array<{ reason: string; count: number }>;
}

export interface UsageRecordResultDto {
  record: UsageRecordDto;
  /** True when the same dedupeKey was already recorded; nothing new was created. */
  duplicate: boolean;
}
