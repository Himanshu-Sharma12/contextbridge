import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import type {
  ContextItemType,
  ContextPackageDto,
  ContextPackageItemDto,
  ContextQualityBreakdownDto,
  GenerateContextPackagePayload,
  TargetPlatform,
  UpdateContextPackagePayload,
} from '@contextbridge/shared-types';
import { AuditService } from '../../common/audit/audit.service';
import { DrizzleService } from '../../database/drizzle.service';
import { contextPackageItems, contextPackages } from '../../database/schema';
import type { AuthRequestMeta } from '../auth/auth.service';
import { MemoryService } from '../memories/memory.service';
import { CodingDnaService } from '../personal-intelligence/coding-dna.service';
import { PersonalIntelligenceService } from '../personal-intelligence/personal-intelligence.service';
import { ProjectDnaService } from '../project-dna/project-dna.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { SkillsService } from '../skills/skills.service';

interface DraftItem {
  itemType: ContextItemType;
  referenceId: string | null;
  title: string;
  content: string;
  sourceLabel: string;
  relevanceScore: number;
  included: boolean;
  inclusionReason: string;
}

@Injectable()
export class ContextStudioService {
  constructor(
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
    @Inject(ProjectAccessService) private readonly projectAccess: ProjectAccessService,
    @Inject(PersonalIntelligenceService)
    private readonly personalService: PersonalIntelligenceService,
    @Inject(CodingDnaService)
    private readonly codingDnaService: CodingDnaService,
    @Inject(ProjectDnaService) private readonly projectDnaService: ProjectDnaService,
    @Inject(MemoryService) private readonly memoryService: MemoryService,
    @Inject(AuditService) private readonly auditService: AuditService,
    @Optional() @Inject(SkillsService) private readonly skillsService?: SkillsService,
  ) {}

  async generatePackage(
    userId: string,
    input: GenerateContextPackagePayload,
    meta: AuthRequestMeta,
  ): Promise<ContextPackageDto> {
    await this.projectAccess.assertAccess(input.projectId, userId, 'viewer');

    const [personal, dna, projMemories, globalMemories] = await Promise.all([
      this.personalService.getSnapshot(userId),
      this.projectDnaService.getSnapshot(input.projectId, userId),
      this.memoryService.retrieveMemories(userId, {
        projectId: input.projectId,
        query: input.queryText,
        includePendingReview: false,
        limit: 10,
      }),
      this.memoryService.retrieveMemories(userId, {
        scope: 'global',
        query: input.queryText,
        includePendingReview: false,
        limit: 5,
      }),
    ]);

    const rawDrafts: DraftItem[] = [];

    // 1. Personal Profile & Confirmed Instructions (prioritized constraints)
    if (
      personal.identity.summary ||
      personal.identity.primaryLanguages.length > 0 ||
      personal.workstyle.codingStyle
    ) {
      const profileLines = [
        personal.identity.roleTitle ? `Role: ${personal.identity.roleTitle}` : null,
        personal.identity.summary ? `Summary: ${personal.identity.summary}` : null,
        personal.identity.primaryLanguages.length > 0
          ? `Languages: ${personal.identity.primaryLanguages.join(', ')}`
          : null,
        personal.identity.preferredStack.length > 0
          ? `Preferred Stack: ${personal.identity.preferredStack.join(', ')}`
          : null,
        personal.workstyle.codingStyle
          ? `Coding Style: ${personal.workstyle.codingStyle}`
          : null,
        personal.workstyle.communicationStyle
          ? `Communication: ${personal.workstyle.communicationStyle}`
          : null,
      ]
        .filter(Boolean)
        .join('\n');

      rawDrafts.push({
        itemType: 'personal_profile',
        referenceId: personal.identity.id,
        title: 'Personal Intelligence Profile',
        content: profileLines,
        sourceLabel: 'Personal Intelligence Profile',
        relevanceScore: 0.92,
        included: true,
        inclusionReason: 'Baseline developer profile and workstyle',
      });
    }

    for (const instr of personal.identity.confirmedInstructions) {
      rawDrafts.push({
        itemType: 'personal_instruction',
        referenceId: personal.identity.id,
        title: 'Confirmed Personal Instruction',
        content: instr,
        sourceLabel: 'Confirmed Personal Instructions',
        relevanceScore: 0.95,
        included: true,
        inclusionReason: 'User-confirmed personal AI instruction',
      });
    }

    // 1b. Approved & Relevant Personal Coding DNA
    const codingDnaItems = await this.codingDnaService.getRelevantForContext({
      userId,
      projectId: input.projectId,
      queryText: `${input.taskTitle} ${input.queryText}`,
      projectLanguages: dna.technologyProfile?.languages ?? [],
      maxItems: 6,
    });
    for (const c of codingDnaItems) {
      rawDrafts.push({
        itemType: 'coding_dna',
        referenceId: c.patternId,
        title: c.title,
        content: c.content,
        sourceLabel: c.confirmed ? 'Confirmed Coding DNA' : 'Inferred Coding DNA',
        relevanceScore: c.relevanceScore,
        included: true,
        inclusionReason: c.reason,
      });
    }

    // 2. Project DNA & Conventions
    if (dna.technologyProfile || dna.architecture) {
      const dnaLines = [
        dna.architecture?.summary ? `Architecture: ${dna.architecture.summary}` : null,
        dna.technologyProfile?.languages.length
          ? `Languages: ${dna.technologyProfile.languages.join(', ')}`
          : null,
        dna.technologyProfile?.frameworks.length
          ? `Frameworks: ${dna.technologyProfile.frameworks.join(', ')}`
          : null,
        dna.technologyProfile?.databases.length
          ? `Databases: ${dna.technologyProfile.databases.join(', ')}`
          : null,
        dna.architecture?.conventions.length
          ? `Conventions: ${dna.architecture.conventions.join('; ')}`
          : null,
      ]
        .filter(Boolean)
        .join('\n');

      if (dnaLines) {
        rawDrafts.push({
          itemType: 'project_dna',
          referenceId: dna.latestScan?.id ?? null,
          title: 'Project DNA & Conventions',
          content: dnaLines,
          sourceLabel: dna.latestScan
            ? `Project Scan (${dna.latestScan.scanType}: ${dna.latestScan.sourceLabel})`
            : 'Project DNA',
          relevanceScore: 0.94,
          included: true,
          inclusionReason: 'Core project stack, architecture, and conventions',
        });
      }
    }

    for (const dec of dna.decisions.filter((d) => d.status === 'accepted')) {
      rawDrafts.push({
        itemType: 'project_decision',
        referenceId: dec.id,
        title: `Decision: ${dec.title}`,
        content: `${dec.decision}${dec.consequences ? ` (Consequences: ${dec.consequences})` : ''}`,
        sourceLabel:
          dec.sourceRefs[0]?.filePath
            ? `Project Decision (${dec.sourceRefs[0].filePath})`
            : 'Project Decision',
        relevanceScore: dec.verificationStatus === 'verified' ? 0.9 : 0.78,
        included: true,
        inclusionReason: `Accepted project decision (${dec.verificationStatus})`,
      });
    }

    // 3. Retrieved Verified Memories (Project + Global)
    const combinedMemories = [...projMemories.items, ...globalMemories.items].sort(
      (a, b) => b.score - a.score,
    );
    for (const item of combinedMemories) {
      rawDrafts.push({
        itemType: 'memory',
        referenceId: item.memory.id,
        title: item.memory.title,
        content: item.memory.content,
        sourceLabel: `${item.memory.scope === 'project' ? 'Project' : 'Global'} Memory (${item.memory.memoryType}, ${item.memory.verificationStatus})`,
        relevanceScore: item.score,
        included: true,
        inclusionReason: `Matched via ${item.matchedBy.join(' + ') || 'relevance'} (score ${item.score})`,
      });
    }

    // 5. Explicitly selected Agent Skills
    if (input.skillSlugs && input.skillSlugs.length > 0 && this.skillsService) {
      const skillItems = await this.skillsService.buildContextItemsForSlugs(
        userId,
        input.projectId,
        input.skillSlugs,
      );
      for (const s of skillItems) {
        rawDrafts.push({
          itemType: 'personal_instruction',
          referenceId: null,
          title: s.title,
          content: s.content,
          sourceLabel: s.sourceLabel,
          relevanceScore: 0.95,
          included: true,
          inclusionReason: `Explicitly attached Agent Skill (${s.slug})`,
        });
      }
    }

    // Deduplicate & enforce token budget
    const seenFingerprints = new Set<string>();
    let duplicatesRemoved = 0;
    let runningTokens = 0;
    const finalized: DraftItem[] = [];

    for (const draft of rawDrafts) {
      const fingerprint = `${draft.title.toLowerCase().trim()}::${draft.content.toLowerCase().trim().slice(0, 120)}`;
      if (seenFingerprints.has(fingerprint)) {
        duplicatesRemoved++;
        finalized.push({
          ...draft,
          included: false,
          inclusionReason: 'Excluded as duplicate content',
        });
        continue;
      }
      seenFingerprints.add(fingerprint);

      const itemTokens = Math.ceil((draft.title.length + draft.content.length) / 4);
      if (runningTokens + itemTokens > input.tokenBudget && finalized.some((f) => f.included)) {
        finalized.push({
          ...draft,
          included: false,
          inclusionReason: `Excluded to stay within ${input.tokenBudget} token budget`,
        });
        continue;
      }

      runningTokens += itemTokens;
      finalized.push(draft);
    }

    const compiledContext = this.renderContextBlock(input.taskTitle, input.queryText, finalized);
    const compiledInstructions = this.renderPlatformInstructions(
      input.targetPlatform,
      input.taskTitle,
      finalized,
    );
    const estimatedTokens = Math.ceil(
      (compiledContext.length + compiledInstructions.length) / 4,
    );

    const { score, breakdown } = this.computeQualityScore(
      finalized,
      duplicatesRemoved,
      Boolean(personal.identity.summary || personal.identity.confirmedInstructions.length > 0),
      Boolean(dna.technologyProfile || dna.architecture),
      combinedMemories.length,
    );

    const saved = await this.drizzleService.db.transaction(async (tx) => {
      const [pkg] = await tx
        .insert(contextPackages)
        .values({
          userId,
          projectId: input.projectId,
          taskTitle: input.taskTitle,
          queryText: input.queryText,
          targetPlatform: input.targetPlatform,
          tokenBudget: input.tokenBudget,
          estimatedTokens,
          qualityScore: score,
          qualityBreakdown: breakdown,
          compiledContext,
          compiledInstructions,
        })
        .returning();

      const itemRows =
        finalized.length > 0
          ? await tx
              .insert(contextPackageItems)
              .values(
                finalized.map((item) => ({
                  contextPackageId: pkg!.id,
                  itemType: item.itemType,
                  referenceId: item.referenceId,
                  title: item.title.slice(0, 200),
                  content: item.content,
                  sourceLabel: item.sourceLabel.slice(0, 255),
                  relevanceScore: item.relevanceScore,
                  included: item.included,
                  inclusionReason: item.inclusionReason.slice(0, 300),
                })),
              )
              .returning()
          : [];

      return this.toDto(pkg!, itemRows);
    });

    await this.auditService.record({
      userId,
      projectId: input.projectId,
      action: 'context_studio.package.generate',
      resourceType: 'context_package',
      resourceId: saved.id,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: {
        qualityScore: saved.qualityScore,
        estimatedTokens: saved.estimatedTokens,
        targetPlatform: input.targetPlatform,
      },
    });

    return saved;
  }

  async listPackages(projectId: string, userId: string): Promise<ContextPackageDto[]> {
    await this.projectAccess.assertAccess(projectId, userId, 'viewer');

    const rows = await this.drizzleService.db
      .select()
      .from(contextPackages)
      .where(eq(contextPackages.projectId, projectId))
      .orderBy(desc(contextPackages.createdAt))
      .limit(20);

    const results: ContextPackageDto[] = [];
    for (const pkg of rows) {
      const items = await this.drizzleService.db
        .select()
        .from(contextPackageItems)
        .where(eq(contextPackageItems.contextPackageId, pkg.id));
      results.push(this.toDto(pkg, items));
    }
    return results;
  }

  async getPackage(packageId: string, userId: string): Promise<ContextPackageDto> {
    const [pkg] = await this.drizzleService.db
      .select()
      .from(contextPackages)
      .where(eq(contextPackages.id, packageId))
      .limit(1);

    if (!pkg) {
      throw new NotFoundException({
        code: 'CONTEXT_PACKAGE_NOT_FOUND',
        message: 'Context package not found',
      });
    }

    await this.projectAccess.assertAccess(pkg.projectId, userId, 'viewer');

    const items = await this.drizzleService.db
      .select()
      .from(contextPackageItems)
      .where(eq(contextPackageItems.contextPackageId, pkg.id));

    return this.toDto(pkg, items);
  }

  async updatePackage(
    packageId: string,
    userId: string,
    input: UpdateContextPackagePayload,
    meta: AuthRequestMeta,
  ): Promise<ContextPackageDto> {
    const existing = await this.getPackage(packageId, userId);
    // Editing always requires the editor role on the project. Being the original creator is not
    // enough: a member who was later downgraded to viewer must not keep write access.
    await this.projectAccess.assertAccess(existing.projectId, userId, 'editor');

    const nextContext = input.compiledContext ?? existing.compiledContext;
    const nextInstructions = input.compiledInstructions ?? existing.compiledInstructions;
    const nextTokens = Math.ceil((nextContext.length + nextInstructions.length) / 4);

    await this.drizzleService.db
      .update(contextPackages)
      .set({
        compiledContext: nextContext,
        compiledInstructions: nextInstructions,
        estimatedTokens: nextTokens,
        updatedAt: new Date(),
      })
      .where(eq(contextPackages.id, packageId));

    await this.auditService.record({
      userId,
      projectId: existing.projectId,
      action: 'context_studio.package.update',
      resourceType: 'context_package',
      resourceId: packageId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    return this.getPackage(packageId, userId);
  }

  private renderContextBlock(taskTitle: string, queryText: string, items: DraftItem[]): string {
    const included = items.filter((i) => i.included);
    const sections: string[] = [
      `# Task: ${taskTitle}`,
      `## Objective\n${queryText}`,
    ];

    for (const item of included) {
      sections.push(`## ${item.title}\n_Source: ${item.sourceLabel}_\n${item.content}`);
    }

    return sections.join('\n\n');
  }

  private renderPlatformInstructions(
    platform: TargetPlatform,
    taskTitle: string,
    items: DraftItem[],
  ): string {
    const included = items.filter((i) => i.included);
    const instructions = included.filter((i) => i.itemType === 'personal_instruction');
    const decisions = included.filter((i) => i.itemType === 'project_decision');
    const dna = included.filter((i) => i.itemType === 'project_dna');

    const headerMap: Record<TargetPlatform, string> = {
      claude_md: '# CLAUDE.md — Task Instructions',
      agents_md: '# AGENTS.md — Agent Execution Context',
      cursor_rules: '# .cursorrules — Project & Personal Constraints',
      copilot_instructions: '# .github/copilot-instructions.md',
      generic_prompt: '# AI Assistant Instructions',
    };

    const lines: string[] = [
      headerMap[platform],
      `Target Task: ${taskTitle}`,
      '',
      '## Constraints & Personal Preferences',
      ...(instructions.length > 0
        ? instructions.map((i) =>
            i.sourceLabel.startsWith('Agent Skill')
              ? `- Apply ${i.title} (full playbook included in context).`
              : `- ${i.content}`,
          )
        : ['- Follow clean, well-typed, minimal-diff engineering practices.']),
      '',
      '## Project Conventions & Architecture',
      ...(dna.length > 0 ? dna.map((d) => d.content) : ['- Respect existing repository structure.']),
    ];

    if (decisions.length > 0) {
      lines.push('', '## Accepted Project Decisions');
      for (const dec of decisions) {
        lines.push(`- ${dec.title}: ${dec.content}`);
      }
    }

    return lines.join('\n');
  }

  private computeQualityScore(
    items: DraftItem[],
    duplicatesRemoved: number,
    hasPersonal: boolean,
    hasDna: boolean,
    memoryCount: number,
  ): { score: number; breakdown: ContextQualityBreakdownDto } {
    const included = items.filter((i) => i.included);

    const completeness =
      (hasPersonal ? 35 : 10) + (hasDna ? 35 : 10) + (memoryCount > 0 ? 30 : 10);
    const avgRelevance =
      included.length > 0
        ? Math.round(
            (included.reduce((acc, i) => acc + i.relevanceScore, 0) / included.length) * 100,
          )
        : 30;
    const freshness = memoryCount > 0 ? 88 : 70;
    const deduplication = duplicatesRemoved === 0 ? 100 : Math.max(75, 100 - duplicatesRemoved * 5);
    const constraintsCoverage =
      included.some((i) => i.itemType === 'personal_instruction' || i.itemType === 'project_decision')
        ? 95
        : 65;

    const score = Math.round(
      completeness * 0.3 +
        avgRelevance * 0.25 +
        freshness * 0.15 +
        deduplication * 0.15 +
        constraintsCoverage * 0.15,
    );

    const reasoning: string[] = [
      hasPersonal
        ? 'Included Personal Intelligence Profile and workstyle preferences.'
        : 'Personal Intelligence Profile is sparse; add preferences for stronger personalization.',
      hasDna
        ? 'Grounded in Project DNA stack and architecture conventions.'
        : 'No Project DNA scan found yet; run a read-only Project DNA scan to improve grounding.',
      memoryCount > 0
        ? `Retrieved ${memoryCount} verified memory item(s) relevant to the task.`
        : 'No verified memories matched this task query yet.',
    ];

    if (duplicatesRemoved > 0) {
      reasoning.push(`Removed ${duplicatesRemoved} duplicate item(s) during context assembly.`);
    }

    return {
      score: Math.min(100, Math.max(0, score)),
      breakdown: {
        completeness: Math.min(100, completeness),
        relevance: Math.min(100, avgRelevance),
        freshness,
        deduplication,
        constraintsCoverage,
        reasoning,
      },
    };
  }

  private toDto(
    pkg: typeof contextPackages.$inferSelect,
    items: Array<typeof contextPackageItems.$inferSelect>,
  ): ContextPackageDto {
    return {
      id: pkg.id,
      userId: pkg.userId,
      projectId: pkg.projectId,
      taskTitle: pkg.taskTitle,
      queryText: pkg.queryText,
      targetPlatform: pkg.targetPlatform as TargetPlatform,
      tokenBudget: pkg.tokenBudget,
      estimatedTokens: pkg.estimatedTokens,
      qualityScore: pkg.qualityScore,
      qualityBreakdown: pkg.qualityBreakdown,
      compiledContext: pkg.compiledContext,
      compiledInstructions: pkg.compiledInstructions,
      items: items.map((i): ContextPackageItemDto => ({
        id: i.id,
        itemType: i.itemType as ContextItemType,
        referenceId: i.referenceId,
        title: i.title,
        content: i.content,
        sourceLabel: i.sourceLabel,
        relevanceScore: i.relevanceScore,
        included: i.included,
        inclusionReason: i.inclusionReason,
      })),
      createdAt: pkg.createdAt.toISOString(),
      updatedAt: pkg.updatedAt.toISOString(),
    };
  }
}
