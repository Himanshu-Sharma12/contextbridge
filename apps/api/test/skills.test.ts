import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { SkillsService } from '../src/modules/skills/skills.service';

function makeService() {
  const drizzleService = {
    db: {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [],
          }),
        }),
      }),
    },
  } as never;
  const projectAccess = { assertAccess: vi.fn() } as never;
  const projectDnaService = { getSnapshot: vi.fn() } as never;
  const analyzer = { resolveAuthorizedDirectory: vi.fn() } as never;
  return new SkillsService(drizzleService, projectAccess, projectDnaService, analyzer);
}

describe('SkillsService', () => {
  it('discovers installed global skills with parsed metadata and references', async () => {
    const service = makeService();
    const skills = await service.listSkills('user-1');
    const slugs = skills.map((s) => s.slug);

    expect(slugs).toContain('react-doctor');
    expect(slugs).toContain('judgment-day');
    expect(slugs).toContain('codebase-design');

    const reactDoctor = skills.find((s) => s.slug === 'react-doctor');
    expect(reactDoctor?.executable).toBe(true);
    expect(reactDoctor?.hasReferences).toBe(true);
  });

  it('retrieves full SKILL.md and reference files for a valid slug', async () => {
    const service = makeService();
    const detail = await service.getSkill('user-1', 'judgment-day');
    expect(detail.slug).toBe('judgment-day');
    expect(detail.content).toContain('Activation Contract');
    expect(detail.references.length).toBeGreaterThan(0);
  });

  it('rejects invalid slugs and throws NotFoundException for missing skills', async () => {
    const service = makeService();
    await expect(service.getSkill('user-1', '../etc/passwd')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.getSkill('user-1', 'non-existent-skill-xyz')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('recommends relevant skills based on task query', async () => {
    const service = makeService();
    const recs = await service.recommendSkills('user-1', 'audit react accessibility and bundle size');
    expect(recs.length).toBeGreaterThan(0);
    expect(recs[0]?.slug).toBe('react-doctor');
  });

  it('builds concise Context Studio items for selected skill slugs', async () => {
    const service = makeService();
    const items = await service.buildContextItemsForSlugs('user-1', 'proj-1', [
      'stop-slop',
      'missing-skill',
    ]);
    expect(items).toHaveLength(1);
    expect(items[0]?.title).toContain('stop-slop');
    expect(items[0]?.content.length).toBeGreaterThan(20);
  });
});
