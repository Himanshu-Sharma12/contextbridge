import {
  TASK_CATEGORIES,
  type CategoryEfficiencyDto,
  type ModelEfficiencyRowDto,
  type TaskCategory,
  type TaskSuccess,
  type TaskUsageRowDto,
  type UsageEfficiencyDto,
  type UsageRecommendationDto,
} from '@contextbridge/shared-types';
import { type UsageRow, resolveCost, tokenQuality, totalTokens } from './usage-core';

export const MIN_TASKS_PER_MODEL = 3;
/** A model must beat another by at least this much (relative) before it is called cheaper. */
const COST_GAP = 0.25;
/** Success rates closer than this are treated as equal: cost may then decide. */
const SUCCESS_TIE = 0.1;
/** The cheaper model must not be this much worse on success to be recommended. */
const SUCCESS_TOLERANCE = 0.05;

export const CATEGORY_LABEL: Record<TaskCategory | 'uncategorized', string> = {
  coding: 'Coding',
  debugging: 'Debugging',
  code_review: 'Code review',
  architecture_planning: 'Architecture and planning',
  research: 'Research',
  documentation: 'Documentation',
  testing: 'Testing',
  problem_solving: 'Problem solving',
  uncategorized: 'Uncategorized',
};

// ----- inputs ----------------------------------------------------------------------------------

export interface TaskInfo { id: string; title: string; objective: string; projectId: string | null; status: string }
export interface OutcomeInfo { taskId: string; outcome: string; createdAt: Date }
export interface CategoryOverride { taskId: string; category: TaskCategory }
export interface AcceptanceInfo { sessionId: string; accepted: number; rejected: number }

// ----- classification --------------------------------------------------------------------------

const KEYWORDS: Array<[TaskCategory, RegExp]> = [
  ['code_review', /\b(code[- ]?review|review (the )?(pr|pull request|diff|code)|pr review)\b/i],
  ['testing', /\b(tests?|testing|unit test|e2e|coverage|spec files?)\b/i],
  ['debugging', /\b(debug|bug|fix(es|ing)?|error|crash|exception|regression|broken)\b/i],
  ['documentation', /\b(docs?|documentation|readme|changelog|comments?)\b/i],
  ['architecture_planning', /\b(architecture|design|plan(ning)?|roadmap|rfc|spec(ification)?|schema design)\b/i],
  ['research', /\b(research|investigate|compare|evaluate|explore|spike|survey)\b/i],
  ['coding', /\b(implement|add|build|create|refactor|write|develop|feature|endpoint)\b/i],
];

/** A keyword guess from the task text. Always labelled "inferred" and never treated as certain. */
export function inferCategory(title: string, objective: string): TaskCategory | null {
  const text = `${title} ${objective}`;
  for (const [cat, re] of KEYWORDS) if (re.test(text)) return cat;
  return null;
}

/**
 * Whether a task succeeded. Strict on purpose: ONLY an explicit success outcome, or a task marked
 * completed, counts. Partial, failed, blocked, open and in-progress work is never a success.
 */
export function classifySuccess(task: Pick<TaskInfo, 'status'>, latestOutcome: string | null): { success: TaskSuccess; basis: string } {
  if (latestOutcome === 'success') return { success: 'success', basis: 'Outcome recorded: success.' };
  if (latestOutcome === 'partial') return { success: 'partial', basis: 'Outcome recorded: partial. Not counted as a success.' };
  if (latestOutcome === 'failure') return { success: 'failure', basis: 'Outcome recorded: failure.' };
  if (task.status === 'completed') return { success: 'success', basis: 'Task marked completed (no outcome recorded, so this is weaker evidence).' };
  if (task.status === 'failed') return { success: 'failure', basis: 'Task marked failed.' };
  return { success: 'incomplete', basis: `Task is ${task.status.replace('_', ' ')}: not finished, so not a success.` };
}

// ----- task records ----------------------------------------------------------------------------

export interface TaskRecord extends TaskUsageRowDto {
  provider: string | null;
  model: string | null;
  costKnownEvents: number;
  tokenKnownEvents: number;
  exactTokenEvents: number;
  failedRequests: number;
  accepted: number;
  rejected: number;
  maxContextPct: number | null;
  inputSizes: number[];
  cachedShare: number | null;
  statusOnlySuccess: boolean;
}

const median = (xs: number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const mean = (xs: number[]): number | null => (xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0) / xs.length);
const r2 = (n: number) => Number(n.toFixed(2));
const pct = (n: number) => `${Math.round(n * 100)}%`;

export function buildTaskRecords(args: {
  events: UsageRow[];
  tasks: TaskInfo[];
  outcomes: OutcomeInfo[];
  overrides: CategoryOverride[];
  acceptance: AcceptanceInfo[];
}): TaskRecord[] {
  const byTask = new Map<string, UsageRow[]>();
  for (const e of args.events) {
    if (!e.taskId) continue;
    const list = byTask.get(e.taskId) ?? [];
    list.push(e);
    byTask.set(e.taskId, list);
  }
  const latestOutcome = new Map<string, OutcomeInfo>();
  for (const o of args.outcomes) {
    const cur = latestOutcome.get(o.taskId);
    if (!cur || o.createdAt > cur.createdAt) latestOutcome.set(o.taskId, o);
  }
  const override = new Map(args.overrides.map((o) => [o.taskId, o.category]));
  const accept = new Map(args.acceptance.map((a) => [a.sessionId, a]));
  const records: TaskRecord[] = [];

  for (const task of args.tasks) {
    const events = byTask.get(task.id);
    if (!events || events.length === 0) continue;
    const modelCounts = new Map<string, { provider: string; model: string; requests: number }>();
    for (const e of events) {
      const k = `${e.provider}\u0000${e.model}`;
      const cur = modelCounts.get(k) ?? { provider: e.provider, model: e.model, requests: 0 };
      cur.requests += 1;
      modelCounts.set(k, cur);
    }
    const models = [...modelCounts.values()].sort((a, b) => b.requests - a.requests);
    const singleModel = models.length === 1;

    const tokenEvents = events.filter((e) => totalTokens(e) !== null && tokenQuality(e) !== 'unavailable');
    const tokens = tokenEvents.length === 0 ? null : tokenEvents.reduce((a, e) => a + (totalTokens(e) ?? 0), 0);
    const costByCurrency = new Map<string, number>();
    let costKnown = 0;
    for (const e of events) {
      const c = resolveCost(e);
      if (c.amount === null) continue;
      costKnown += 1;
      costByCurrency.set(c.currency, (costByCurrency.get(c.currency) ?? 0) + c.amount);
    }
    const durations = events.map((e) => e.durationMs).filter((d): d is number => d !== null);
    const retryReports = events.map((e) => e.retryCount).filter((d): d is number => d !== null);
    const correctionReports = events.map((e) => e.correctionCount).filter((d): d is number => d !== null);

    const reportedCats = new Map<TaskCategory, number>();
    for (const e of events) if (e.taskCategory) reportedCats.set(e.taskCategory, (reportedCats.get(e.taskCategory) ?? 0) + 1);
    const topReported = [...reportedCats.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    const manual = override.get(task.id) ?? null;
    const inferred = inferCategory(task.title, task.objective);
    const category = manual ?? topReported ?? inferred;
    const categorySource: TaskRecord['categorySource'] = manual ? 'manual' : topReported ? 'reported' : inferred ? 'inferred' : 'none';

    const outcome = latestOutcome.get(task.id)?.outcome ?? null;
    const { success, basis } = classifySuccess(task, outcome);

    let accepted = 0, rejected = 0;
    for (const sid of new Set(events.map((e) => e.sessionId).filter((s): s is string => s !== null))) {
      const a = accept.get(sid);
      if (a) { accepted += a.accepted; rejected += a.rejected; }
    }
    const inputs = events.map((e) => e.inputTokens).filter((n): n is number => n !== null);
    const cachedSum = events.reduce((a, e) => a + (e.cachedTokens ?? 0), 0);
    const inputSum = inputs.reduce((a, b) => a + b, 0);
    const ctx = events.map((e) => e.contextUtilizationPct).filter((n): n is number => n !== null);

    records.push({
      taskId: task.id, title: task.title, projectId: task.projectId, category, categorySource, success, successBasis: basis,
      requests: events.length, totalTokens: tokens,
      costs: [...costByCurrency.entries()].map(([currency, amount]) => ({ currency, amount: Number(amount.toFixed(6)) })),
      models: models.map(({ provider, model, requests }) => ({ provider, model, requests })), singleModel,
      durationMs: durations.length === 0 ? null : durations.reduce((a, b) => a + b, 0),
      retries: retryReports.length === 0 ? null : retryReports.reduce((a, b) => a + b, 0),
      corrections: correctionReports.length === 0 ? null : correctionReports.reduce((a, b) => a + b, 0),
      flagged: false,
      provider: singleModel ? models[0]!.provider : null, model: singleModel ? models[0]!.model : null,
      costKnownEvents: costKnown, tokenKnownEvents: tokenEvents.length,
      exactTokenEvents: events.filter((e) => tokenQuality(e) === 'exact').length,
      failedRequests: events.filter((e) => e.requestStatus === 'failed').length,
      accepted, rejected, maxContextPct: ctx.length === 0 ? null : Math.max(...ctx),
      inputSizes: inputs, cachedShare: inputSum > 0 ? cachedSum / inputSum : null,
      statusOnlySuccess: success === 'success' && outcome === null,
    });
  }
  return records;
}

// ----- per-model rows --------------------------------------------------------------------------

function modelRow(provider: string, model: string, recs: TaskRecord[], min: number): ModelEfficiencyRowDto {
  const count = (s: TaskSuccess) => recs.filter((r) => r.success === s).length;
  const success = count('success');
  const withTokens = recs.filter((r) => r.totalTokens !== null);
  // Cost is only averaged over tasks whose every request has a known cost, in ONE currency.
  const complete = recs.filter((r) => r.costKnownEvents === r.requests && r.costs.length === 1);
  const currencies = new Set(complete.map((r) => r.costs[0]!.currency));
  const currency = currencies.size === 1 ? [...currencies][0]! : null;
  const priced = currency ? complete.filter((r) => r.costs[0]!.currency === currency) : [];
  const totalCost = priced.reduce((a, r) => a + r.costs[0]!.amount, 0);
  const durs = recs.map((r) => r.durationMs).filter((d): d is number => d !== null);
  const retries = recs.map((r) => r.retries).filter((d): d is number => d !== null);
  const corrs = recs.map((r) => r.corrections).filter((d): d is number => d !== null);
  const acc = recs.reduce((a, r) => a + r.accepted, 0);
  const rej = recs.reduce((a, r) => a + r.rejected, 0);
  const requests = recs.reduce((a, r) => a + r.requests, 0);
  const exactEvents = recs.reduce((a, r) => a + r.exactTokenEvents, 0);
  const totalTokensAll = withTokens.reduce((a, r) => a + (r.totalTokens ?? 0), 0);
  // Wasted spend counts: cost per success divides ALL priced spend (failed tasks included) by successes,
  // but only when every task of the model is priced, otherwise the figure would flatter the model.
  const allPriced = priced.length === recs.length && recs.length > 0;
  const caveats: string[] = [];
  if (recs.length < min) caveats.push(`Only ${recs.length} comparable task(s); at least ${min} are needed before ranking.`);
  if (priced.length < recs.length) caveats.push(`${recs.length - priced.length} task(s) have an unavailable or incomplete cost and are left out of cost figures.`);
  if (withTokens.length < recs.length) caveats.push(`${recs.length - withTokens.length} task(s) have no token counts.`);
  if (requests > 0 && exactEvents / requests < 0.5) caveats.push('Most token counts are estimates.');
  const statusOnly = recs.filter((r) => r.statusOnlySuccess).length;
  if (statusOnly > 0) caveats.push(`${statusOnly} success(es) rest on the task status alone (no outcome recorded).`);
  return {
    provider, model, tasks: recs.length, success, partial: count('partial'), failure: count('failure'), incomplete: count('incomplete'),
    successRate: recs.length === 0 ? null : Number((success / recs.length).toFixed(3)),
    avgTokensPerTask: withTokens.length === 0 ? null : Math.round(totalTokensAll / withTokens.length),
    avgCostPerTask: priced.length === 0 ? null : Number((totalCost / priced.length).toFixed(6)),
    costPerSuccess: allPriced && success > 0 ? Number((totalCost / success).toFixed(6)) : null,
    tokensPerSuccess: withTokens.length === recs.length && success > 0 ? Math.round(totalTokensAll / success) : null,
    currency,
    avgDurationMs: durs.length === 0 ? null : Math.round(durs.reduce((a, b) => a + b, 0) / durs.length),
    avgRetries: retries.length === 0 ? null : r2(retries.reduce((a, b) => a + b, 0) / retries.length),
    avgCorrections: corrs.length === 0 ? null : r2(corrs.reduce((a, b) => a + b, 0) / corrs.length),
    acceptanceRate: acc + rej === 0 ? null : Number((acc / (acc + rej)).toFixed(3)),
    requests, exactShare: requests === 0 ? 0 : Number((exactEvents / requests).toFixed(3)),
    sampleSufficient: recs.length >= min, caveats,
  };
}

/**
 * Orders models that have enough tasks. Success comes first: a model is never ranked higher just
 * because it used fewer tokens. Cost per success (or tokens per success when no prices exist)
 * only breaks ties between models whose success rates are within SUCCESS_TIE of each other.
 */
export function rankModels(rows: ModelEfficiencyRowDto[]): ModelEfficiencyRowDto[] {
  const eligible = rows.filter((r) => r.sampleSufficient);
  const costKey = (r: ModelEfficiencyRowDto) => r.costPerSuccess ?? Number.POSITIVE_INFINITY;
  const tokKey = (r: ModelEfficiencyRowDto) => r.tokensPerSuccess ?? Number.POSITIVE_INFINITY;
  const useCost = eligible.every((r) => r.costPerSuccess !== null) && new Set(eligible.map((r) => r.currency)).size === 1;
  return [...eligible].sort((a, b) => {
    const sa = a.successRate ?? 0, sb = b.successRate ?? 0;
    if (Math.abs(sa - sb) > SUCCESS_TIE) return sb - sa;
    const eff = useCost ? costKey(a) - costKey(b) : tokKey(a) - tokKey(b);
    if (eff !== 0 && Number.isFinite(eff)) return eff;
    const quality = (a.avgRetries ?? 0) + (a.avgCorrections ?? 0) - ((b.avgRetries ?? 0) + (b.avgCorrections ?? 0));
    if (quality !== 0) return quality;
    return sb - sa || (a.avgDurationMs ?? Infinity) - (b.avgDurationMs ?? Infinity);
  });
}

const money = (n: number | null, cur: string | null) => (n === null ? 'unavailable' : `${n.toFixed(n < 1 ? 4 : 2)} ${cur ?? ''}`.trim());

function basisText(r: ModelEfficiencyRowDto): string {
  const parts = [`success ${r.successRate === null ? 'n/a' : pct(r.successRate)} over ${r.tasks} tasks`];
  parts.push(r.costPerSuccess !== null ? `${money(r.costPerSuccess, r.currency)} per success` : r.tokensPerSuccess !== null ? `${r.tokensPerSuccess.toLocaleString('en-US')} tokens per success` : 'cost per success unavailable');
  if (r.avgCorrections !== null) parts.push(`${r.avgCorrections} corrections/task`);
  if (r.avgRetries !== null) parts.push(`${r.avgRetries} retries/task`);
  return parts.join(' · ');
}

// ----- the analysis ----------------------------------------------------------------------------

export function analyzeEfficiency(records: TaskRecord[], opts: { minTasksPerModel?: number } = {}): UsageEfficiencyDto {
  const min = opts.minTasksPerModel ?? MIN_TASKS_PER_MODEL;
  const mixed = records.filter((r) => !r.singleModel);
  const single = records.filter((r) => r.singleModel && r.provider && r.model);
  const notes: string[] = [
    'Models are compared only on tasks of the SAME category, and only on tasks that used a single model.',
    'Incomplete, partial and failed tasks are never counted as successes; their spend still counts against the model.',
    'Fewer tokens does not rank a model higher: success comes first, then cost per success.',
  ];
  const categories: CategoryEfficiencyDto[] = [];
  const recommendations: UsageRecommendationDto[] = [];
  const catKeys: Array<TaskCategory | 'uncategorized'> = [...TASK_CATEGORIES, 'uncategorized'];

  for (const key of catKeys) {
    const inCat = single.filter((r) => (key === 'uncategorized' ? r.category === null : r.category === key));
    if (inCat.length === 0) continue;
    const inferredShare = inCat.filter((r) => r.categorySource === 'inferred').length / inCat.length;
    const byModel = new Map<string, TaskRecord[]>();
    for (const r of inCat) {
      const k = `${r.provider}\u0000${r.model}`;
      byModel.set(k, [...(byModel.get(k) ?? []), r]);
    }
    const rows = [...byModel.entries()].map(([k, recs]) => modelRow(k.split('\u0000')[0]!, k.split('\u0000')[1]!, recs, min)).sort((a, b) => b.tasks - a.tasks);
    const ranked = rankModels(rows);
    const comparable = key !== 'uncategorized' && ranked.length >= 2;
    let reason: string;
    if (key === 'uncategorized') reason = 'These tasks have no category, so they cannot be compared. Set a category on the task to include them.';
    else if (rows.length < 2) reason = `Only one model has been used for ${CATEGORY_LABEL[key].toLowerCase()} tasks, so there is nothing to compare.`;
    else if (ranked.length < 2) reason = `At least two models need ${min}+ comparable tasks each. Counts: ${rows.map((r) => `${r.model} ${r.tasks}`).join(', ')}.`;
    else reason = `${ranked.length} models have at least ${min} comparable tasks each.`;
    categories.push({
      category: key, label: CATEGORY_LABEL[key], tasksConsidered: inCat.length, inferredCategoryShare: Number(inferredShare.toFixed(2)),
      models: rows, comparable, reason,
      ranking: comparable ? ranked.map((r, i) => ({ rank: i + 1, provider: r.provider, model: r.model, basis: basisText(r) })) : [],
    });

    if (key !== 'uncategorized' && !comparable && rows.length >= 2) {
      recommendations.push({
        id: `collect_more_data:${key}`, kind: 'collect_more_data', title: `Not enough ${CATEGORY_LABEL[key].toLowerCase()} data to compare models`,
        detail: `${reason} No recommendation is made until the samples are large enough.`,
        evidence: rows.map((r) => ({ label: `${r.provider}/${r.model}`, value: `${r.tasks} task(s)` })),
        confidence: 'high', subject: { category: key }, action: 'suggestion_only',
      });
    }
    if (comparable) {
      for (const rec of modelRecommendations(key, ranked, rows, inferredShare)) recommendations.push(rec);
    }
  }

  // Unusually heavy tasks, retry-heavy tasks and context signals (all from token/count metadata only).
  const flagged = flagHighUsage(records, recommendations);
  contextRecommendations(records, recommendations);
  const tasks = records.map((r) => ({ ...r, flagged: flagged.has(r.taskId) })).map(stripRecord)
    .sort((a, b) => Number(b.flagged) - Number(a.flagged) || (b.totalTokens ?? 0) - (a.totalTokens ?? 0));

  return {
    categories, tasks, recommendations: dedupeRecs(recommendations), minimumTasksPerModel: min,
    excluded: { mixedModelTasks: mixed.length, tasksWithoutUsage: 0 }, notes,
  };
}

const stripRecord = (r: TaskRecord): TaskUsageRowDto => ({
  taskId: r.taskId, title: r.title, projectId: r.projectId, category: r.category, categorySource: r.categorySource, success: r.success, successBasis: r.successBasis,
  requests: r.requests, totalTokens: r.totalTokens, costs: r.costs, models: r.models, singleModel: r.singleModel,
  durationMs: r.durationMs, retries: r.retries, corrections: r.corrections, flagged: r.flagged,
});

const dedupeRecs = (recs: UsageRecommendationDto[]) => {
  const seen = new Set<string>();
  return recs.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)));
};

const capConfidence = (c: UsageRecommendationDto['confidence'], inferredShare: number): UsageRecommendationDto['confidence'] =>
  inferredShare > 0.5 && c === 'high' ? 'medium' : c;

function modelRecommendations(key: TaskCategory, ranked: ModelEfficiencyRowDto[], all: ModelEfficiencyRowDto[], inferredShare: number): UsageRecommendationDto[] {
  const out: UsageRecommendationDto[] = [];
  const best = ranked[0]!;
  const mostUsed = [...all].sort((a, b) => b.tasks - a.tasks)[0]!;
  const label = CATEGORY_LABEL[key].toLowerCase();
  for (const other of ranked.slice(1)) {
    const sBest = best.successRate ?? 0, sOther = other.successRate ?? 0;
    if (sBest < sOther - SUCCESS_TOLERANCE) continue; // never recommend a model that succeeds less
    const useCost = best.costPerSuccess !== null && other.costPerSuccess !== null && best.currency === other.currency;
    const a = useCost ? best.costPerSuccess! : best.tokensPerSuccess;
    const b = useCost ? other.costPerSuccess! : other.tokensPerSuccess;
    if (a === null || b === null || b <= 0) continue;
    const gap = (b - a) / b;
    if (gap < COST_GAP) continue;
    // corrections / retries must not be materially worse
    const worse = (x: number | null, y: number | null) => x !== null && y !== null && y > 0 && x > y * 1.25 + 0.01;
    if (worse(best.avgCorrections, other.avgCorrections) || worse(best.avgRetries, other.avgRetries)) continue;
    const n = Math.min(best.tasks, other.tasks);
    let confidence: UsageRecommendationDto['confidence'] = n >= 8 ? 'high' : n >= 5 ? 'medium' : 'low';
    confidence = capConfidence(confidence, inferredShare);
    if (best.exactShare < 0.5 || other.exactShare < 0.5) confidence = confidence === 'high' ? 'medium' : 'low';
    const metric = useCost ? 'cost per success' : 'tokens per success';
    const fmt = (v: number) => (useCost ? money(v, best.currency) : v.toLocaleString('en-US'));
    const cheaperSuffices = other.provider === mostUsed.provider && other.model === mostUsed.model;
    out.push({
      id: `${cheaperSuffices ? 'cheaper' : 'prefer'}:${key}:${best.provider}/${best.model}>${other.provider}/${other.model}`,
      kind: cheaperSuffices ? 'cheaper_model_may_suffice' : 'prefer_model',
      title: cheaperSuffices
        ? `${best.model} may be enough for ${label} tasks (you mostly use ${other.model})`
        : `${best.model} looks more efficient than ${other.model} for ${label} tasks`,
      detail: `On comparable ${label} tasks ${best.model} succeeded ${best.successRate === null ? 'n/a' : pct(best.successRate)} of the time versus ${other.successRate === null ? 'n/a' : pct(other.successRate)} for ${other.model}, at ${Math.round(gap * 100)}% lower ${metric}. This is a suggestion from your own history: nothing was changed, and no setting or model will be switched for you.`,
      evidence: [
        { label: `${best.model}: tasks / success`, value: `${best.tasks} / ${best.successRate === null ? 'n/a' : pct(best.successRate)}` },
        { label: `${other.model}: tasks / success`, value: `${other.tasks} / ${other.successRate === null ? 'n/a' : pct(other.successRate)}` },
        { label: `${best.model}: ${metric}`, value: fmt(a) },
        { label: `${other.model}: ${metric}`, value: fmt(b) },
        { label: 'Corrections per task', value: `${best.avgCorrections ?? 'unknown'} vs ${other.avgCorrections ?? 'unknown'}` },
        { label: 'Retries per task', value: `${best.avgRetries ?? 'unknown'} vs ${other.avgRetries ?? 'unknown'}` },
      ],
      confidence, subject: { category: key, provider: best.provider, model: best.model }, action: 'suggestion_only',
    });
  }
  return out.slice(0, 2);
}

function flagHighUsage(records: TaskRecord[], out: UsageRecommendationDto[]): Set<string> {
  const flagged = new Set<string>();
  const groups = new Map<string, TaskRecord[]>();
  for (const r of records) groups.set(r.category ?? 'uncategorized', [...(groups.get(r.category ?? 'uncategorized') ?? []), r]);
  for (const [cat, recs] of groups) {
    const tokenVals = recs.map((r) => r.totalTokens).filter((n): n is number => n !== null);
    if (tokenVals.length < 5) continue; // not enough similar tasks to call anything unusual
    const med = median(tokenVals)!;
    for (const r of recs) {
      if (r.totalTokens === null || r.totalTokens < 5000) continue;
      if (r.totalTokens >= med * 3) {
        flagged.add(r.taskId);
        out.push({
          id: `high_usage_task:${r.taskId}`, kind: 'high_usage_task', title: `"${r.title}" used unusually many tokens`,
          detail: `This task used ${r.totalTokens.toLocaleString('en-US')} tokens, ${(r.totalTokens / med).toFixed(1)}x the median of ${med.toLocaleString('en-US')} for ${CATEGORY_LABEL[cat as TaskCategory | 'uncategorized'].toLowerCase()} tasks (${tokenVals.length} tasks compared). Check whether context was resent or the task should be split.`,
          evidence: [
            { label: 'Task tokens', value: r.totalTokens.toLocaleString('en-US') },
            { label: 'Category median', value: med.toLocaleString('en-US') },
            { label: 'Requests', value: String(r.requests) },
            ...(r.costs[0] ? [{ label: 'Cost', value: `${r.costs[0].amount} ${r.costs[0].currency}` }] : []),
          ],
          confidence: tokenVals.length >= 8 ? 'high' : 'medium', subject: { taskId: r.taskId, category: cat }, action: 'suggestion_only',
        });
      }
    }
    const costVals = recs.filter((r) => r.costKnownEvents === r.requests && r.costs.length === 1).map((r) => r.costs[0]!.amount);
    const medCost = costVals.length >= 5 ? median(costVals) : null;
    if (medCost && medCost > 0) {
      for (const r of recs) {
        if (r.costKnownEvents === r.requests && r.costs.length === 1 && r.costs[0]!.amount >= medCost * 3 && !flagged.has(r.taskId)) {
          flagged.add(r.taskId);
          out.push({
            id: `high_usage_task:${r.taskId}`, kind: 'high_usage_task', title: `"${r.title}" cost unusually much`,
            detail: `This task cost ${r.costs[0]!.amount} ${r.costs[0]!.currency}, ${(r.costs[0]!.amount / medCost).toFixed(1)}x the category median of ${medCost.toFixed(4)}.`,
            evidence: [{ label: 'Task cost', value: `${r.costs[0]!.amount} ${r.costs[0]!.currency}` }, { label: 'Category median', value: medCost.toFixed(4) }],
            confidence: 'medium', subject: { taskId: r.taskId, category: cat }, action: 'suggestion_only',
          });
        }
      }
    }
  }
  return flagged;
}

function contextRecommendations(records: TaskRecord[], out: UsageRecommendationDto[]): void {
  for (const r of records) {
    // Same-sized large inputs re-sent over several requests with almost no caching.
    if (r.inputSizes.length >= 3) {
      const m = mean(r.inputSizes)!;
      const spread = Math.max(...r.inputSizes) - Math.min(...r.inputSizes);
      if (m >= 2000 && spread / m <= 0.15 && (r.cachedShare ?? 0) < 0.1) {
        const repeated = Math.round(m * (r.inputSizes.length - 1));
        out.push({
          id: `repeated_context:${r.taskId}`, kind: 'repeated_context', title: `"${r.title}" re-sent about the same context ${r.inputSizes.length} times`,
          detail: `Each of ${r.inputSizes.length} requests sent roughly ${Math.round(m).toLocaleString('en-US')} input tokens with little or no caching, so about ${repeated.toLocaleString('en-US')} input tokens may have been repeated. A compressed handoff or prompt caching could reduce this. This is inferred from token counts only; message contents were not read.`,
          evidence: [
            { label: 'Requests', value: String(r.inputSizes.length) },
            { label: 'Average input tokens', value: Math.round(m).toLocaleString('en-US') },
            { label: 'Spread between requests', value: `${Math.round((spread / m) * 100)}%` },
            { label: 'Cached share of input', value: r.cachedShare === null ? 'unknown' : pct(r.cachedShare) },
          ],
          confidence: 'medium', subject: { taskId: r.taskId }, action: 'suggestion_only',
        });
      }
    }
    if (r.maxContextPct !== null && r.maxContextPct >= 80) {
      out.push({
        id: `compress_context:${r.taskId}`, kind: 'compress_context', title: `"${r.title}" used ${Math.round(r.maxContextPct)}% of the context window`,
        detail: 'A request came close to the model\'s context limit. Compressing the context (fewer files, a shorter handoff) keeps quality and cost down and avoids truncation.',
        evidence: [{ label: 'Peak context utilisation', value: `${Math.round(r.maxContextPct)}%` }, { label: 'Requests', value: String(r.requests) }],
        confidence: 'high', subject: { taskId: r.taskId }, action: 'suggestion_only',
      });
    }
    const churn = (r.retries ?? 0) + (r.corrections ?? 0) + r.failedRequests;
    if (churn >= 3) {
      out.push({
        id: `retry_heavy:${r.taskId}`, kind: 'retry_heavy', title: `"${r.title}" needed many retries or corrections`,
        detail: `${churn} retries, corrections or failed requests were recorded. A different model, a clearer task description, or smaller steps may help.`,
        evidence: [
          { label: 'Retries', value: r.retries === null ? 'unknown' : String(r.retries) },
          { label: 'Corrections', value: r.corrections === null ? 'unknown' : String(r.corrections) },
          { label: 'Failed requests', value: String(r.failedRequests) },
        ],
        confidence: 'medium', subject: { taskId: r.taskId }, action: 'suggestion_only',
      });
    }
  }
}
