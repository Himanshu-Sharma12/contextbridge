import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type {
  AnalyzeProjectDnaPayload,
  CreateProjectDecisionPayload,
  ProjectArchitectureDto,
  ProjectDecisionDto,
  ProjectDnaSnapshotDto,
  ProjectScanDto,
  ProjectTechnologyProfileDto,
  RepositoryIntelligenceDto,
  UpdateProjectDecisionPayload,
} from '@contextbridge/shared-types';
import { AuditService } from '../../common/audit/audit.service';
import { DrizzleService } from '../../database/drizzle.service';
import {
  documents,
  projectArchitecture,
  projectDecisions,
  projectRepositoryProfiles,
  projectScans,
  projectTechnologyProfiles,
} from '../../database/schema';
import type { AuthRequestMeta } from '../auth/auth.service';
import { DocumentsService } from '../documents/documents.service';
import { ProjectAccessService } from '../projects/project-access.service';
import {
  type AnalysisContext,
  type AnalyzedFileInput,
  type LocalScanResult,
  ProjectDnaAnalyzerService,
} from './project-dna-analyzer.service';
import { RepositoryIntelligenceService } from './repository-intelligence.service';

@Injectable()
export class ProjectDnaService {
  constructor(
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
    @Inject(ProjectAccessService) private readonly projectAccess: ProjectAccessService,
    @Inject(DocumentsService) private readonly documentsService: DocumentsService,
    @Inject(ProjectDnaAnalyzerService) private readonly analyzer: ProjectDnaAnalyzerService,
    @Inject(RepositoryIntelligenceService)
    private readonly repoIntel: RepositoryIntelligenceService,
    @Inject(AuditService) private readonly auditService: AuditService,
  ) {}

  async getSnapshot(projectId: string, userId: string): Promise<ProjectDnaSnapshotDto> {
    await this.projectAccess.assertAccess(projectId, userId, 'viewer');

    const [scans, techRows, archRows, repoRows, decisionRows] = await Promise.all([
      this.drizzleService.db
        .select()
        .from(projectScans)
        .where(eq(projectScans.projectId, projectId))
        .orderBy(desc(projectScans.createdAt))
        .limit(10),
      this.drizzleService.db
        .select()
        .from(projectTechnologyProfiles)
        .where(eq(projectTechnologyProfiles.projectId, projectId))
        .orderBy(desc(projectTechnologyProfiles.createdAt))
        .limit(1),
      this.drizzleService.db
        .select()
        .from(projectArchitecture)
        .where(eq(projectArchitecture.projectId, projectId))
        .orderBy(desc(projectArchitecture.createdAt))
        .limit(1),
      this.drizzleService.db
        .select()
        .from(projectRepositoryProfiles)
        .where(eq(projectRepositoryProfiles.projectId, projectId))
        .orderBy(desc(projectRepositoryProfiles.createdAt))
        .limit(1),
      this.drizzleService.db
        .select()
        .from(projectDecisions)
        .where(eq(projectDecisions.projectId, projectId))
        .orderBy(desc(projectDecisions.createdAt)),
    ]);

    const scanDtos = scans.map((s) => this.toScanDto(s));

    return {
      projectId,
      latestScan: scanDtos[0] ?? null,
      technologyProfile: techRows[0] ? this.toTechDto(techRows[0]) : null,
      architecture: archRows[0] ? this.toArchDto(archRows[0]) : null,
      repositoryIntelligence: repoRows[0] ? this.toRepoDto(repoRows[0]) : null,
      decisions: decisionRows.map((d) => this.toDecisionDto(d)),
      scans: scanDtos,
    };
  }

  async analyzeProject(
    projectId: string,
    userId: string,
    input: AnalyzeProjectDnaPayload,
    meta: AuthRequestMeta,
  ): Promise<ProjectDnaSnapshotDto> {
    await this.projectAccess.assertAccess(projectId, userId, 'editor');

    let files: AnalyzedFileInput[] = [];
    let sourceLabel = 'uploaded_docs';
    let analysisContext: AnalysisContext = {};

    if (input.mode === 'local_readonly') {
      let result: LocalScanResult;
      try {
        result = await this.analyzer.readLocalDirectoryReadOnly(input.localPath!);
      } catch (err) {
        if (err instanceof ForbiddenException) {
          // The requested path is deliberately not recorded: it is attacker-controlled input.
          await this.auditService.record({
            userId,
            projectId,
            action: 'project_dna.analyze',
            resourceType: 'project',
            resourceId: projectId,
            outcome: 'denied',
            requestId: meta.requestId ?? null,
            ipAddress: meta.ipAddress ?? null,
            metadata: { mode: input.mode, reason: 'local_path_not_authorized' },
          });
        }
        throw err;
      }
      files = result.files;
      sourceLabel = `local:${result.label}`;
      analysisContext = { allPaths: result.allPaths, stats: result.stats };
    } else if (input.mode === 'inline_files') {
      files = input.files ?? [];
      sourceLabel = `inline_bundle (${files.length} files)`;
    } else {
      const projectDocs = await this.drizzleService.db
        .select()
        .from(documents)
        .where(and(eq(documents.projectId, projectId), isNull(documents.deletedAt)))
        .orderBy(desc(documents.updatedAt))
        .limit(25);

      for (const doc of projectDocs) {
        const downloaded = await this.documentsService.downloadDocument(doc.id, userId);
        files.push({
          path: doc.filename,
          content: downloaded.content.toString('utf8'),
        });
      }
      sourceLabel = `project_documents (${files.length} docs)`;
    }

    const analysis = this.analyzer.analyzeFiles(files, analysisContext);
    const gitInfo =
      input.mode === 'local_readonly'
        ? await this.repoIntel.inspectGitRepository(
            this.analyzer.resolveAuthorizedDirectory(input.localPath!).canonicalPath,
          )
        : {
            isGitRepo: false,
            currentBranch: null,
            branches: [],
            remotes: [],
            recentCommits: [],
          };

    const prevRepoRows = await this.drizzleService.db
      .select()
      .from(projectRepositoryProfiles)
      .where(eq(projectRepositoryProfiles.projectId, projectId))
      .orderBy(desc(projectRepositoryProfiles.createdAt))
      .limit(1);

    const repoOutput = this.repoIntel.analyzeRepository({
      files,
      ...(analysisContext.allPaths ? { allKnownPaths: analysisContext.allPaths } : {}),
      languages: analysis.languages,
      frameworks: analysis.frameworks,
      databases: analysis.databases,
      dependencies: analysis.dependencies,
      gitInfo,
      previous: prevRepoRows[0] ?? null,
    });

    await this.drizzleService.db.transaction(async (tx) => {
      const [scan] = await tx
        .insert(projectScans)
        .values({
          projectId,
          triggeredBy: userId,
          scanType: input.mode,
          sourceLabel: sourceLabel.slice(0, 480),
          status: 'completed',
          filesScanned: analysis.filesScanned,
        })
        .returning();

      await tx.insert(projectTechnologyProfiles).values({
        projectId,
        scanId: scan!.id,
        languages: analysis.languages,
        frameworks: analysis.frameworks,
        databases: analysis.databases,
        dependencies: analysis.dependencies,
        evidenceRefs: analysis.techEvidenceRefs,
      });

      await tx.insert(projectArchitecture).values({
        projectId,
        scanId: scan!.id,
        summary: analysis.summary,
        components: analysis.components,
        conventions: analysis.conventions,
        evidenceRefs: analysis.archEvidenceRefs,
      });

      await tx.insert(projectRepositoryProfiles).values({
        projectId,
        scanId: scan!.id,
        gitInfo: repoOutput.gitInfo,
        classification: repoOutput.classification,
        architectureLayers: repoOutput.architectureLayers,
        apiRoutes: repoOutput.apiRoutes,
        databaseInfo: repoOutput.databaseInfo,
        toolingAndCi: repoOutput.toolingAndCi,
        securityFindings: repoOutput.securityFindings,
        fileHashes: repoOutput.fileHashes,
        incrementalStats: repoOutput.incrementalStats,
        evidenceRefs: repoOutput.evidenceRefs,
      });
    });

    await this.auditService.record({
      userId,
      projectId,
      action: 'project_dna.analyze',
      resourceType: 'project',
      resourceId: projectId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: { mode: input.mode, filesScanned: analysis.filesScanned },
    });

    return this.getSnapshot(projectId, userId);
  }

  async createDecision(
    projectId: string,
    userId: string,
    input: CreateProjectDecisionPayload,
    meta: AuthRequestMeta,
  ): Promise<ProjectDecisionDto> {
    await this.projectAccess.assertAccess(projectId, userId, 'editor');

    const [created] = await this.drizzleService.db
      .insert(projectDecisions)
      .values({
        projectId,
        createdBy: userId,
        title: input.title,
        context: input.context,
        decision: input.decision,
        consequences: input.consequences ?? null,
        status: input.status,
        verificationStatus: 'verified',
        sourceRefs: input.sourceRefs,
      })
      .returning();

    await this.auditService.record({
      userId,
      projectId,
      action: 'project_dna.decision.create',
      resourceType: 'project_decision',
      resourceId: created!.id,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    return this.toDecisionDto(created!);
  }

  async updateDecision(
    projectId: string,
    decisionId: string,
    userId: string,
    input: UpdateProjectDecisionPayload,
    meta: AuthRequestMeta,
  ): Promise<ProjectDecisionDto> {
    await this.projectAccess.assertAccess(projectId, userId, 'editor');

    const [updated] = await this.drizzleService.db
      .update(projectDecisions)
      .set({
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.verificationStatus !== undefined
          ? { verificationStatus: input.verificationStatus }
          : {}),
        ...(input.decision !== undefined ? { decision: input.decision } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(projectDecisions.id, decisionId), eq(projectDecisions.projectId, projectId)))
      .returning();

    if (!updated) {
      throw new NotFoundException({
        code: 'DECISION_NOT_FOUND',
        message: 'Project decision not found',
      });
    }

    await this.auditService.record({
      userId,
      projectId,
      action: 'project_dna.decision.update',
      resourceType: 'project_decision',
      resourceId: decisionId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    return this.toDecisionDto(updated);
  }

  private toScanDto(row: typeof projectScans.$inferSelect): ProjectScanDto {
    return {
      id: row.id,
      projectId: row.projectId,
      scanType: row.scanType as ProjectScanDto['scanType'],
      sourceLabel: row.sourceLabel,
      status: row.status as ProjectScanDto['status'],
      filesScanned: row.filesScanned,
      errorMessage: row.errorMessage,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private toTechDto(
    row: typeof projectTechnologyProfiles.$inferSelect,
  ): ProjectTechnologyProfileDto {
    return {
      id: row.id,
      projectId: row.projectId,
      scanId: row.scanId,
      languages: row.languages,
      frameworks: row.frameworks,
      databases: row.databases,
      dependencies: row.dependencies,
      evidenceRefs: row.evidenceRefs,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private toArchDto(row: typeof projectArchitecture.$inferSelect): ProjectArchitectureDto {
    return {
      id: row.id,
      projectId: row.projectId,
      scanId: row.scanId,
      summary: row.summary,
      components: row.components,
      conventions: row.conventions,
      evidenceRefs: row.evidenceRefs,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private toDecisionDto(row: typeof projectDecisions.$inferSelect): ProjectDecisionDto {
    return {
      id: row.id,
      projectId: row.projectId,
      title: row.title,
      context: row.context,
      decision: row.decision,
      consequences: row.consequences,
      status: row.status as ProjectDecisionDto['status'],
      verificationStatus: row.verificationStatus as ProjectDecisionDto['verificationStatus'],
      sourceRefs: row.sourceRefs,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private toRepoDto(
    row: typeof projectRepositoryProfiles.$inferSelect,
  ): RepositoryIntelligenceDto {
    return {
      id: row.id,
      projectId: row.projectId,
      scanId: row.scanId,
      gitInfo: row.gitInfo,
      classification: row.classification,
      architectureLayers: row.architectureLayers,
      apiRoutes: row.apiRoutes,
      databaseInfo: row.databaseInfo,
      toolingAndCi: row.toolingAndCi,
      securityFindings: row.securityFindings,
      incrementalStats: row.incrementalStats,
      evidenceRefs: row.evidenceRefs,
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
