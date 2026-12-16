import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  AnalyzeCodingDnaResultDto,
  CodingPatternHistoryDto,
  ContextPackageDto,
  PersonalCodingDnaSnapshotDto,
  PersonalCodingPatternDto,
  PersonalIntelligenceSnapshotDto,
} from '@contextbridge/shared-types';
import { type TestApp, bootApp, client, createProject, registerUser } from './helpers/working-state-fixtures';

describe('Step 7: Personal Coding DNA (real PostgreSQL, contextbridge_test)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await bootApp();
  });

  afterAll(async () => {
    await t.close();
  });

  it('extracts Coding DNA from authorized projects, prevents duplicate inflation, supports user review/history, and integrates with Context Studio', async () => {
    const user = await registerUser(t, 'dna');
    const api = client(t, user.token);
    const projectA = await createProject(t, user.token, 'Project Alpha');
    const projectB = await createProject(t, user.token, 'Project Beta');

    // Scan inline files into Project Alpha (TypeScript + NestJS + Vitest)
    await api
      .post(`/projects/${projectA}/dna/analyze`, {
        mode: 'inline_files',
        files: [
          {
            path: 'apps/api/src/modules/orders/orders.service.ts',
            content: `import { Injectable, NotFoundException } from '@nestjs/common';\nimport { z } from 'zod';\n@Injectable()\nexport class OrdersService { async getOrder(id: string) { if (!id) throw new NotFoundException('missing'); return id; } }`,
          },
          {
            path: 'apps/api/test/orders.test.ts',
            content: `import { describe, it, expect } from 'vitest';\ndescribe('orders', () => { it('ok', () => expect(true).toBe(true)); });`,
          },
        ],
      })
      .expect(200);

    // Run Coding DNA analysis
    const res1 = (await api.post('/personal-intelligence/coding-dna/analyze', {}).expect(200)).body
      .data as AnalyzeCodingDnaResultDto;
    expect(res1.projectsScanned).toBe(2);
    expect(res1.created).toBeGreaterThan(0);

    // Re-run immediately: duplicate observations must not inflate counts
    const res2 = (await api.post('/personal-intelligence/coding-dna/analyze', {}).expect(200)).body
      .data as AnalyzeCodingDnaResultDto;
    expect(res2.created).toBe(0);
    expect(res2.updated).toBe(0);
    expect(res2.skippedDuplicates).toBeGreaterThan(0);

    const snap1 = (await api.get('/personal-intelligence/coding-dna').expect(200)).body
      .data as PersonalCodingDnaSnapshotDto;
    expect(snap1.patterns.length).toBeGreaterThan(0);
    // Single-project conventions stay project-scoped and inferred
    for (const p of snap1.patterns) {
      expect(p.scope).toBe('project');
      expect(p.status).toBe('inferred');
      expect(p.evidence.length).toBeGreaterThan(0);
    }

    const target = snap1.patterns[0]!;

    // Approve pattern and save to Memory Sandbox
    const approved = (
      await api
        .patch(`/personal-intelligence/coding-dna/patterns/${target.id}`, {
          action: 'approve',
          saveToMemory: true,
        })
        .expect(200)
    ).body.data as PersonalCodingPatternDto;
    expect(approved.status).toBe('confirmed');

    // Verify Personal AI Identity confirmedInstructions were NOT silently modified
    const personal = (await api.get('/personal-intelligence').expect(200)).body
      .data as PersonalIntelligenceSnapshotDto;
    expect(personal.identity.confirmedInstructions).toEqual([]);

    // Promote to global scope and verify history
    const globalized = (
      await api
        .patch(`/personal-intelligence/coding-dna/patterns/${target.id}`, {
          action: 'set_scope',
          scope: 'global',
        })
        .expect(200)
    ).body.data as PersonalCodingPatternDto;
    expect(globalized.scope).toBe('global');

    const history = (
      await api.get(`/personal-intelligence/coding-dna/patterns/${target.id}/history`).expect(200)
    ).body.data as CodingPatternHistoryDto[];
    expect(history.map((h) => h.action)).toContain('approved');
    expect(history.map((h) => h.action)).toContain('scope_changed');

    // Reject a second pattern and verify it is excluded from Context Studio
    const second = snap1.patterns[1];
    if (second) {
      await api
        .patch(`/personal-intelligence/coding-dna/patterns/${second.id}`, {
          action: 'reject',
        })
        .expect(200);
    }

    // Generate Context Studio package for Project Beta: should include global confirmed pattern, exclude rejected
    const pkg = (
      await api
        .post('/context-studio/generate', {
          projectId: projectB,
          taskTitle: 'Implement billing endpoint',
          queryText: 'Build TypeScript NestJS service',
          targetPlatform: 'generic_prompt',
          tokenBudget: 3000,
        })
        .expect(201)
    ).body.data as ContextPackageDto;

    const codingItems = pkg.items.filter((i) => i.itemType === 'coding_dna');
    expect(codingItems.some((i) => i.referenceId === target.id && i.included)).toBe(true);
    if (second) {
      expect(codingItems.some((i) => i.referenceId === second.id)).toBe(false);
    }

    // Disable target pattern from context generation
    await api
      .patch(`/personal-intelligence/coding-dna/patterns/${target.id}`, {
        action: 'toggle_context',
        enabledForContext: false,
      })
      .expect(200);

    const pkg2 = (
      await api
        .post('/context-studio/generate', {
          projectId: projectB,
          taskTitle: 'Another task',
          queryText: 'Build TypeScript NestJS service',
          targetPlatform: 'generic_prompt',
          tokenBudget: 3000,
        })
        .expect(201)
    ).body.data as ContextPackageDto;
    expect(pkg2.items.some((i) => i.referenceId === target.id)).toBe(false);
  });
});
