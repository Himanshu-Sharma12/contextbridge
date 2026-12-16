import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type {
  BudgetAlertDto,
  BudgetDto,
  CalculateCostsResultDto,
  CreateBudgetPayload,
  CreatePricingPayload,
  ImportUsageEventsPayload,
  PricingSnapshotDto,
  RecordUsageEventV2Payload,
  SetTaskCategoryPayload,
  TaskCategory,
  UpdateBudgetPayload,
  UsageAnalyticsQuery,
  UsageBudgetsDto,
  UsageEfficiencyDto,
  UsageImportResultDto,
  UsageOverviewDto,
  UsageRecordDto,
  UsageRecordResultDto,
} from '@contextbridge/shared-types';
import { AuditService } from '../../common/audit/audit.service';
import { DrizzleService } from '../../database/drizzle.service';
import {
  aiBudgetAlerts,
  aiBudgets,
  aiModelPricing,
  aiSessionTurns,
  aiSessions,
  aiTaskCategories,
  aiUsageEvents,
  projects,
  taskHandoffs,
  taskOutcomes,
  tasks,
} from '../../database/schema';
import type { AuthRequestMeta } from '../auth/auth.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { applyFilter, buildSeries, groupRows, sortByWeight, sourceMix, summarizeTotals } from './usage-aggregate';
import { costTrend, evaluateBudget, forecastMonth } from './usage-budget';
import {
  type PriceSnapshot,
  type UsageRow,
  calculateCost,
  confidenceFor,
  norm,
  normaliseStatus,
  priceFor,
  resolveCost,
  tokenQuality,
  totalTokens,
} from './usage-core';
import { analyzeEfficiency, buildTaskRecords } from './usage-efficiency';
import { estimateTokens } from '../working-state/handoff-renderer';

type EventRow = typeof aiUsageEvents.$inferSelect;
type PricingRow = typeof aiModelPricing.$inferSelect;
type BudgetRow = typeof aiBudgets.$inferSelect;

const MAX_ROWS = 20_000;
const FUTURE_SKEW_MS = 5 * 60_000;

const isUniqueViolation = (err: unknown): boolean => {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === '23505' || e?.cause?.code === '23505';
};

export function toUsageRow(r: EventRow): UsageRow {
  return {
    id: r.id, occurredAt: r.occurredAt ?? r.createdAt, recordedAt: r.createdAt, provider: r.provider, model: r.model,
    projectId: r.projectId, taskId: r.taskId, sessionId: r.sessionId, handoffId: r.handoffId,
    recordOrigin: (r.recordOrigin as UsageRow['recordOrigin']) ?? 'api',
    measurementSource: r.measurementSource as UsageRow['measurementSource'], confidence: r.confidence,
    inputTokens: r.inputTokens, outputTokens: r.outputTokens, cachedTokens: r.cachedTokens, reasoningTokens: r.reasoningTokens,
    contextWindowMax: r.contextWindowMax, contextUtilizationPct: r.contextUtilizationPct, durationMs: r.durationMs,
    requestStatus: normaliseStatus(r.requestStatus), retryCount: r.retryCount, correctionCount: r.correctionCount,
    taskCategory: (r.taskCategory as TaskCategory | null) ?? null, costAmount: r.costAmount, legacyCostUsd: r.estimatedCostUsd,
    costCurrency: r.currency, costBasis: (r.costBasis as UsageRow['costBasis']) ?? null, pricingId: r.pricingId,
  };
}

export function toPriceSnapshot(p: PricingRow): PriceSnapshot {
  return {
    id: p.id, provider: p.provider, model: p.model, inputPerMTok: p.inputPerMtok, outputPerMTok: p.outputPerMtok,
    cachedInputPerMTok: p.cachedInputPerMtok, reasoningPerMTok: p.reasoningPerMtok, currency: p.currency, effectiveFrom: p.effectiveFrom,
  };
}

export function toRecordDto(row: UsageRow): UsageRecordDto {
  const cost = resolveCost(row);
  const q = tokenQuality(row);
  const notes: string[] = [];
  if (q === 'estimated') notes.push('Token counts are ESTIMATED from text length, not exact.');
  if (q === 'unavailable') notes.push('No token counts are available for this request.');
  if (cost.quality === 'estimated') notes.push('Cost was calculated from estimated tokens, so it is an estimate.');
  if (cost.quality === 'calculated') notes.push('Cost was calculated from the recorded tokens and a price snapshot you entered.');
  if (cost.quality === 'unavailable') notes.push(row.measurementSource === 'subscription_unmetered' ? 'Subscription usage is not API spend; no cost is shown.' : 'No cost is known for this request.');
  return {
    id: row.id, occurredAt: row.occurredAt.toISOString(), recordedAt: row.recordedAt.toISOString(), provider: row.provider, model: row.model,
    projectId: row.projectId, taskId: row.taskId, sessionId: row.sessionId, handoffId: row.handoffId, recordOrigin: row.recordOrigin,
    measurementSource: row.measurementSource, tokenQuality: q, confidence: row.confidence,
    inputTokens: row.inputTokens, outputTokens: row.outputTokens, cachedTokens: row.cachedTokens, reasoningTokens: row.reasoningTokens,
    totalTokens: totalTokens(row), contextWindowMax: row.contextWindowMax, contextUtilizationPct: row.contextUtilizationPct,
    durationMs: row.durationMs, requestStatus: row.requestStatus, retryCount: row.retryCount, correctionCount: row.correctionCount,
    taskCategory: row.taskCategory, costAmount: cost.amount, costCurrency: cost.currency, costBasis: cost.basis, costQuality: cost.quality,
    pricingId: row.pricingId, note: notes.join(' '),
  };
}

export function toPricingDto(p: PricingRow): PricingSnapshotDto {
  return {
    id: p.id, provider: p.provider, model: p.model, inputPerMTok: p.inputPerMtok, outputPerMTok: p.outputPerMtok,
    cachedInputPerMTok: p.cachedInputPerMtok, reasoningPerMTok: p.reasoningPerMtok, currency: p.currency,
    effectiveFrom: p.effectiveFrom.toISOString(), source: p.source as PricingSnapshotDto['source'], note: p.note, createdAt: p.createdAt.toISOString(),
  };
}

export function toBudgetDto(b: BudgetRow): BudgetDto {
  return {
    id: b.id, name: b.name, period: b.period as BudgetDto['period'], scope: b.scope as BudgetDto['scope'], projectId: b.projectId,
    provider: b.provider, model: b.model, metric: b.metric as BudgetDto['metric'], limit: b.limitValue, currency: b.currency,
    active: b.active, createdAt: b.createdAt.toISOString(),
  };
}

@Injectable()
export class UsageAnalyticsService {
  private readonly logger = new Logger(UsageAnalyticsService.name);

  constructor(
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
    @Inject(ProjectAccessService) private readonly projectAccess: ProjectAccessService,
    @Inject(AuditService) private readonly auditService: AuditService,
  ) {}

  private get db() {
    return this.drizzleService.db;
  }

  // ---------------------------------------------------------------------------------------------
  // Recording
  // ---------------------------------------------------------------------------------------------

  async recordEvent(userId: string, input: RecordUsageEventV2Payload, meta: AuthRequestMeta, defaults: { origin?: UsageRow['recordOrigin'] } = {}): Promise<UsageRecordResultDto> {
    const now = new Date();
    const occurredAt = input.occurredAt ? new Date(input.occurredAt) : now;
    if (occurredAt.getTime() > now.getTime() + FUTURE_SKEW_MS) {
      throw new BadRequestException({ code: 'USAGE_OCCURRED_IN_FUTURE', message: 'occurredAt cannot be in the future.' });
    }

    if (input.dedupeKey) {
      const [existing] = await this.db.select().from(aiUsageEvents).where(and(eq(aiUsageEvents.userId, userId), eq(aiUsageEvents.dedupeKey, input.dedupeKey))).limit(1);
      if (existing) return { record: toRecordDto(toUsageRow(existing)), duplicate: true };
    }

    let projectId = input.projectId ?? null;
    if (input.taskId) {
      const [task] = await this.db.select({ id: tasks.id, projectId: tasks.projectId }).from(tasks).where(eq(tasks.id, input.taskId)).limit(1);
      if (!task) throw new NotFoundException({ code: 'TASK_NOT_FOUND', message: 'Task not found' });
      await this.projectAccess.assertAccess(task.projectId, userId, 'editor');
      if (projectId && projectId !== task.projectId) {
        throw new BadRequestException({ code: 'TASK_PROJECT_MISMATCH', message: 'The task does not belong to that project.' });
      }
      projectId = task.projectId;
    } else if (projectId) {
      await this.projectAccess.assertAccess(projectId, userId, 'editor');
    }
    if (input.sessionId) {
      const [s] = await this.db.select({ id: aiSessions.id }).from(aiSessions).where(and(eq(aiSessions.id, input.sessionId), eq(aiSessions.userId, userId))).limit(1);
      if (!s) throw new NotFoundException({ code: 'SESSION_NOT_FOUND', message: 'AI session not found' });
    }
    if (input.handoffId) {
      const [h] = await this.db.select({ id: taskHandoffs.id }).from(taskHandoffs).where(and(eq(taskHandoffs.id, input.handoffId), eq(taskHandoffs.userId, userId))).limit(1);
      if (!h) throw new NotFoundException({ code: 'HANDOFF_NOT_FOUND', message: 'Handoff not found' });
    }

    const unmetered = input.measurementSource === 'subscription_unmetered';
    const draft: UsageRow = {
      id: '', occurredAt, recordedAt: now, provider: input.provider, model: input.model, projectId, taskId: input.taskId ?? null, sessionId: input.sessionId ?? null,
      handoffId: input.handoffId ?? null, recordOrigin: input.recordOrigin ?? defaults.origin ?? 'api', measurementSource: input.measurementSource,
      confidence: confidenceFor(input.measurementSource), inputTokens: input.inputTokens ?? null, outputTokens: input.outputTokens ?? null,
      cachedTokens: input.cachedTokens ?? null, reasoningTokens: input.reasoningTokens ?? null, contextWindowMax: input.contextWindowMax ?? null,
      contextUtilizationPct: null, durationMs: input.durationMs ?? null, requestStatus: input.requestStatus ?? 'unknown', retryCount: input.retryCount ?? null,
      correctionCount: input.correctionCount ?? null, taskCategory: input.taskCategory ?? null, costAmount: null, legacyCostUsd: null, costCurrency: 'USD', costBasis: null, pricingId: null,
    };
    draft.contextUtilizationPct = draft.contextWindowMax && draft.inputTokens !== null ? Number(Math.min(100, (draft.inputTokens / draft.contextWindowMax) * 100).toFixed(2)) : null;

    // ---- cost: recorded as given, else calculated from YOUR price snapshot, else unavailable ----
    let costAmount: number | null = null;
    let costBasis: UsageRow['costBasis'] = null;
    let currency = input.costCurrency ?? 'USD';
    let pricingId: string | null = null;
    if (!unmetered) {
      if (input.costAmount != null) {
        costAmount = input.costAmount;
        costBasis = input.costReportedByProvider ? 'provider_reported' : 'supplied';
      } else if (input.estimatedCostUsd != null) {
        costAmount = input.estimatedCostUsd;
        costBasis = 'supplied';
        currency = 'USD';
      } else if (draft.inputTokens !== null && draft.outputTokens !== null) {
        const snapshots = await this.loadPricing(userId, input.provider, input.model);
        const price = priceFor(snapshots, input.provider, input.model, occurredAt);
        const calc = price ? calculateCost(draft, price) : null;
        if (calc) {
          costAmount = calc.amount;
          costBasis = 'calculated';
          currency = calc.currency;
          pricingId = calc.pricingId;
        }
      }
    }

    let created: EventRow;
    try {
      [created] = (await this.db
        .insert(aiUsageEvents)
        .values({
          userId, projectId, sessionId: draft.sessionId, handoffId: draft.handoffId, taskId: draft.taskId, provider: draft.provider, model: draft.model,
          measurementSource: draft.measurementSource, inputTokens: draft.inputTokens, outputTokens: draft.outputTokens, cachedTokens: draft.cachedTokens,
          reasoningTokens: draft.reasoningTokens, contextWindowMax: draft.contextWindowMax, contextUtilizationPct: draft.contextUtilizationPct,
          estimatedCostUsd: costAmount !== null && currency === 'USD' ? costAmount : null, costAmount, costBasis, currency, pricingId,
          confidence: draft.confidence, taskCategory: draft.taskCategory, occurredAt, durationMs: draft.durationMs, requestStatus: draft.requestStatus,
          retryCount: draft.retryCount, correctionCount: draft.correctionCount, recordOrigin: draft.recordOrigin, dedupeKey: input.dedupeKey ?? null,
        })
        .returning()) as [EventRow];
    } catch (err) {
      if (input.dedupeKey && isUniqueViolation(err)) {
        const [existing] = await this.db.select().from(aiUsageEvents).where(and(eq(aiUsageEvents.userId, userId), eq(aiUsageEvents.dedupeKey, input.dedupeKey))).limit(1);
        if (existing) return { record: toRecordDto(toUsageRow(existing)), duplicate: true };
      }
      throw err;
    }

    await this.auditService.record({
      userId, projectId, action: 'usage.event.record', resourceType: 'ai_usage_event', resourceId: created.id, outcome: 'success',
      requestId: meta.requestId ?? null, ipAddress: meta.ipAddress ?? null,
      metadata: { provider: draft.provider, model: draft.model, measurementSource: draft.measurementSource, origin: draft.recordOrigin }, // counts and names only: never prompts or code
    });
    try {
      await this.evaluateBudgets(userId, now);
    } catch (err) {
      this.logger.warn(`Budget evaluation failed after recording usage: ${err instanceof Error ? err.message : 'unknown'}`);
    }
    return { record: toRecordDto(toUsageRow(created)), duplicate: false };
  }

  /**
   * Records a request ContextBridge itself sent to a provider (a handoff dispatch).
   *  - Counts the provider's response carried are stored as `provider_reported` (exact).
   *  - If the response carried none, only the INPUT is estimated locally from the prompt text, labelled
   *    `tokenizer_estimate`; output stays unknown and no cost is invented.
   *  - A failed request records no counts at all.
   * Prompts and replies are never stored here: only counts, names and timings.
   */
  async recordManagedRequest(
    userId: string,
    meta: AuthRequestMeta,
    a: {
      projectId: string; taskId: string; handoffId: string; provider: string; model: string; status: 'succeeded' | 'failed';
      durationMs: number | null; usage: { inputTokens: number | null; outputTokens: number | null; cachedTokens: number | null; reasoningTokens: number | null } | null; promptText: string;
    },
  ): Promise<UsageRecordResultDto> {
    const [{ n } = { n: 0 }] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(aiUsageEvents)
      .where(and(eq(aiUsageEvents.userId, userId), eq(aiUsageEvents.taskId, a.taskId), eq(aiUsageEvents.provider, a.provider), eq(aiUsageEvents.recordOrigin, 'managed_request'), eq(aiUsageEvents.requestStatus, 'failed')));
    const reported = a.status === 'succeeded' && a.usage !== null && (a.usage.inputTokens !== null || a.usage.outputTokens !== null);
    const common = {
      projectId: a.projectId, taskId: a.taskId, handoffId: a.handoffId, provider: a.provider, model: a.model, requestStatus: a.status,
      durationMs: a.durationMs, retryCount: n, recordOrigin: 'managed_request' as const, dedupeKey: `handoff:${a.handoffId}`,
    };
    if (reported) {
      return this.recordEvent(userId, {
        ...common, measurementSource: 'provider_reported', inputTokens: a.usage!.inputTokens, outputTokens: a.usage!.outputTokens,
        cachedTokens: a.usage!.cachedTokens, reasoningTokens: a.usage!.reasoningTokens,
      }, meta);
    }
    return this.recordEvent(userId, {
      ...common, measurementSource: 'tokenizer_estimate',
      inputTokens: a.status === 'succeeded' ? estimateTokens(a.promptText) : null, outputTokens: null,
    }, meta);
  }

  async importEvents(userId: string, input: ImportUsageEventsPayload, meta: AuthRequestMeta): Promise<UsageImportResultDto> {
    const result: UsageImportResultDto = { created: 0, duplicates: 0, failed: [] };
    for (const [index, ev] of input.events.entries()) {
      try {
        const r = await this.recordEvent(userId, { ...ev, recordOrigin: ev.recordOrigin ?? 'manual_entry' }, meta, { origin: 'manual_entry' });
        if (r.duplicate) result.duplicates += 1;
        else result.created += 1;
      } catch (err) {
        const reason = err instanceof BadRequestException || err instanceof NotFoundException ? ((err.getResponse() as { message?: string }).message ?? err.message) : 'Could not record this event.';
        result.failed.push({ index, reason });
      }
    }
    return result;
  }

  // ---------------------------------------------------------------------------------------------
  // Pricing: append-only history
  // ---------------------------------------------------------------------------------------------

  private async loadPricing(userId: string, provider?: string, model?: string): Promise<PriceSnapshot[]> {
    const rows = await this.db.select().from(aiModelPricing).where(eq(aiModelPricing.userId, userId));
    return rows
      .filter((p) => (!provider || norm(p.provider) === norm(provider)) && (!model || norm(p.model) === norm(model)))
      .map(toPriceSnapshot);
  }

  async createPricing(userId: string, input: CreatePricingPayload, meta: AuthRequestMeta): Promise<PricingSnapshotDto> {
    const effectiveFrom = input.effectiveFrom ? new Date(input.effectiveFrom) : new Date();
    try {
      const [row] = await this.db
        .insert(aiModelPricing)
        .values({
          userId, provider: input.provider, model: input.model, inputPerMtok: input.inputPerMTok, outputPerMtok: input.outputPerMTok,
          cachedInputPerMtok: input.cachedInputPerMTok ?? null, reasoningPerMtok: input.reasoningPerMTok ?? null, currency: input.currency,
          effectiveFrom, source: input.source, note: input.note ?? '',
        })
        .returning();
      await this.auditService.record({
        userId, action: 'usage.pricing.create', resourceType: 'ai_model_pricing', resourceId: row!.id, outcome: 'success',
        requestId: meta.requestId ?? null, ipAddress: meta.ipAddress ?? null, metadata: { provider: input.provider, model: input.model },
      });
      return toPricingDto(row!);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException({ code: 'PRICING_ALREADY_EXISTS', message: 'A price for this model already exists with exactly this effective date. Prices are never edited: choose a later effective date for a new price.' });
      }
      throw err;
    }
  }

  async listPricing(userId: string): Promise<PricingSnapshotDto[]> {
    const rows = await this.db.select().from(aiModelPricing).where(eq(aiModelPricing.userId, userId)).orderBy(asc(aiModelPricing.provider), asc(aiModelPricing.model), desc(aiModelPricing.effectiveFrom));
    return rows.map(toPricingDto);
  }

  /** Prices events that have token counts but no cost, using the price in effect at each event's own time. Never changes an existing cost. */
  async calculateMissingCosts(userId: string, meta: AuthRequestMeta): Promise<CalculateCostsResultDto> {
    const unpriced = await this.db
      .select()
      .from(aiUsageEvents)
      .where(and(eq(aiUsageEvents.userId, userId), isNull(aiUsageEvents.costAmount), isNull(aiUsageEvents.estimatedCostUsd), isNull(aiUsageEvents.costBasis)));
    const snapshots = await this.loadPricing(userId);
    let priced = 0;
    const skipped = new Map<string, number>();
    const skip = (reason: string) => skipped.set(reason, (skipped.get(reason) ?? 0) + 1);
    for (const e of unpriced) {
      const row = toUsageRow(e);
      if (row.measurementSource === 'subscription_unmetered') { skip('Subscription usage is not API spend'); continue; }
      if (row.inputTokens === null || row.outputTokens === null) { skip('Token counts are missing'); continue; }
      const price = priceFor(snapshots, row.provider, row.model, row.occurredAt);
      if (!price) { skip('No price snapshot was in effect at the time of the request'); continue; }
      const calc = calculateCost(row, price);
      if (!calc) { skip('Cost could not be calculated'); continue; }
      await this.db
        .update(aiUsageEvents)
        .set({ costAmount: calc.amount, costBasis: 'calculated', pricingId: calc.pricingId, currency: calc.currency, estimatedCostUsd: calc.currency === 'USD' ? calc.amount : null })
        .where(and(eq(aiUsageEvents.id, e.id), isNull(aiUsageEvents.costAmount), isNull(aiUsageEvents.costBasis)));
      priced += 1;
    }
    await this.auditService.record({
      userId, action: 'usage.costs.calculate', resourceType: 'ai_usage_event', resourceId: userId, outcome: 'success',
      requestId: meta.requestId ?? null, ipAddress: meta.ipAddress ?? null, metadata: { priced },
    });
    return { priced, skipped: [...skipped.entries()].map(([reason, count]) => ({ reason, count })) };
  }

  // ---------------------------------------------------------------------------------------------
  // Budgets and alerts
  // ---------------------------------------------------------------------------------------------

  async createBudget(userId: string, input: CreateBudgetPayload, meta: AuthRequestMeta): Promise<BudgetDto> {
    if (input.projectId) await this.projectAccess.assertAccess(input.projectId, userId, 'viewer');
    const name = input.name ?? `${input.period === 'daily' ? 'Daily' : 'Monthly'} ${input.scope === 'all' ? 'total' : input.scope} budget`;
    const [row] = await this.db
      .insert(aiBudgets)
      .values({
        userId, name, period: input.period, scope: input.scope, projectId: input.scope === 'project' ? (input.projectId ?? null) : null,
        provider: input.scope === 'provider' ? (input.provider ?? null) : null, model: input.scope === 'model' ? (input.model ?? null) : null,
        metric: input.metric, limitValue: input.limit, currency: input.currency,
      })
      .returning();
    await this.auditService.record({
      userId, action: 'usage.budget.create', resourceType: 'ai_budget', resourceId: row!.id, outcome: 'success',
      requestId: meta.requestId ?? null, ipAddress: meta.ipAddress ?? null, metadata: { period: input.period, scope: input.scope, metric: input.metric },
    });
    await this.evaluateBudgets(userId, new Date());
    return toBudgetDto(row!);
  }

  private async ownBudget(userId: string, id: string): Promise<BudgetRow> {
    const [row] = await this.db.select().from(aiBudgets).where(and(eq(aiBudgets.id, id), eq(aiBudgets.userId, userId))).limit(1);
    if (!row) throw new NotFoundException({ code: 'BUDGET_NOT_FOUND', message: 'Budget not found' });
    return row;
  }

  async updateBudget(userId: string, id: string, input: UpdateBudgetPayload): Promise<BudgetDto> {
    await this.ownBudget(userId, id);
    const [row] = await this.db
      .update(aiBudgets)
      .set({ ...(input.name !== undefined ? { name: input.name } : {}), ...(input.limit !== undefined ? { limitValue: input.limit } : {}), ...(input.active !== undefined ? { active: input.active } : {}), updatedAt: new Date() })
      .where(eq(aiBudgets.id, id))
      .returning();
    return toBudgetDto(row!);
  }

  async deleteBudget(userId: string, id: string, meta: AuthRequestMeta): Promise<{ deleted: true }> {
    await this.ownBudget(userId, id);
    await this.db.delete(aiBudgets).where(eq(aiBudgets.id, id));
    await this.auditService.record({
      userId, action: 'usage.budget.delete', resourceType: 'ai_budget', resourceId: id, outcome: 'success',
      requestId: meta.requestId ?? null, ipAddress: meta.ipAddress ?? null,
    });
    return { deleted: true };
  }

  /** Computes every active budget and persists each newly reached threshold once per period. */
  async evaluateBudgets(userId: string, now: Date, preloadedRows?: UsageRow[]): Promise<UsageBudgetsDto> {
    const budgetRows = await this.db.select().from(aiBudgets).where(eq(aiBudgets.userId, userId)).orderBy(asc(aiBudgets.createdAt));
    const budgets = budgetRows.map(toBudgetDto);
    const active = budgets.filter((b) => b.active);
    let progress: Array<ReturnType<typeof evaluateBudget>> = [];
    if (active.length > 0) {
      const rows = preloadedRows ?? (await this.loadRows(userId));
      progress = active.map((b) => evaluateBudget(b, rows, now));
      for (const p of progress) {
        for (const threshold of p.crossed) {
          await this.db
            .insert(aiBudgetAlerts)
            .values({ budgetId: p.budget.id, userId, threshold, periodStart: new Date(p.periodStart), valueAtTrigger: p.spent })
            .onConflictDoNothing({ target: [aiBudgetAlerts.budgetId, aiBudgetAlerts.periodStart, aiBudgetAlerts.threshold] });
        }
      }
    }
    return { budgets, progress: progress.map(({ crossed: _crossed, ...rest }) => rest), alerts: await this.listAlerts(userId) };
  }

  async listAlerts(userId: string, limit = 50): Promise<BudgetAlertDto[]> {
    const rows = await this.db
      .select({ a: aiBudgetAlerts, b: aiBudgets })
      .from(aiBudgetAlerts)
      .innerJoin(aiBudgets, eq(aiBudgetAlerts.budgetId, aiBudgets.id))
      .where(eq(aiBudgetAlerts.userId, userId))
      .orderBy(desc(aiBudgetAlerts.triggeredAt))
      .limit(limit);
    return rows.map(({ a, b }) => ({
      id: a.id, budgetId: b.id, budgetName: b.name, threshold: a.threshold as BudgetAlertDto['threshold'], periodStart: a.periodStart.toISOString(),
      valueAtTrigger: a.valueAtTrigger, limit: b.limitValue, currency: b.currency, metric: b.metric as BudgetAlertDto['metric'],
      triggeredAt: a.triggeredAt.toISOString(), acknowledged: a.acknowledged,
    }));
  }

  async acknowledgeAlert(userId: string, id: string): Promise<{ acknowledged: true }> {
    const [row] = await this.db.update(aiBudgetAlerts).set({ acknowledged: true }).where(and(eq(aiBudgetAlerts.id, id), eq(aiBudgetAlerts.userId, userId))).returning({ id: aiBudgetAlerts.id });
    if (!row) throw new NotFoundException({ code: 'ALERT_NOT_FOUND', message: 'Alert not found' });
    return { acknowledged: true };
  }

  // ---------------------------------------------------------------------------------------------
  // Reading
  // ---------------------------------------------------------------------------------------------

  async loadRows(userId: string): Promise<UsageRow[]> {
    const rows = await this.db.select().from(aiUsageEvents).where(eq(aiUsageEvents.userId, userId)).orderBy(desc(aiUsageEvents.createdAt)).limit(MAX_ROWS);
    return rows.map(toUsageRow);
  }

  private filterOf(q: UsageAnalyticsQuery) {
    return { from: q.from ? new Date(q.from) : null, to: q.to ? new Date(q.to) : null, provider: q.provider ?? null, model: q.model ?? null, projectId: q.projectId ?? null, taskId: q.taskId ?? null, category: q.category ?? null };
  }

  async overview(userId: string, q: UsageAnalyticsQuery, now = new Date()): Promise<UsageOverviewDto> {
    const all = await this.loadRows(userId);
    const f = this.filterOf(q);
    const rows = applyFilter(all, f);
    const taskIds = [...new Set(all.map((r) => r.taskId).filter((x): x is string => x !== null))];
    const projectIds = [...new Set(all.map((r) => r.projectId).filter((x): x is string => x !== null))];
    const [taskRows, projectRows] = await Promise.all([
      taskIds.length ? this.db.select({ id: tasks.id, title: tasks.title }).from(tasks).where(inArray(tasks.id, taskIds)) : Promise.resolve([]),
      projectIds.length ? this.db.select({ id: projects.id, name: projects.name }).from(projects).where(inArray(projects.id, projectIds)) : Promise.resolve([]),
    ]);
    const taskTitle = new Map(taskRows.map((t) => [t.id, t.title]));
    const projectName = new Map(projectRows.map((p) => [p.id, p.name]));

    const sessionIds = [...new Set(rows.map((r) => r.sessionId).filter((x): x is string => x !== null))];
    const sessionRows = sessionIds.length ? await this.db.select({ id: aiSessions.id, title: aiSessions.title }).from(aiSessions).where(inArray(aiSessions.id, sessionIds)) : [];
    const sessionTitle = new Map(sessionRows.map((s) => [s.id, s.title]));

    const bm = await this.evaluateBudgets(userId, now, all);
    const noDate = applyFilter(all, { ...f, from: null, to: null });
    const totals = summarizeTotals(rows);
    const notes: string[] = [];
    if (totals.total.includesEstimates) notes.push('Some token counts are ESTIMATES (shown separately from exact counts).');
    if (totals.events > 0 && totals.costs.every((c) => c.eventsWithCost === 0)) notes.push('No event has a known cost. Add model prices under Pricing to calculate costs; nothing is invented.');
    const noCost = totals.costs.reduce((a, c) => a + c.eventsWithoutCost, 0);
    if (noCost > 0 && totals.costs.some((c) => c.eventsWithCost > 0)) notes.push(`${noCost} event(s) have no known cost and are not included in cost figures.`);
    if (rows.some((r) => r.measurementSource === 'subscription_unmetered')) notes.push('Subscription usage is not API spend, so it is never given a cost.');
    if (all.length >= MAX_ROWS) notes.push(`Only the most recent ${MAX_ROWS.toLocaleString('en-US')} events are analysed.`);

    return {
      range: { from: f.from?.toISOString() ?? null, to: f.to?.toISOString() ?? null, bucket: q.bucket }, filters: { provider: f.provider, model: f.model, projectId: f.projectId, taskId: f.taskId, category: (f.category as TaskCategory | null) ?? null },
      totals, series: buildSeries(rows, q.bucket, f.from, f.to ?? (f.from ? now : null)),
      byProvider: sortByWeight(groupRows(rows, (r) => r.provider.toLowerCase(), (_k, s) => s.provider)),
      byModel: sortByWeight(groupRows(rows, (r) => `${r.provider.toLowerCase()}/${r.model.toLowerCase()}`, (_k, s) => `${s.provider} / ${s.model}`, (s) => ({ provider: s.provider, model: s.model }))),
      byProject: sortByWeight(groupRows(rows.filter((r) => r.projectId), (r) => r.projectId!, (k) => projectName.get(k) ?? 'Unknown project')),
      byTask: sortByWeight(groupRows(rows.filter((r) => r.taskId), (r) => r.taskId!, (k) => taskTitle.get(k) ?? 'Unknown task')),
      topSessions: sortByWeight(groupRows(rows.filter((r) => r.sessionId), (r) => r.sessionId!, (k) => sessionTitle.get(k) ?? 'Unknown session')).slice(0, 10),
      topTasks: sortByWeight(groupRows(rows.filter((r) => r.taskId), (r) => r.taskId!, (k) => taskTitle.get(k) ?? 'Unknown task')).slice(0, 10),
      sourceMix: sourceMix(rows),
      recent: [...rows].sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime()).slice(0, 25).map(toRecordDto),
      budgets: bm.progress, alerts: bm.alerts, forecast: forecastMonth(noDate, now), trend: costTrend(noDate, now),
      options: {
        providers: [...new Set(all.map((r) => r.provider))].sort(), models: [...new Set(all.map((r) => r.model))].sort(),
        projects: projectIds.map((id) => ({ id, name: projectName.get(id) ?? 'Unknown project' })).sort((a, b) => a.name.localeCompare(b.name)),
        tasks: taskIds.map((id) => ({ id, title: taskTitle.get(id) ?? 'Unknown task' })).sort((a, b) => a.title.localeCompare(b.title)),
      },
      notes,
    };
  }

  async efficiency(userId: string, q: UsageAnalyticsQuery): Promise<UsageEfficiencyDto> {
    const all = await this.loadRows(userId);
    const events = applyFilter(all, { ...this.filterOf(q), category: null });
    const taskIds = [...new Set(events.map((e) => e.taskId).filter((x): x is string => x !== null))];
    const none = <T,>(): Promise<T[]> => Promise.resolve([]);
    const [taskRows, outcomeRows, overrideRows] = await Promise.all([
      taskIds.length ? this.db.select().from(tasks).where(inArray(tasks.id, taskIds)) : none<typeof tasks.$inferSelect>(),
      taskIds.length ? this.db.select().from(taskOutcomes).where(inArray(taskOutcomes.taskId, taskIds)) : none<typeof taskOutcomes.$inferSelect>(),
      taskIds.length ? this.db.select().from(aiTaskCategories).where(inArray(aiTaskCategories.taskId, taskIds)) : none<typeof aiTaskCategories.$inferSelect>(),
    ]);
    const sessionIds = [...new Set(events.map((e) => e.sessionId).filter((x): x is string => x !== null))];
    const turns = sessionIds.length
      ? await this.db
          .select({ sessionId: aiSessionTurns.sessionId, verdict: aiSessionTurns.acceptedOrRejected, n: sql<number>`count(*)::int` })
          .from(aiSessionTurns)
          .where(inArray(aiSessionTurns.sessionId, sessionIds))
          .groupBy(aiSessionTurns.sessionId, aiSessionTurns.acceptedOrRejected)
      : [];
    const acceptance = new Map<string, { sessionId: string; accepted: number; rejected: number }>();
    for (const t of turns) {
      const cur = acceptance.get(t.sessionId) ?? { sessionId: t.sessionId, accepted: 0, rejected: 0 };
      if (t.verdict === 'accepted') cur.accepted += t.n;
      else if (t.verdict === 'rejected') cur.rejected += t.n;
      acceptance.set(t.sessionId, cur);
    }
    const records = buildTaskRecords({
      events,
      tasks: taskRows.map((t) => ({ id: t.id, title: t.title, objective: t.objective, projectId: t.projectId, status: t.status })),
      outcomes: outcomeRows.map((o) => ({ taskId: o.taskId, outcome: o.outcome, createdAt: o.createdAt })),
      overrides: overrideRows.map((o) => ({ taskId: o.taskId, category: o.category as TaskCategory })),
      acceptance: [...acceptance.values()],
    }).filter((r) => !q.category || r.category === q.category);
    const result = analyzeEfficiency(records);
    const eventsWithoutTask = events.filter((e) => !e.taskId).length;
    if (eventsWithoutTask > 0) result.notes.push(`${eventsWithoutTask} usage event(s) are not linked to a task and cannot be included in task or model comparisons.`);
    result.excluded.tasksWithoutUsage = 0;
    return result;
  }

  async setTaskCategory(userId: string, taskId: string, input: SetTaskCategoryPayload, meta: AuthRequestMeta): Promise<{ taskId: string; category: TaskCategory | null }> {
    const [task] = await this.db.select({ id: tasks.id, projectId: tasks.projectId }).from(tasks).where(eq(tasks.id, taskId)).limit(1);
    if (!task) throw new NotFoundException({ code: 'TASK_NOT_FOUND', message: 'Task not found' });
    await this.projectAccess.assertAccess(task.projectId, userId, 'editor');
    if (input.category === null) {
      await this.db.delete(aiTaskCategories).where(eq(aiTaskCategories.taskId, taskId));
    } else {
      await this.db
        .insert(aiTaskCategories)
        .values({ taskId, userId, category: input.category })
        .onConflictDoUpdate({ target: aiTaskCategories.taskId, set: { category: input.category, userId, updatedAt: new Date() } });
    }
    await this.auditService.record({
      userId, projectId: task.projectId, action: 'usage.task.category', resourceType: 'task', resourceId: taskId, outcome: 'success',
      requestId: meta.requestId ?? null, ipAddress: meta.ipAddress ?? null, metadata: { category: input.category },
    });
    return { taskId, category: input.category };
  }
}
