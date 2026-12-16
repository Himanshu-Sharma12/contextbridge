import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { aiBudgetAlerts, aiModelPricing, aiUsageEvents, auditLogs } from '../src/database/schema';
import { type TestApp, addMember, bootApp, client, createProject, expectConnectedToTestDatabase, registerUser } from './helpers/working-state-fixtures';

/** A fake local model server: lets the test control exactly what usage metadata a provider returns. */
let fakeMode: 'counts' | 'no_counts' | 'error' = 'counts';
let fake: Server;
let fakePort = 0;
let fakeCalls = 0;

const base = '/usage/analytics';
const T = (daysAgo: number, hour = 9) => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() - daysAgo, hour)).toISOString();

describe('Step 6: AI usage and model efficiency analytics (real PostgreSQL)', () => {
  let t: TestApp;

  beforeAll(async () => {
    fake = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        if (req.url?.startsWith('/api/tags')) {
          res.setHeader('Content-Type', 'application/json');
          return void res.end(JSON.stringify({ models: [{ name: 'fake-llm' }] }));
        }
        fakeCalls += 1;
        if (fakeMode === 'error') {
          res.statusCode = 500;
          return void res.end('boom');
        }
        res.setHeader('Content-Type', 'application/json');
        const reply = { message: { content: 'Here is the answer to your handoff.' } };
        res.end(JSON.stringify(fakeMode === 'counts' ? { ...reply, prompt_eval_count: 321, eval_count: 54 } : reply));
      });
    });
    await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
    fakePort = (fake.address() as AddressInfo).port;
    t = await bootApp({ OLLAMA_BASE_URL: `http://127.0.0.1:${fakePort}`, OLLAMA_CHAT_MODEL: 'fake-llm' });
  });
  afterAll(async () => {
    await t.close();
    await new Promise((r) => fake.close(r));
  });

  it('runs against the dedicated test database, never the development one', async () => {
    await expectConnectedToTestDatabase(t);
  });

  async function setup(label: string) {
    const u = await registerUser(t, label);
    const api = client(t, u.token);
    const projectId = await createProject(t, u.token, label);
    return { u, api, projectId };
  }
  const makeTask = async (api: ReturnType<typeof client>, projectId: string, title: string, status = 'completed') => {
    const created = (await api.post('/handoffs', { projectId, taskTitle: title, objective: `Objective of ${title}`, provider: 'manual_copy', renderedPrompt: `Prompt for ${title}, long enough.` }).expect(201)).body.data;
    const id = created.task.id as string;
    if (status !== 'in_progress') await api.patch(`/projects/${projectId}/working-state/tasks/${id}`, { status }).expect(200);
    return id;
  };

  // ---------------------------------------------------------------------------------------------
  describe('access control and validation', () => {
    it('requires authentication and keeps every user\'s usage private', async () => {
      const request = (await import('supertest')).default;
      await request(t.app.getHttpServer()).get(`/api/v1${base}/overview`).expect(401);
      await request(t.app.getHttpServer()).post(`/api/v1${base}/events`).send({}).expect(401);

      const a = await setup('acl-a');
      const b = await setup('acl-b');
      await a.api.post(`${base}/events`, { provider: 'zz-private', model: 'zz-model', measurementSource: 'provider_reported', inputTokens: 10, outputTokens: 5 }).expect(201);
      const mine = (await a.api.get(`${base}/overview`).expect(200)).body.data;
      const theirs = (await b.api.get(`${base}/overview`).expect(200)).body.data;
      expect(mine.options.providers).toContain('zz-private');
      expect(theirs.options.providers).not.toContain('zz-private');
      expect(theirs.totals.events).toBe(0);
      // budgets, pricing and alerts are private too
      await a.api.post('/usage/pricing', { provider: 'zz-private', model: 'zz-model', inputPerMTok: 1, outputPerMTok: 2 }).expect(201);
      expect((await b.api.get('/usage/pricing').expect(200)).body.data).toEqual([]);
      const budget = (await a.api.post('/usage/budgets', { period: 'monthly', limit: 5 }).expect(201)).body.data;
      await b.api.patch(`/usage/budgets/${budget.id}`, { limit: 1 }).expect(404);
      await b.api.delete(`/usage/budgets/${budget.id}`).expect(404);
      expect((await b.api.get('/usage/budgets').expect(200)).body.data.budgets).toEqual([]);
    });

    it('rejects events for projects or tasks the user cannot edit, and future or malformed events', async () => {
      const owner = await setup('acl-own');
      const outsider = await registerUser(t, 'acl-out');
      const viewer = await registerUser(t, 'acl-view');
      await addMember(t, owner.u.token, owner.projectId, viewer.id, 'viewer');
      const taskId = await makeTask(owner.api, owner.projectId, 'Task for access');
      const ev = { provider: 'p', model: 'm', measurementSource: 'provider_reported', inputTokens: 1, outputTokens: 1 };
      await client(t, outsider.token).post(`${base}/events`, { ...ev, projectId: owner.projectId }).expect(403);
      await client(t, outsider.token).post(`${base}/events`, { ...ev, taskId }).expect(403);
      await client(t, viewer.token).post(`${base}/events`, { ...ev, taskId }).expect(403); // viewers cannot write
      await client(t, outsider.token).put(`/usage/tasks/${taskId}/category`, { category: 'coding' }).expect(403);
      await client(t, viewer.token).put(`/usage/tasks/${taskId}/category`, { category: 'coding' }).expect(403);
      const future = await owner.api.post(`${base}/events`, { ...ev, occurredAt: new Date(Date.now() + 3600_000).toISOString() });
      expect(future.status).toBe(400);
      expect(JSON.stringify(future.body)).toContain('USAGE_OCCURRED_IN_FUTURE');
      await owner.api.post(`${base}/events`, { ...ev, inputTokens: -5 }).expect(400);
      await owner.api.post(`${base}/events`, { ...ev, measurementSource: 'guessed' }).expect(400);
      await owner.api.post(`${base}/events`, { ...ev, taskCategory: 'napping' }).expect(400);
      await owner.api.post(`${base}/events`, { ...ev, taskId: '00000000-0000-4000-8000-000000000000' }).expect(404);
      const otherProject = await createProject(t, owner.u.token, 'Other');
      await owner.api.post(`${base}/events`, { ...ev, taskId, projectId: otherProject }).expect(400); // task belongs to a different project
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('recording: exact vs estimated vs unavailable', () => {
    it('labels each record\'s token quality, source, confidence and cost quality', async () => {
      const { api } = await setup('rec-quality');
      const post = async (body: Record<string, unknown>) => (await api.post(`${base}/events`, { provider: 'p', model: 'm', ...body }).expect(201)).body.data.record;

      const exact = await post({ measurementSource: 'provider_reported', inputTokens: 1000, outputTokens: 200, requestStatus: 'succeeded', durationMs: 850 });
      expect(exact).toMatchObject({ tokenQuality: 'exact', confidence: 1, totalTokens: 1200, costBasis: 'unavailable', costQuality: 'unavailable', costAmount: null, durationMs: 850, requestStatus: 'succeeded', recordOrigin: 'api' });
      expect(exact.note).toMatch(/No cost is known/);

      const estimate = await post({ measurementSource: 'tokenizer_estimate', inputTokens: 500, outputTokens: 100 });
      expect(estimate).toMatchObject({ tokenQuality: 'estimated', confidence: 0.65, requestStatus: 'unknown' });
      expect(estimate.note).toMatch(/ESTIMATED from text length, not exact/);

      const imported = await post({ measurementSource: 'imported_metadata', inputTokens: 40, outputTokens: 10, recordOrigin: 'manual_entry' });
      expect(imported).toMatchObject({ tokenQuality: 'exact', confidence: 0.9, recordOrigin: 'manual_entry' });

      const unmetered = await post({ measurementSource: 'subscription_unmetered', costAmount: 20 });
      expect(unmetered).toMatchObject({ tokenQuality: 'unavailable', inputTokens: null, totalTokens: null, costAmount: null, costBasis: 'unavailable' });
      expect(unmetered.note).toMatch(/Subscription usage is not API spend/);

      const nothing = await post({ measurementSource: 'provider_reported' });
      expect(nothing).toMatchObject({ tokenQuality: 'unavailable', totalTokens: null, inputTokens: null, outputTokens: null });
    });

    it('records cost as supplied, provider-reported, or unavailable — never invented', async () => {
      const { api } = await setup('rec-cost');
      const post = async (body: Record<string, unknown>) => (await api.post(`${base}/events`, { provider: 'p', model: 'm', measurementSource: 'provider_reported', inputTokens: 1000, outputTokens: 1000, ...body }).expect(201)).body.data.record;
      expect(await post({ costAmount: 0.5 })).toMatchObject({ costAmount: 0.5, costBasis: 'supplied', costQuality: 'supplied', costCurrency: 'USD' });
      expect(await post({ costAmount: 0.7, costReportedByProvider: true })).toMatchObject({ costBasis: 'provider_reported', costQuality: 'provider_reported' });
      expect(await post({ costAmount: 3, costCurrency: 'eur' })).toMatchObject({ costCurrency: 'EUR', costBasis: 'supplied' });
      expect(await post({ estimatedCostUsd: 0.25 })).toMatchObject({ costAmount: 0.25, costBasis: 'supplied', costCurrency: 'USD' }); // the original field still works
      expect(await post({})).toMatchObject({ costAmount: null, costBasis: 'unavailable' }); // tokens alone never produce a cost without a price
    });

    it('is idempotent with dedupeKey, even when the same request arrives twice at once', async () => {
      const { api, u } = await setup('rec-dedupe');
      const ev = { provider: 'p', model: 'm', measurementSource: 'provider_reported', inputTokens: 10, outputTokens: 10, dedupeKey: 'dedupe-key-0001' };
      const first = (await api.post(`${base}/events`, ev).expect(201)).body.data;
      const again = (await api.post(`${base}/events`, ev).expect(201)).body.data;
      expect(first.duplicate).toBe(false);
      expect(again.duplicate).toBe(true);
      expect(again.record.id).toBe(first.record.id);
      const race = { ...ev, dedupeKey: 'dedupe-key-0002' };
      const both = await Promise.all([api.post(`${base}/events`, race), api.post(`${base}/events`, race)]);
      expect(both.map((r) => r.status)).toEqual([201, 201]);
      expect(both.filter((r) => r.body.data.duplicate).length).toBeLessThanOrEqual(1);
      const rows = await t.db.db.select().from(aiUsageEvents).where(eq(aiUsageEvents.userId, u.id));
      expect(rows.filter((r) => r.dedupeKey === 'dedupe-key-0002')).toHaveLength(1);
      expect(rows.filter((r) => r.dedupeKey === 'dedupe-key-0001')).toHaveLength(1);
    });

    it('imports batches, reporting duplicates and per-item failures without aborting', async () => {
      const { api, projectId } = await setup('rec-import');
      const good = { provider: 'p', model: 'm', measurementSource: 'imported_metadata', inputTokens: 5, outputTokens: 5 };
      const res = (await api.post(`${base}/import`, { events: [{ ...good, dedupeKey: 'import-key-0001' }, { ...good, dedupeKey: 'import-key-0001' }, { ...good, taskId: '00000000-0000-4000-8000-000000000000' }, { ...good, projectId }] }).expect(200)).body.data;
      expect(res).toMatchObject({ created: 2, duplicates: 1 });
      expect(res.failed).toEqual([{ index: 2, reason: 'Task not found' }]);
      const overview = (await api.get(`${base}/overview`).expect(200)).body.data;
      expect(overview.recent.filter((r: { recordOrigin: string }) => r.recordOrigin === 'manual_entry')).toHaveLength(2); // imports default to manual_entry
      await api.post(`${base}/import`, { events: [] }).expect(400);
      await api.post(`${base}/import`, { events: Array.from({ length: 201 }, () => good) }).expect(400);
    });

    it('keeps the original usage endpoints working (regression)', async () => {
      const { api } = await setup('rec-legacy');
      await api.post('/usage/events', { provider: 'legacy', model: 'old-model', measurementSource: 'provider_reported', inputTokens: 100, outputTokens: 50, estimatedCostUsd: 0.02 }).expect(201);
      const summary = (await api.get('/usage/summary').expect(200)).body.data;
      expect(summary).toMatchObject({ totalEvents: 1, totalInputTokens: 100, totalOutputTokens: 50 });
      const overview = (await api.get(`${base}/overview`).expect(200)).body.data;
      expect(overview.recent[0]).toMatchObject({ provider: 'legacy', costAmount: 0.02, costBasis: 'supplied', costCurrency: 'USD', recordOrigin: 'api' });
      expect(overview.totals.costs[0]).toMatchObject({ currency: 'USD', supplied: 0.02 });
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('pricing: append-only history and calculated costs', () => {
    it('never edits a price, keeps history, and rejects a duplicate effective date', async () => {
      const { api, u } = await setup('price-history');
      const v1 = (await api.post('/usage/pricing', { provider: 'acme', model: 'big', inputPerMTok: 2, outputPerMTok: 8, effectiveFrom: T(20), note: 'launch price' }).expect(201)).body.data;
      const v2 = (await api.post('/usage/pricing', { provider: 'acme', model: 'big', inputPerMTok: 5, outputPerMTok: 15, effectiveFrom: T(5) }).expect(201)).body.data;
      expect(v1.id).not.toBe(v2.id);
      const dup = await api.post('/usage/pricing', { provider: 'ACME', model: 'big', inputPerMTok: 9, outputPerMTok: 9, effectiveFrom: T(5) });
      expect(dup.status).toBe(201); // different casing is stored as a distinct row (not a duplicate date)...
      const exactDup = await api.post('/usage/pricing', { provider: 'acme', model: 'big', inputPerMTok: 9, outputPerMTok: 9, effectiveFrom: T(5) });
      expect(exactDup.status).toBe(409);
      expect(JSON.stringify(exactDup.body)).toContain('PRICING_ALREADY_EXISTS');
      const history = (await api.get('/usage/pricing').expect(200)).body.data.filter((p: { provider: string }) => p.provider === 'acme');
      expect(history.find((p: { id: string }) => p.id === v1.id)).toMatchObject({ inputPerMTok: 2, outputPerMTok: 8, note: 'launch price', source: 'user_entered' });
      // there is no way to change or delete a price
      await api.put(`/usage/pricing/${v1.id}`, { inputPerMTok: 1 }).expect(404);
      await api.patch(`/usage/pricing/${v1.id}`, { inputPerMTok: 1 }).expect(404);
      await api.delete(`/usage/pricing/${v1.id}`).expect(404);
      const stored = await t.db.db.select().from(aiModelPricing).where(eq(aiModelPricing.id, v1.id));
      expect(stored[0]).toMatchObject({ inputPerMtok: 2, outputPerMtok: 8, userId: u.id });
      await api.post('/usage/pricing', { provider: 'x', model: 'y', inputPerMTok: -1, outputPerMTok: 1 }).expect(400);
    });

    it('calculates cost from the price in effect AT the event time, and later prices never rewrite old costs', async () => {
      const { api } = await setup('price-calc');
      await api.post('/usage/pricing', { provider: 'acme', model: 'big', inputPerMTok: 2, outputPerMTok: 8, effectiveFrom: T(30) }).expect(201);
      const ev = (when: string, o: Record<string, unknown> = {}) => api.post(`${base}/events`, { provider: 'acme', model: 'big', measurementSource: 'provider_reported', inputTokens: 1_000_000, outputTokens: 500_000, occurredAt: when, ...o }).expect(201);
      const old = (await ev(T(10))).body.data.record;
      expect(old).toMatchObject({ costAmount: 6, costBasis: 'calculated', costQuality: 'calculated', costCurrency: 'USD' });
      expect(old.pricingId).toBeTruthy();
      expect(old.note).toMatch(/calculated from the recorded tokens and a price snapshot you entered/);

      await api.post('/usage/pricing', { provider: 'acme', model: 'big', inputPerMTok: 10, outputPerMTok: 40, effectiveFrom: T(3) }).expect(201);
      const recent = (await ev(T(1))).body.data.record;
      expect(recent.costAmount).toBe(30); // 1M*10 + 0.5M*40
      expect(recent.pricingId).not.toBe(old.pricingId);
      const overview = (await api.get(`${base}/overview`).expect(200)).body.data;
      expect(overview.recent.find((r: { id: string }) => r.id === old.id).costAmount).toBe(6); // the old event kept its old price
      // estimated tokens give an ESTIMATED cost, not a calculated one
      const est = (await ev(T(1), { measurementSource: 'tokenizer_estimate' })).body.data.record;
      expect(est).toMatchObject({ costBasis: 'calculated', costQuality: 'estimated' });
      // before any price existed, and for other models, no cost is invented
      expect((await ev(T(40))).body.data.record).toMatchObject({ costAmount: null, costBasis: 'unavailable' });
      expect((await api.post(`${base}/events`, { provider: 'acme', model: 'other', measurementSource: 'provider_reported', inputTokens: 1, outputTokens: 1 }).expect(201)).body.data.record.costAmount).toBeNull();
      // missing counts: no cost
      expect((await api.post(`${base}/events`, { provider: 'acme', model: 'big', measurementSource: 'provider_reported', inputTokens: 1000 }).expect(201)).body.data.record.costAmount).toBeNull();
    });

    it('calculates missing costs on request, using each event\'s own price, and never changes an existing cost', async () => {
      const { api } = await setup('price-backfill');
      const ev = (when: string, o: Record<string, unknown> = {}) => api.post(`${base}/events`, { provider: 'acme', model: 'big', measurementSource: 'provider_reported', inputTokens: 1_000_000, outputTokens: 0, occurredAt: when, ...o }).expect(201);
      const early = (await ev(T(20))).body.data.record; // no price yet
      const mid = (await ev(T(8))).body.data.record;
      const supplied = (await ev(T(8), { costAmount: 99 })).body.data.record;
      const unmetered = (await api.post(`${base}/events`, { provider: 'acme', model: 'big', measurementSource: 'subscription_unmetered', occurredAt: T(8) }).expect(201)).body.data.record;
      expect([early, mid, supplied, unmetered].map((r) => r.costAmount)).toEqual([null, null, 99, null]);
      await api.post('/usage/pricing', { provider: 'acme', model: 'big', inputPerMTok: 3, outputPerMTok: 9, effectiveFrom: T(10) }).expect(201);
      await api.post('/usage/pricing', { provider: 'acme', model: 'big', inputPerMTok: 7, outputPerMTok: 9, effectiveFrom: T(2) }).expect(201);
      const res = (await api.post('/usage/costs/calculate').expect(200)).body.data;
      expect(res.priced).toBe(1); // only the mid event: it has tokens and a price in effect at its time
      expect(res.skipped.map((s: { reason: string }) => s.reason)).toEqual(expect.arrayContaining([expect.stringMatching(/No price snapshot was in effect/), expect.stringMatching(/Subscription usage is not API spend/)]));
      const after = (await api.get(`${base}/overview`).expect(200)).body.data.recent;
      const by = (id: string) => after.find((r: { id: string }) => r.id === id);
      expect(by(mid.id)).toMatchObject({ costAmount: 3, costBasis: 'calculated' }); // the price at T(8) was 3, not today's 7
      expect(by(early.id).costAmount).toBeNull();
      expect(by(supplied.id)).toMatchObject({ costAmount: 99, costBasis: 'supplied' });
      expect((await api.post('/usage/costs/calculate').expect(200)).body.data.priced).toBe(0); // idempotent
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('budgets and alerts', () => {
    const spend = (api: ReturnType<typeof client>, amount: number, o: Record<string, unknown> = {}) =>
      api.post(`${base}/events`, { provider: 'p', model: 'm', measurementSource: 'provider_reported', inputTokens: 1, outputTokens: 1, costAmount: amount, ...o }).expect(201);
    const alertsOf = async (api: ReturnType<typeof client>, budgetId?: string) =>
      ((await api.get('/usage/alerts').expect(200)).body.data as Array<{ threshold: number; budgetId: string; valueAtTrigger: number; acknowledged: boolean }>).filter((a) => !budgetId || a.budgetId === budgetId);

    it('fires alerts at 50, 75, 90 and 100 percent exactly once each, as spend crosses them', async () => {
      const { api } = await setup('budget-thresholds');
      const budget = (await api.post('/usage/budgets', { name: 'Test monthly', period: 'monthly', limit: 100 }).expect(201)).body.data;
      expect(budget).toMatchObject({ period: 'monthly', scope: 'all', metric: 'cost', limit: 100, currency: 'USD', active: true });
      await spend(api, 49);
      expect(await alertsOf(api, budget.id)).toEqual([]);
      await spend(api, 1); // exactly 50
      expect((await alertsOf(api, budget.id)).map((a) => a.threshold)).toEqual([50]);
      await spend(api, 24.99); // 74.99 — just under 75
      expect((await alertsOf(api, budget.id)).map((a) => a.threshold)).toEqual([50]);
      await spend(api, 0.01); // 75
      expect((await alertsOf(api, budget.id)).map((a) => a.threshold).sort((x, y) => x - y)).toEqual([50, 75]);
      await spend(api, 15); // 90
      expect((await alertsOf(api, budget.id)).map((a) => a.threshold).sort((x, y) => x - y)).toEqual([50, 75, 90]);
      await spend(api, 9.99); // 99.99
      expect((await alertsOf(api, budget.id)).map((a) => a.threshold).sort((x, y) => x - y)).toEqual([50, 75, 90]);
      await spend(api, 0.01); // 100
      let alerts = await alertsOf(api, budget.id);
      expect(alerts.map((a) => a.threshold).sort((x, y) => x - y)).toEqual([50, 75, 90, 100]);
      expect(alerts.find((a) => a.threshold === 100)!.valueAtTrigger).toBeCloseTo(100, 4);

      // re-reading never duplicates an alert
      for (let i = 0; i < 3; i++) { await api.get(`${base}/overview`).expect(200); await api.get('/usage/budgets').expect(200); }
      alerts = await alertsOf(api, budget.id);
      expect(alerts).toHaveLength(4);
      const progress = (await api.get('/usage/budgets').expect(200)).body.data.progress.find((p: { budget: { id: string } }) => p.budget.id === budget.id);
      expect(progress).toMatchObject({ status: 'exceeded', reachedThreshold: 100, nextThreshold: null, percent: 100 });
      const rows = await t.db.db.select().from(aiBudgetAlerts).where(eq(aiBudgetAlerts.budgetId, budget.id));
      expect(rows).toHaveLength(4);
      // acknowledging is recorded and does not recreate anything
      await api.post(`/usage/alerts/${rows[0]!.id}/acknowledge`).expect(200);
      expect((await alertsOf(api, budget.id)).filter((a) => a.acknowledged)).toHaveLength(1);
      await api.post('/usage/alerts/00000000-0000-4000-8000-000000000000/acknowledge').expect(404);
    });

    it('supports daily, project, provider and model budgets, each counting only what is in scope', async () => {
      const { api, projectId } = await setup('budget-scopes');
      const mk = async (body: Record<string, unknown>) => (await api.post('/usage/budgets', body).expect(201)).body.data;
      const all = await mk({ period: 'daily', limit: 1000 });
      const proj = await mk({ period: 'monthly', scope: 'project', projectId, limit: 1000 });
      const prov = await mk({ period: 'monthly', scope: 'provider', provider: 'alpha', limit: 1000 });
      const mod = await mk({ period: 'daily', scope: 'model', model: 'beta-1', limit: 1000 });
      await spend(api, 10, { provider: 'alpha', model: 'alpha-1', projectId });
      await spend(api, 20, { provider: 'beta', model: 'beta-1' });
      await spend(api, 40, { provider: 'alpha', model: 'alpha-2', occurredAt: T(5) }); // earlier this month, maybe not today
      const progress = (await api.get('/usage/budgets').expect(200)).body.data.progress as Array<{ budget: { id: string }; spent: number }>;
      const spentOf = (id: string) => progress.find((p) => p.budget.id === id)!.spent;
      expect(spentOf(proj.id)).toBe(10);
      expect(spentOf(mod.id)).toBe(20);
      expect(spentOf(prov.id)).toBe(new Date().getUTCDate() > 5 ? 50 : 10); // monthly provider: includes the event 5 days ago when it is still this month
      expect(spentOf(all.id)).toBe(30); // daily total excludes the event from 5 days ago
    });

    it('does not count events with unknown cost, and says how many were left out', async () => {
      const { api } = await setup('budget-unknown');
      const budget = (await api.post('/usage/budgets', { period: 'monthly', limit: 100 }).expect(201)).body.data;
      await spend(api, 40);
      await api.post(`${base}/events`, { provider: 'p', model: 'm', measurementSource: 'provider_reported', inputTokens: 5, outputTokens: 5 }).expect(201);
      await api.post(`${base}/events`, { provider: 'p', model: 'm', measurementSource: 'subscription_unmetered' }).expect(201);
      const p = (await api.get('/usage/budgets').expect(200)).body.data.progress.find((x: { budget: { id: string } }) => x.budget.id === budget.id);
      expect(p).toMatchObject({ spent: 40, eventsCounted: 1, eventsWithUnknownCost: 2, reachedThreshold: null });
      expect(p.note).toMatch(/2 event\(s\) in scope have no known cost and are NOT counted/);
    });

    it('supports token budgets', async () => {
      const { api } = await setup('budget-tokens');
      const b = (await api.post('/usage/budgets', { period: 'daily', metric: 'tokens', limit: 1000 }).expect(201)).body.data;
      await api.post(`${base}/events`, { provider: 'p', model: 'm', measurementSource: 'provider_reported', inputTokens: 400, outputTokens: 150 }).expect(201);
      const p = (await api.get('/usage/budgets').expect(200)).body.data.progress.find((x: { budget: { id: string } }) => x.budget.id === b.id);
      expect(p).toMatchObject({ spent: 550, percent: 55, reachedThreshold: 50 });
    });

    it('validates budgets and lets the owner pause, change and delete them', async () => {
      const { api } = await setup('budget-crud');
      await api.post('/usage/budgets', { period: 'weekly', limit: 5 }).expect(400);
      await api.post('/usage/budgets', { period: 'daily', limit: 0 }).expect(400);
      await api.post('/usage/budgets', { period: 'daily', scope: 'provider', limit: 5 }).expect(400); // provider budget needs a provider
      await api.post('/usage/budgets', { period: 'daily', scope: 'project', limit: 5 }).expect(400);
      await api.post('/usage/budgets', { period: 'daily', scope: 'model', limit: 5 }).expect(400);
      const outsiderProject = await createProject(t, (await registerUser(t, 'budget-foreign')).token, 'Foreign');
      await api.post('/usage/budgets', { period: 'daily', scope: 'project', projectId: outsiderProject, limit: 5 }).expect(403);
      const b = (await api.post('/usage/budgets', { period: 'daily', limit: 10 }).expect(201)).body.data;
      expect((await api.patch(`/usage/budgets/${b.id}`, { limit: 20, name: 'Renamed' }).expect(200)).body.data).toMatchObject({ limit: 20, name: 'Renamed' });
      await spend(api, 15);
      await api.patch(`/usage/budgets/${b.id}`, { active: false }).expect(200);
      expect((await api.get('/usage/budgets').expect(200)).body.data.progress).toEqual([]); // paused budgets are not evaluated
      await api.delete(`/usage/budgets/${b.id}`).expect(200);
      expect((await api.get('/usage/budgets').expect(200)).body.data.budgets).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('overview: breakdowns, filters and honesty', () => {
    it('reports exact and estimated tokens separately, by provider, model, project and task, with filters', async () => {
      const { api, projectId } = await setup('overview');
      const taskId = await makeTask(api, projectId, 'Overview task', 'in_progress');
      const post = (body: Record<string, unknown>) => api.post(`${base}/events`, { measurementSource: 'provider_reported', inputTokens: 100, outputTokens: 50, ...body }).expect(201);
      await post({ provider: 'openai', model: 'gpt-a', projectId, taskId, occurredAt: T(3), costAmount: 1, requestStatus: 'succeeded' });
      await post({ provider: 'openai', model: 'gpt-a', occurredAt: T(2), measurementSource: 'tokenizer_estimate', inputTokens: 1000, outputTokens: 0, requestStatus: 'failed' });
      await post({ provider: 'gemini', model: 'flash', occurredAt: T(1), costAmount: 0.5 });
      await post({ provider: 'gemini', model: 'flash', occurredAt: T(1), measurementSource: 'subscription_unmetered', inputTokens: undefined, outputTokens: undefined });

      const o = (await api.get(`${base}/overview`).expect(200)).body.data;
      expect(o.totals).toMatchObject({ events: 4, succeeded: 1, failed: 1, statusUnknown: 2 });
      expect(o.totals.total).toMatchObject({ exact: 300, estimated: 1000, eventsWithoutTokens: 1, includesEstimates: true });
      expect(o.totals.costs).toEqual([expect.objectContaining({ currency: 'USD', supplied: 1.5, total: 1.5, eventsWithCost: 2, eventsWithoutCost: 2 })]);
      expect(o.notes.join(' ')).toMatch(/ESTIMATES/);
      expect(o.notes.join(' ')).toMatch(/Subscription usage is not API spend/);
      expect(o.byProvider.map((g: { key: string }) => g.key).sort()).toEqual(['gemini', 'openai']);
      const gptA = o.byModel.find((g: { model: string }) => g.model === 'gpt-a');
      expect(gptA).toMatchObject({ events: 2, exactTokens: 150, estimatedTokens: 1000, failed: 1, exactShare: 0.5 });
      expect(o.byProject).toHaveLength(1);
      expect(o.byProject[0].label).toMatch(/^overview/);
      expect(o.byTask[0]).toMatchObject({ label: 'Overview task', events: 1 });
      expect(o.sourceMix.find((s: { measurementSource: string }) => s.measurementSource === 'tokenizer_estimate')).toMatchObject({ confidence: expect.stringMatching(/ESTIMATED/) });
      expect(o.series.length).toBeGreaterThanOrEqual(3);
      expect(o.options.models).toEqual(['flash', 'gpt-a']);
      expect(o.options.tasks).toEqual([{ id: taskId, title: 'Overview task' }]);
      expect(o.forecast).toMatchObject({ available: false, projectedMonthEnd: null });
      expect(o.forecast.reason).toMatch(/Not enough data yet|No event with a known cost/);

      const q = async (qs: string) => (await api.get(`${base}/overview?${qs}`).expect(200)).body.data;
      expect((await q('provider=gemini')).totals.events).toBe(2);
      expect((await q('model=gpt-a')).totals.events).toBe(2);
      expect((await q(`projectId=${projectId}`)).totals.events).toBe(1);
      expect((await q(`taskId=${taskId}`)).totals.events).toBe(1);
      expect((await q(`from=${encodeURIComponent(T(2))}`)).totals.events).toBe(3);
      expect((await q(`to=${encodeURIComponent(T(2))}`)).totals.events).toBe(2);
      expect((await q('bucket=month')).range.bucket).toBe('month');
      await api.get(`${base}/overview?bucket=hour`).expect(400);
      await api.get(`${base}/overview?projectId=not-a-uuid`).expect(400);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('model efficiency on comparable tasks', () => {
    async function seed(api: ReturnType<typeof client>, projectId: string, spec: Array<{ model: string; title: string; status: string; tokens?: number; cost?: number; category?: string; outcome?: string }>) {
      const ids: string[] = [];
      for (const s of spec) {
        const id = await makeTask(api, projectId, s.title, s.status);
        ids.push(id);
        if (s.outcome) await api.post('/outcomes', { taskId: id, outcome: s.outcome, summary: `Outcome ${s.outcome} for ${s.title}`, suggestMemories: false }).expect(201);
        await api.post(`${base}/events`, { provider: 'p', model: s.model, taskId: id, measurementSource: 'provider_reported', inputTokens: s.tokens ?? 1000, outputTokens: 0, costAmount: s.cost ?? 1, requestStatus: 'succeeded', durationMs: 1000, ...(s.category ? { taskCategory: s.category } : {}) }).expect(201);
      }
      return ids;
    }

    it('compares models only on the same category, ranks success first, and shows the metrics behind each recommendation', async () => {
      const { api, projectId } = await setup('eff-compare');
      const rows = [
        ...Array.from({ length: 4 }, (_, i) => ({ model: 'big', title: `Implement feature ${i}`, status: 'completed', cost: 4, outcome: 'success' })),
        ...Array.from({ length: 4 }, (_, i) => ({ model: 'small', title: `Implement widget ${i}`, status: 'completed', cost: 1, outcome: 'success' })),
        // a different category with only one model: never compared with the coding group
        ...Array.from({ length: 4 }, (_, i) => ({ model: 'small', title: `Write docs ${i}`, status: 'completed', cost: 0.1 })),
      ];
      await seed(api, projectId, rows);
      const e = (await api.get(`${base}/efficiency`).expect(200)).body.data;
      const coding = e.categories.find((c: { category: string }) => c.category === 'coding');
      expect(coding.comparable).toBe(true);
      expect(coding.models.map((m: { model: string }) => m.model).sort()).toEqual(['big', 'small']);
      expect(coding.ranking.map((r: { model: string }) => r.model)).toEqual(['small', 'big']);
      expect(coding.ranking[0].basis).toMatch(/success 100% over 4 tasks · 1\.0000 USD per success|success 100% over 4 tasks · 1\.00 USD per success/);
      const docs = e.categories.find((c: { category: string }) => c.category === 'documentation');
      expect(docs.comparable).toBe(false);
      expect(docs.models.map((m: { model: string }) => m.model)).toEqual(['small']);
      expect(docs.reason).toMatch(/Only one model/);
      const rec = e.recommendations.find((r: { kind: string; subject: { model: string } }) => r.kind === 'cheaper_model_may_suffice' || r.kind === 'prefer_model');
      expect(rec.subject).toMatchObject({ category: 'coding', model: 'small' });
      expect(rec.action).toBe('suggestion_only');
      expect(rec.evidence.length).toBeGreaterThan(3);
      expect(e.notes.join(' ')).toMatch(/SAME category/);
    });

    it('never counts failed, partial or unfinished tasks as successes, and counts their spend against the model', async () => {
      const { api, projectId } = await setup('eff-honest');
      await seed(api, projectId, [
        { model: 'flaky', title: 'Implement a1', status: 'completed', outcome: 'success', cost: 2 },
        { model: 'flaky', title: 'Implement a2', status: 'completed', outcome: 'partial', cost: 2 },
        { model: 'flaky', title: 'Implement a3', status: 'failed', cost: 2 },
        { model: 'flaky', title: 'Implement a4', status: 'in_progress', cost: 2 },
        { model: 'flaky', title: 'Implement a5', status: 'blocked', cost: 2 },
        { model: 'flaky', title: 'Implement a6', status: 'completed', outcome: 'failure', cost: 2 }, // marked completed but the recorded outcome says failure
      ]);
      const e = (await api.get(`${base}/efficiency`).expect(200)).body.data;
      const m = e.categories.find((c: { category: string }) => c.category === 'coding').models[0];
      expect(m).toMatchObject({ tasks: 6, success: 1, partial: 1, failure: 2, incomplete: 2, successRate: 0.167 });
      expect(m.avgCostPerTask).toBe(2);
      expect(m.costPerSuccess).toBe(12); // all 6 tasks' spend / 1 success
      const bySuccess = (s: string) => e.tasks.filter((t: { success: string }) => t.success === s).length;
      expect([bySuccess('success'), bySuccess('partial'), bySuccess('failure'), bySuccess('incomplete')]).toEqual([1, 1, 2, 2]);
    });

    it('refuses to recommend on thin evidence, excludes mixed-model tasks, and honours a person\'s category', async () => {
      const { api, projectId } = await setup('eff-thin');
      await seed(api, projectId, [
        ...Array.from({ length: 2 }, (_, i) => ({ model: 'a', title: `Implement x${i}`, status: 'completed', cost: 1 })),
        ...Array.from({ length: 5 }, (_, i) => ({ model: 'b', title: `Implement y${i}`, status: 'completed', cost: 9 })),
      ]);
      const mixed = await makeTask(api, projectId, 'Implement mixed', 'completed');
      for (const model of ['a', 'b']) await api.post(`${base}/events`, { provider: 'p', model, taskId: mixed, measurementSource: 'provider_reported', inputTokens: 10, outputTokens: 10 }).expect(201);
      const e = (await api.get(`${base}/efficiency`).expect(200)).body.data;
      const coding = e.categories.find((c: { category: string }) => c.category === 'coding');
      expect(coding.comparable).toBe(false);
      expect(coding.ranking).toEqual([]);
      expect(coding.models.find((m: { model: string }) => m.model === 'a').sampleSufficient).toBe(false);
      expect(e.recommendations.filter((r: { kind: string }) => r.kind === 'prefer_model' || r.kind === 'cheaper_model_may_suffice')).toHaveLength(0);
      expect(e.recommendations.some((r: { kind: string }) => r.kind === 'collect_more_data')).toBe(true);
      expect(e.excluded.mixedModelTasks).toBe(1);

      // a person's category overrides the keyword guess and is access-controlled
      const t0 = e.tasks.find((t: { title: string }) => t.title === 'Implement x0');
      expect(t0).toMatchObject({ category: 'coding', categorySource: 'inferred' });
      await api.put(`/usage/tasks/${t0.taskId}/category`, { category: 'research' }).expect(200);
      const after = (await api.get(`${base}/efficiency`).expect(200)).body.data.tasks.find((t: { title: string }) => t.title === 'Implement x0');
      expect(after).toMatchObject({ category: 'research', categorySource: 'manual' });
      await api.put(`/usage/tasks/${t0.taskId}/category`, { category: null }).expect(200);
      expect((await api.get(`${base}/efficiency`).expect(200)).body.data.tasks.find((t: { title: string }) => t.title === 'Implement x0').category).toBe('coding');
      await api.put(`/usage/tasks/${t0.taskId}/category`, { category: 'napping' }).expect(400);
      const filtered = (await api.get(`${base}/efficiency?category=testing`).expect(200)).body.data;
      expect(filtered.tasks).toEqual([]);
    });

    it('flags unusually heavy tasks and shows the numbers', async () => {
      const { api, projectId } = await setup('eff-heavy');
      const specs = [...Array.from({ length: 5 }, (_, i) => ({ model: 'm', title: `Implement t${i}`, status: 'completed', tokens: 6000 })), { model: 'm', title: 'Implement huge', status: 'completed', tokens: 90_000 }];
      await seed(api, projectId, specs);
      const e = (await api.get(`${base}/efficiency`).expect(200)).body.data;
      const rec = e.recommendations.find((r: { kind: string }) => r.kind === 'high_usage_task');
      expect(rec.title).toMatch(/Implement huge/);
      expect(rec.evidence.map((x: { label: string }) => x.label)).toEqual(expect.arrayContaining(['Task tokens', 'Category median']));
      expect(e.tasks[0]).toMatchObject({ title: 'Implement huge', flagged: true });
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('managed AI requests (handoff dispatch) record real usage', () => {
    const handoff = (api: ReturnType<typeof client>, projectId: string, extra: Record<string, unknown> = {}) =>
      api.post('/handoffs', { projectId, taskTitle: 'Dispatch task', objective: 'Send it', provider: 'ollama', renderedPrompt: 'Please summarise the project state in a few sentences.', ...extra });

    it('stores provider-reported counts, duration, status and origin, and never the prompt or reply', async () => {
      const { api, projectId, u } = await setup('managed-exact');
      fakeMode = 'counts';
      const res = (await handoff(api, projectId).expect(201)).body.data;
      const rows = await t.db.db.select().from(aiUsageEvents).where(eq(aiUsageEvents.userId, u.id));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        provider: 'ollama', model: 'fake-llm', measurementSource: 'provider_reported', inputTokens: 321, outputTokens: 54, recordOrigin: 'managed_request',
        requestStatus: 'succeeded', taskId: res.task.id, handoffId: res.handoff.id, projectId, retryCount: 0, dedupeKey: `handoff:${res.handoff.id}`,
      });
      expect(rows[0]!.durationMs).toBeGreaterThanOrEqual(0);
      expect(rows[0]!.costAmount).toBeNull(); // no price entered: no invented cost, even for a local model
      expect(JSON.stringify(rows[0])).not.toMatch(/summarise the project|answer to your handoff/);
      const audits = await t.db.db.select().from(auditLogs).where(eq(auditLogs.userId, u.id));
      expect(JSON.stringify(audits.map((a) => a.metadata))).not.toMatch(/summarise the project|answer to your handoff/);
      const o = (await api.get(`${base}/overview`).expect(200)).body.data;
      expect(o.recent[0]).toMatchObject({ tokenQuality: 'exact', recordOrigin: 'managed_request', totalTokens: 375 });
    });

    it('calculates a cost only from a price the user entered (a local model can be priced at zero explicitly)', async () => {
      const { api, projectId } = await setup('managed-cost');
      fakeMode = 'counts';
      await api.post('/usage/pricing', { provider: 'ollama', model: 'fake-llm', inputPerMTok: 0, outputPerMTok: 0, source: 'local_no_api_cost', note: 'Local model: no API charges' }).expect(201);
      await handoff(api, projectId).expect(201);
      const rec = (await api.get(`${base}/overview`).expect(200)).body.data.recent[0];
      expect(rec).toMatchObject({ costAmount: 0, costBasis: 'calculated', costQuality: 'calculated' });
    });

    it('labels input as an ESTIMATE and leaves output and cost unknown when the provider returned no counts', async () => {
      const { api, projectId, u } = await setup('managed-estimate');
      fakeMode = 'no_counts';
      await handoff(api, projectId).expect(201);
      const [row] = await t.db.db.select().from(aiUsageEvents).where(eq(aiUsageEvents.userId, u.id));
      expect(row).toMatchObject({ measurementSource: 'tokenizer_estimate', outputTokens: null, costAmount: null, requestStatus: 'succeeded' });
      expect(row!.inputTokens).toBeGreaterThan(0);
      const rec = (await api.get(`${base}/overview`).expect(200)).body.data.recent[0];
      expect(rec).toMatchObject({ tokenQuality: 'estimated', confidence: 0.65 });
      expect(rec.note).toMatch(/ESTIMATED/);
    });

    it('records a failed request with no counts and counts retries; skips requests that were never sent', async () => {
      const { api, projectId, u } = await setup('managed-failed');
      fakeMode = 'error';
      const first = (await handoff(api, projectId).expect(201)).body.data;
      expect(first.handoff.deliveryStatus).toBe('dispatch_failed');
      const again = (await handoff(api, projectId, { taskId: first.task.id }).expect(201)).body.data;
      fakeMode = 'counts';
      const third = (await handoff(api, projectId, { taskId: first.task.id }).expect(201)).body.data;
      const rows = (await t.db.db.select().from(aiUsageEvents).where(eq(aiUsageEvents.userId, u.id))).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      expect(rows.map((r) => [r.requestStatus, r.retryCount, r.inputTokens, r.outputTokens])).toEqual([['failed', 0, null, null], ['failed', 1, null, null], ['succeeded', 2, 321, 54]]);
      expect(rows[2]!.handoffId).toBe(third.handoff.id);
      expect(again.handoff.deliveryStatus).toBe('dispatch_failed');

      // nothing was sent for a manual copy or a provider without a key, so nothing is recorded
      const before = rows.length;
      const callsBefore = fakeCalls;
      await handoff(api, projectId, { provider: 'manual_copy' }).expect(201);
      await handoff(api, projectId, { provider: 'openai' }).expect(201);
      await handoff(api, projectId, { provider: 'gemini' }).expect(201);
      expect(fakeCalls).toBe(callsBefore);
      expect(await t.db.db.select().from(aiUsageEvents).where(eq(aiUsageEvents.userId, u.id))).toHaveLength(before);
    });

    it('feeds managed usage into task efficiency (a failed dispatch is not a success)', async () => {
      const { api, projectId } = await setup('managed-eff');
      fakeMode = 'counts';
      const res = (await handoff(api, projectId, { taskTitle: 'Implement via ollama' }).expect(201)).body.data;
      const e = (await api.get(`${base}/efficiency`).expect(200)).body.data;
      const task = e.tasks.find((x: { taskId: string }) => x.taskId === res.task.id);
      expect(task).toMatchObject({ requests: 1, totalTokens: 375, success: 'incomplete', singleModel: true });
      expect(task.models).toEqual([{ provider: 'ollama', model: 'fake-llm', requests: 1 }]);
    });
  });
});
