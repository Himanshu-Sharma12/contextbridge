import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { open, readFile, rename, rm } from 'node:fs/promises';
import { join, relative, isAbsolute, sep } from 'node:path';
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import type {
  ExportPreviewPayload,
  ExportWritePayload,
  WorkflowExportFileName,
  WorkflowExportFilePreviewDto,
  WorkflowExportPreviewDto,
  WorkflowExportWriteResultDto,
  WorkflowGraphDto,
} from '@contextbridge/shared-types';
import { AuditService } from '../../common/audit/audit.service';
import { APP_ENV, type AppEnv } from '../../config/tokens';
import { DrizzleService } from '../../database/drizzle.service';
import { aiUsageEvents, tasks } from '../../database/schema';
import type { AuthRequestMeta } from '../auth/auth.service';
import { PersonalIntelligenceService } from '../personal-intelligence/personal-intelligence.service';
import { ProjectDnaAnalyzerService } from '../project-dna/project-dna-analyzer.service';
import { ProjectDnaService } from '../project-dna/project-dna.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { TimelineService } from '../working-state/timeline.service';
import { WorkingStateStore } from '../working-state/working-state.store';
import { EXPORT_FILE_NAMES, type ExportContext, contentHashOf, renderExportFile } from './workflow-export-render';
import { WorkflowService } from './workflow.service';

/** The ONLY directory the export may touch, relative to the linked repository root. */
const EXPORT_DIR = 'contextbridge';

const sha = (buf: Buffer | string) => createHash('sha256').update(buf).digest('hex');

@Injectable()
export class WorkflowExportService {
  constructor(
    @Inject(APP_ENV) private readonly env: AppEnv,
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
    @Inject(ProjectAccessService) private readonly projectAccess: ProjectAccessService,
    @Inject(WorkflowService) private readonly workflow: WorkflowService,
    @Inject(WorkingStateStore) private readonly store: WorkingStateStore,
    @Inject(ProjectDnaService) private readonly projectDna: ProjectDnaService,
    @Inject(ProjectDnaAnalyzerService) private readonly analyzer: ProjectDnaAnalyzerService,
    @Inject(PersonalIntelligenceService) private readonly personal: PersonalIntelligenceService,
    @Inject(TimelineService) private readonly timeline: TimelineService,
    @Inject(AuditService) private readonly auditService: AuditService,
  ) {}

  // -------------------------------------------------------------------------------------------
  // Rendering (read-only)
  // -------------------------------------------------------------------------------------------

  private async context(projectId: string, userId: string, version: number | undefined): Promise<{ ctx: ExportContext; graph: WorkflowGraphDto }> {
    let graph: WorkflowGraphDto;
    if (version !== undefined) {
      graph = (await this.workflow.getVersion(projectId, userId, version)).graph;
    } else {
      graph = await this.workflow.buildLive(projectId, userId, 'editor');
    }
    const state = await this.store.find(projectId);
    const [dna, personal, usageRows, activeTask] = await Promise.all([
      this.projectDna.getSnapshot(projectId, userId).catch(() => null),
      this.personal.getSnapshot(userId).catch(() => null),
      this.drizzleService.db.select().from(aiUsageEvents).where(eq(aiUsageEvents.projectId, projectId)).orderBy(desc(aiUsageEvents.createdAt)).limit(500),
      state?.activeTaskId ? this.drizzleService.db.select({ title: tasks.title }).from(tasks).where(eq(tasks.id, state.activeTaskId)).limit(1) : Promise.resolve([]),
    ]);
    const ctx: ExportContext = {
      graph,
      version: version ?? null,
      dna,
      personal,
      usage: usageRows.map((u) => ({
        sessionId: u.sessionId, handoffId: u.handoffId, provider: u.provider, model: u.model, measurementSource: u.measurementSource,
        inputTokens: u.inputTokens, outputTokens: u.outputTokens, estimatedCostUsd: u.estimatedCostUsd, createdAt: u.createdAt.toISOString(),
      })),
      state: { currentPhase: state?.currentPhase ?? null, summary: state?.summary ?? '', activeTaskTitle: activeTask[0]?.title ?? null },
    };
    return { ctx, graph };
  }

  /** Inspects the export directory without creating anything. */
  private inspectTarget(root: string | null, name: WorkflowExportFileName): { exists: boolean | null; existingHash: string | null; regular: boolean } {
    if (!root) return { exists: null, existingHash: null, regular: true };
    const dir = join(root, EXPORT_DIR);
    try {
      const dirInfo = lstatSync(dir);
      if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) return { exists: true, existingHash: null, regular: false };
    } catch {
      return { exists: false, existingHash: null, regular: true }; // directory does not exist yet
    }
    try {
      const info = lstatSync(join(dir, name));
      if (!info.isFile()) return { exists: true, existingHash: null, regular: false };
      return { exists: true, existingHash: null, regular: true };
    } catch {
      return { exists: false, existingHash: null, regular: true };
    }
  }

  private async readHash(root: string, name: WorkflowExportFileName): Promise<string | null> {
    try {
      return sha(await readFile(join(root, EXPORT_DIR, name)));
    } catch {
      return null;
    }
  }

  private resolveRoot(repositoryPath: string | null): string | null {
    if (!repositoryPath) return null;
    try {
      return this.analyzer.resolveAuthorizedDirectory(repositoryPath).canonicalPath;
    } catch {
      return null; // no longer authorized
    }
  }

  async preview(projectId: string, userId: string, input: ExportPreviewPayload): Promise<WorkflowExportPreviewDto> {
    await this.projectAccess.assertAccess(projectId, userId, 'editor');
    const { ctx, graph } = await this.context(projectId, userId, input.version);
    const state = await this.store.find(projectId);
    const root = this.resolveRoot(state?.repositoryPath ?? null);
    const names = (input.files ?? EXPORT_FILE_NAMES).filter((n, i, all) => all.indexOf(n) === i);

    const files: WorkflowExportFilePreviewDto[] = [];
    for (const name of names) {
      const content = renderExportFile(name, ctx);
      const hash = contentHashOf(content);
      const target = this.inspectTarget(root, name);
      const existingHash = target.exists && target.regular && root ? await this.readHash(root, name) : null;
      files.push({
        name,
        relativePath: `${EXPORT_DIR}/${name}`,
        content,
        contentHash: hash,
        bytes: Buffer.byteLength(content),
        exists: target.exists,
        existingHash,
        identicalToExisting: existingHash !== null && existingHash === hash,
        wouldOverwrite: target.exists === true,
        containsPersonalData: name === 'PERSONAL_CODING_DNA.md',
      });
    }

    let writeBlockedReason: string | null = null;
    if (!this.env.PROJECT_EXPORT_WRITE_ENABLED) writeBlockedReason = 'Writing into repositories is disabled on this server (PROJECT_EXPORT_WRITE_ENABLED). You can still download the reports.';
    else if (!state?.repositoryPath) writeBlockedReason = 'No repository is linked to this project.';
    else if (!root) writeBlockedReason = 'The linked folder is no longer inside an authorized scan root.';

    return {
      version: input.version ?? null,
      graphHash: graph.contentHash,
      files,
      repository: {
        linked: Boolean(state?.repositoryPath),
        label: state?.repositoryLabel ?? null,
        writeEnabled: this.env.PROJECT_EXPORT_WRITE_ENABLED,
        writeBlockedReason,
        directory: `${EXPORT_DIR}/`,
      },
    };
  }

  /** For browser downloads: renders a single report without touching the repository. */
  async download(projectId: string, userId: string, name: WorkflowExportFileName, version?: number): Promise<{ name: WorkflowExportFileName; content: string; contentHash: string }> {
    await this.projectAccess.assertAccess(projectId, userId, 'editor');
    const { ctx } = await this.context(projectId, userId, version);
    const content = renderExportFile(name, ctx);
    return { name, content, contentHash: contentHashOf(content) };
  }

  // -------------------------------------------------------------------------------------------
  // Writing: only after explicit confirmation, only inside <repo>/contextbridge/
  // -------------------------------------------------------------------------------------------

  async write(projectId: string, userId: string, input: ExportWritePayload, meta: AuthRequestMeta): Promise<WorkflowExportWriteResultDto> {
    await this.projectAccess.assertAccess(projectId, userId, 'editor');

    if (!this.env.PROJECT_EXPORT_WRITE_ENABLED) {
      throw new ForbiddenException({
        code: 'EXPORT_WRITE_DISABLED',
        message: 'Writing report files into repositories is disabled on this server. Download the reports instead, or ask the operator to set PROJECT_EXPORT_WRITE_ENABLED=true.',
      });
    }
    const state = await this.store.find(projectId);
    if (!state?.repositoryPath) {
      throw new BadRequestException({ code: 'REPOSITORY_NOT_LINKED', message: 'Link a repository to this project before exporting into it.' });
    }
    const root = this.resolveRoot(state.repositoryPath);
    if (!root) {
      throw new ForbiddenException({ code: 'LOCAL_PATH_NOT_AUTHORIZED', message: 'The linked folder is no longer inside an authorized scan root.' });
    }

    // Re-render and verify the user is writing exactly what they reviewed.
    const { ctx } = await this.context(projectId, userId, input.version);
    const rendered = new Map<WorkflowExportFileName, string>();
    for (const f of input.files) {
      const content = renderExportFile(f.name, ctx);
      if (contentHashOf(content) !== f.contentHash) {
        throw new ConflictException({
          code: 'EXPORT_CONTENT_CHANGED',
          message: `${f.name} changed since you previewed it. Preview the export again before writing.`,
        });
      }
      rendered.set(f.name, content);
    }

    const dir = this.prepareDirectory(root);
    const written: WorkflowExportWriteResultDto['written'] = [];
    const skipped: WorkflowExportWriteResultDto['skipped'] = [];

    for (const f of input.files) {
      const content = rendered.get(f.name)!;
      const target = join(dir, f.name); // f.name is a validated enum value: no traversal possible
      let existing: ReturnType<typeof lstatSync> | null = null;
      try {
        existing = lstatSync(target);
      } catch {
        existing = null;
      }

      if (!existing) {
        const handle = await open(target, 'wx', 0o644); // fails if the file appeared meanwhile: never clobbers
        try {
          await handle.writeFile(content, 'utf8');
        } finally {
          await handle.close();
        }
        written.push({ name: f.name, relativePath: `${EXPORT_DIR}/${f.name}`, bytes: Buffer.byteLength(content), overwritten: false });
        continue;
      }

      if (!existing.isFile()) {
        skipped.push({ name: f.name, reason: 'An entry with this name exists but is not a regular file (or is a link). It was left untouched.' });
        continue;
      }
      if (!f.overwrite) {
        skipped.push({ name: f.name, reason: 'The file already exists and overwriting was not confirmed. It was left untouched.' });
        continue;
      }
      const currentHash = await this.readHash(root, f.name);
      if (!f.existingHash || f.existingHash !== currentHash) {
        throw new ConflictException({
          code: 'EXPORT_EXISTING_FILE_CHANGED',
          message: `${f.name} on disk is not the version you reviewed (it was edited, or you did not review it). Preview again and confirm the overwrite.`,
        });
      }
      if (currentHash === contentHashOf(content)) {
        skipped.push({ name: f.name, reason: 'The existing file is already identical; nothing to write.' });
        continue;
      }
      // Replace atomically: write a sibling temp file exclusively, then rename over the target.
      const temp = join(dir, `.${f.name}.${randomBytes(6).toString('hex')}.tmp`);
      const handle = await open(temp, 'wx', 0o644);
      try {
        await handle.writeFile(content, 'utf8');
      } finally {
        await handle.close();
      }
      try {
        await rename(temp, target);
      } catch (err) {
        await rm(temp, { force: true });
        throw err;
      }
      written.push({ name: f.name, relativePath: `${EXPORT_DIR}/${f.name}`, bytes: Buffer.byteLength(content), overwritten: true });
    }

    await this.auditService.record({
      userId,
      projectId,
      action: 'workflow.export.write',
      resourceType: 'project',
      resourceId: projectId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: { written: written.map((w) => w.name), skipped: skipped.map((s) => s.name) }, // names only, never content or paths
    });
    await this.timeline.recordSafe({
      projectId,
      eventType: 'workflow_exported',
      summary: `Workflow reports written to ${EXPORT_DIR}/: ${written.map((w) => w.name).join(', ') || 'nothing written'}`,
      origin: 'manual',
      createdBy: userId,
    });
    return { written, skipped };
  }

  /** Returns the real path of <root>/contextbridge, creating it only if it does not exist. */
  private prepareDirectory(root: string): string {
    const dir = join(root, EXPORT_DIR);
    let info: ReturnType<typeof lstatSync> | null = null;
    try {
      info = lstatSync(dir);
    } catch {
      info = null;
    }
    if (info && (info.isSymbolicLink() || !info.isDirectory())) {
      throw new BadRequestException({
        code: 'EXPORT_DIRECTORY_UNSAFE',
        message: `${EXPORT_DIR}/ exists but is not a plain directory (it may be a file or a link), so nothing was written.`,
      });
    }
    if (!info) mkdirSync(dir, { mode: 0o755 }); // not recursive: the repository root must already exist
    const real = realpathSync(dir);
    const rel = relative(root, real);
    if (rel.startsWith('..') || isAbsolute(rel) || rel.split(sep)[0] !== EXPORT_DIR) {
      throw new BadRequestException({ code: 'EXPORT_DIRECTORY_UNSAFE', message: 'The export directory resolves outside the repository.' });
    }
    return real;
  }
}

