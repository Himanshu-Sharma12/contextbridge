import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import type {
  AddDocumentVersionPayload,
  AllowedDocumentMime,
  DocumentDetailDto,
  DocumentProcessingJobDto,
  DocumentScope,
  DocumentStatus,
  DocumentSummaryDto,
  DocumentType,
  DocumentVersionDto,
  ListDocumentsQuery,
  PaginationMeta,
  ProjectRole,
  UpdateDocumentPayload,
  UploadDocumentPayload,
  UploadDocumentResult,
} from '@contextbridge/shared-types';
import { AuditService } from '../../common/audit/audit.service';
import { APP_LOGGER } from '../../config/tokens';
import { DrizzleService } from '../../database/drizzle.service';
import {
  documents,
  documentVersions,
  pendingFileDeletions,
  projectMembers,
  projects,
  userPreferences,
} from '../../database/schema';
import type { AuthRequestMeta } from '../auth/auth.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { DocumentJobsService } from './document-jobs.service';
import { DocumentValidationService } from './security/document-validation.service';
import { SecretScannerService } from './security/secret-scanner.service';
import {
  DOCUMENT_STORAGE,
  type DocumentStorageAdapter,
} from './storage/storage-adapter.interface';

@Injectable()
export class DocumentsService implements OnModuleInit {
  constructor(
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
    @Inject(ProjectAccessService) private readonly projectAccess: ProjectAccessService,
    @Inject(DOCUMENT_STORAGE) private readonly storage: DocumentStorageAdapter,
    @Inject(DocumentValidationService) private readonly validation: DocumentValidationService,
    @Inject(SecretScannerService) private readonly secretScanner: SecretScannerService,
    @Inject(DocumentJobsService) private readonly jobsService: DocumentJobsService,
    @Inject(AuditService) private readonly auditService: AuditService,
    @Inject(APP_LOGGER) private readonly logger: Logger,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);
      await this.jobsService.recoverStaleJobs(fiveMinutesAgo);
      await this.flushPendingFileDeletions();
    } catch (err) {
      this.logger.warn(
        { errMessage: err instanceof Error ? err.message : 'Unknown init recovery error' },
        'Document startup recovery encountered an error',
      );
    }
  }

  async uploadDocument(
    userId: string,
    input: UploadDocumentPayload,
    meta: AuthRequestMeta,
  ): Promise<UploadDocumentResult> {
    const scope: DocumentScope = input.scope ?? (input.projectId ? 'project' : 'global');
    const projectId = scope === 'project' ? input.projectId! : null;

    if (projectId) {
      await this.projectAccess.assertAccess(projectId, userId, 'editor');
    }

    const validated = this.validation.decodeAndValidateContent({
      filename: input.filename,
      mimeType: input.mimeType,
      ...(input.contentText !== undefined ? { contentText: input.contentText } : {}),
      ...(input.contentBase64 !== undefined ? { contentBase64: input.contentBase64 } : {}),
    });

    const shouldRedact = await this.shouldRedactSecrets(userId);
    const scanResult = this.secretScanner.scanAndRedact(validated.utf8Text);
    const textToPersist = shouldRedact ? scanResult.sanitizedText : validated.utf8Text;
    const bufferToPersist = Buffer.from(textToPersist, 'utf8');
    const sha256 = createHash('sha256').update(bufferToPersist).digest('hex');

    const documentId = randomUUID();
    const versionId = randomUUID();
    const storageKey = this.buildStorageKey(scope, projectId ?? userId, documentId, 1, validated.safeFilename);

    await this.storage.putObject(storageKey, bufferToPersist);

    try {
      await this.drizzleService.db.transaction(async (tx) => {
        await tx.insert(documents).values({
          id: documentId,
          userId,
          projectId,
          scope,
          docType: input.docType,
          filename: validated.safeFilename,
          mimeType: validated.mimeType,
          sizeBytes: bufferToPersist.byteLength,
          storageKey,
          sha256,
          status: 'active',
        });

        await tx.insert(documentVersions).values({
          id: versionId,
          documentId,
          versionNum: 1,
          storageKey,
          mimeType: validated.mimeType,
          sizeBytes: bufferToPersist.byteLength,
          sha256,
          metadata: {
            redactedSecretsCount: shouldRedact ? scanResult.redactedCount : 0,
            detectedSecretTypes: scanResult.detectedTypes,
            redactionApplied: shouldRedact && scanResult.redactedCount > 0,
          },
          createdBy: userId,
        });
      });
    } catch (err) {
      await this.recordOrDeleteFailedUploadFile(storageKey);
      throw err;
    }

    if (input.enqueueProcessingJob) {
      const defaultJobType =
        input.jobType ??
        (input.docType === 'project_doc' ? 'parse_project_doc' : 'extract_memories');
      await this.jobsService.enqueueJob({
        documentId,
        documentVersionId: versionId,
        jobType: defaultJobType,
      });
    }

    await this.auditService.record({
      userId,
      projectId,
      action: 'document.upload',
      resourceType: 'document',
      resourceId: documentId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: {
        scope,
        docType: input.docType,
        sizeBytes: bufferToPersist.byteLength,
        redactedCount: shouldRedact ? scanResult.redactedCount : 0,
      },
    });

    const detail = await this.getDocument(documentId, userId);
    return {
      document: detail,
      secretScan: {
        redactedCount: shouldRedact ? scanResult.redactedCount : 0,
        detectedTypes: scanResult.detectedTypes,
      },
    };
  }

  async addVersion(
    documentId: string,
    userId: string,
    input: AddDocumentVersionPayload,
    meta: AuthRequestMeta,
  ): Promise<DocumentDetailDto> {
    const doc = await this.assertDocumentAccess(documentId, userId, 'editor');

    if (doc.status === 'archived') {
      throw new ConflictException({
        code: 'DOCUMENT_ARCHIVED',
        message: 'Archived documents cannot receive new versions; restore to active first',
      });
    }

    const effectiveMime = (input.mimeType ?? doc.mimeType) as AllowedDocumentMime;
    const validated = this.validation.decodeAndValidateContent({
      filename: doc.filename,
      mimeType: effectiveMime,
      ...(input.contentText !== undefined ? { contentText: input.contentText } : {}),
      ...(input.contentBase64 !== undefined ? { contentBase64: input.contentBase64 } : {}),
    });

    const shouldRedact = await this.shouldRedactSecrets(userId);
    const scanResult = this.secretScanner.scanAndRedact(validated.utf8Text);
    const textToPersist = shouldRedact ? scanResult.sanitizedText : validated.utf8Text;
    const bufferToPersist = Buffer.from(textToPersist, 'utf8');
    const sha256 = createHash('sha256').update(bufferToPersist).digest('hex');

    const versionMaxPre = await this.drizzleService.db
      .select({ maxVersion: sql<number>`coalesce(max(${documentVersions.versionNum}), 0)::int` })
      .from(documentVersions)
      .where(eq(documentVersions.documentId, documentId));
    const tentativeNum = (versionMaxPre[0]?.maxVersion ?? 0) + 1;
    const storageKey = this.buildStorageKey(
      doc.scope as DocumentScope,
      doc.projectId ?? doc.userId,
      doc.id,
      tentativeNum,
      validated.safeFilename,
    );

    await this.storage.putObject(storageKey, bufferToPersist);

    try {
      await this.drizzleService.db.transaction(async (tx) => {
        const lockedRows = await tx
          .select()
          .from(documents)
          .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)))
          .for('update')
          .limit(1);

        const current = lockedRows[0];
        if (!current) {
          throw new NotFoundException({ code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' });
        }
        if (current.status === 'archived') {
          throw new ConflictException({
            code: 'DOCUMENT_ARCHIVED',
            message: 'Archived documents cannot receive new versions',
          });
        }

        const versionMaxRows = await tx
          .select({ maxVersion: sql<number>`coalesce(max(${documentVersions.versionNum}), 0)::int` })
          .from(documentVersions)
          .where(eq(documentVersions.documentId, documentId));

        const nextVersionNum = (versionMaxRows[0]?.maxVersion ?? 0) + 1;

        await tx.insert(documentVersions).values({
          documentId,
          versionNum: nextVersionNum,
          storageKey,
          mimeType: validated.mimeType,
          sizeBytes: bufferToPersist.byteLength,
          sha256,
          metadata: {
            redactedSecretsCount: shouldRedact ? scanResult.redactedCount : 0,
            detectedSecretTypes: scanResult.detectedTypes,
            redactionApplied: shouldRedact && scanResult.redactedCount > 0,
          },
          createdBy: userId,
        });

        await tx
          .update(documents)
          .set({
            mimeType: validated.mimeType,
            sizeBytes: bufferToPersist.byteLength,
            storageKey,
            sha256,
            updatedAt: new Date(),
          })
          .where(eq(documents.id, documentId));
      });
    } catch (err) {
      await this.recordOrDeleteFailedUploadFile(storageKey);
      throw err;
    }

    await this.auditService.record({
      userId,
      projectId: doc.projectId,
      action: 'document.version.add',
      resourceType: 'document',
      resourceId: documentId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    return this.getDocument(documentId, userId);
  }

  async listDocuments(
    userId: string,
    query: ListDocumentsQuery,
  ): Promise<{ items: DocumentSummaryDto[]; pagination: PaginationMeta }> {
    let scopeFilter: SQL;

    if (query.projectId) {
      await this.projectAccess.assertAccess(query.projectId, userId, 'viewer');
      scopeFilter = eq(documents.projectId, query.projectId);
    } else if (query.scope === 'global') {
      scopeFilter = and(eq(documents.scope, 'global'), eq(documents.userId, userId))!;
    } else {
      const memberships = await this.drizzleService.db
        .select({ projectId: projectMembers.projectId })
        .from(projectMembers)
        .innerJoin(projects, eq(projectMembers.projectId, projects.id))
        .where(and(eq(projectMembers.userId, userId), isNull(projects.deletedAt)));

      const accessibleProjectIds = memberships.map((m) => m.projectId);

      if (query.scope === 'project') {
        if (accessibleProjectIds.length === 0) {
          return {
            items: [],
            pagination: { page: query.page, pageSize: query.pageSize, totalItems: 0, totalPages: 0 },
          };
        }
        scopeFilter = and(
          eq(documents.scope, 'project'),
          inArray(documents.projectId, accessibleProjectIds),
        )!;
      } else {
        const globalCond = and(eq(documents.scope, 'global'), eq(documents.userId, userId))!;
        scopeFilter =
          accessibleProjectIds.length > 0
            ? or(
                globalCond,
                and(
                  eq(documents.scope, 'project'),
                  inArray(documents.projectId, accessibleProjectIds),
                )!,
              )!
            : globalCond;
      }
    }

    const conditions: SQL[] = [isNull(documents.deletedAt), scopeFilter];
    if (query.docType) conditions.push(eq(documents.docType, query.docType));
    if (query.status) conditions.push(eq(documents.status, query.status));

    const whereClause = and(...conditions);

    const countRows = await this.drizzleService.db
      .select({ count: sql<number>`count(*)::int` })
      .from(documents)
      .where(whereClause);

    const totalItems = countRows[0]?.count ?? 0;
    const offset = (query.page - 1) * query.pageSize;

    const rows = await this.drizzleService.db
      .select()
      .from(documents)
      .where(whereClause)
      .orderBy(desc(documents.updatedAt), desc(documents.createdAt))
      .limit(query.pageSize)
      .offset(offset);

    return {
      items: rows.map((r) => this.toSummaryDto(r)),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
        totalPages: totalItems === 0 ? 0 : Math.ceil(totalItems / query.pageSize),
      },
    };
  }

  async getDocument(documentId: string, userId: string): Promise<DocumentDetailDto> {
    const doc = await this.assertDocumentAccess(documentId, userId, 'viewer');

    const [versions, jobs] = await Promise.all([
      this.drizzleService.db
        .select()
        .from(documentVersions)
        .where(eq(documentVersions.documentId, doc.id))
        .orderBy(asc(documentVersions.versionNum)),
      this.jobsService.listJobsForDocument(doc.id),
    ]);

    return {
      ...this.toSummaryDto(doc),
      versions: versions.map((v) => this.toVersionDto(v)),
      jobs,
    };
  }

  async updateDocument(
    documentId: string,
    userId: string,
    input: UpdateDocumentPayload,
    meta: AuthRequestMeta,
  ): Promise<DocumentDetailDto> {
    const doc = await this.assertDocumentAccess(documentId, userId, 'editor');

    if (doc.status === 'archived' && input.status !== 'active') {
      throw new ConflictException({
        code: 'DOCUMENT_ARCHIVED',
        message: 'Archived documents are read-only; restore status to active before editing',
      });
    }

    const nextFilename =
      input.filename !== undefined
        ? this.validation.sanitizeFilename(input.filename, doc.mimeType as AllowedDocumentMime)
        : doc.filename;

    await this.drizzleService.db
      .update(documents)
      .set({
        filename: nextFilename,
        status: input.status ?? doc.status,
        updatedAt: new Date(),
      })
      .where(eq(documents.id, documentId));

    await this.auditService.record({
      userId,
      projectId: doc.projectId,
      action: 'document.update',
      resourceType: 'document',
      resourceId: documentId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: { status: input.status ?? doc.status },
    });

    return this.getDocument(documentId, userId);
  }

  async downloadDocument(
    documentId: string,
    userId: string,
    versionNum?: number,
  ): Promise<{ filename: string; mimeType: string; content: Buffer }> {
    const doc = await this.assertDocumentAccess(documentId, userId, 'viewer');

    let storageKey = doc.storageKey;
    let mimeType = doc.mimeType;

    if (versionNum !== undefined) {
      const versionRows = await this.drizzleService.db
        .select()
        .from(documentVersions)
        .where(
          and(
            eq(documentVersions.documentId, documentId),
            eq(documentVersions.versionNum, versionNum),
          ),
        )
        .limit(1);
      const version = versionRows[0];
      if (!version) {
        throw new NotFoundException({
          code: 'DOCUMENT_VERSION_NOT_FOUND',
          message: 'Document version not found',
        });
      }
      storageKey = version.storageKey;
      mimeType = version.mimeType;
    }

    const content = await this.storage.getObject(storageKey);
    return {
      filename: doc.filename,
      mimeType,
      content,
    };
  }

  async enqueueJob(
    documentId: string,
    userId: string,
    params: { jobType: 'extract_memories' | 'parse_project_doc'; documentVersionId?: string },
    meta: AuthRequestMeta,
  ): Promise<DocumentProcessingJobDto> {
    const doc = await this.assertDocumentAccess(documentId, userId, 'editor');

    if (doc.status === 'archived') {
      throw new ConflictException({
        code: 'DOCUMENT_ARCHIVED',
        message: 'Cannot enqueue processing jobs for an archived document',
      });
    }

    let targetVersionId = params.documentVersionId;
    if (targetVersionId) {
      const rows = await this.drizzleService.db
        .select({ id: documentVersions.id })
        .from(documentVersions)
        .where(
          and(
            eq(documentVersions.id, targetVersionId),
            eq(documentVersions.documentId, documentId),
          ),
        )
        .limit(1);
      if (rows.length === 0) {
        throw new NotFoundException({
          code: 'DOCUMENT_VERSION_NOT_FOUND',
          message: 'Document version not found for this document',
        });
      }
    } else {
      const latestRows = await this.drizzleService.db
        .select({ id: documentVersions.id })
        .from(documentVersions)
        .where(eq(documentVersions.documentId, documentId))
        .orderBy(desc(documentVersions.versionNum))
        .limit(1);
      targetVersionId = latestRows[0]?.id;
      if (!targetVersionId) {
        throw new NotFoundException({
          code: 'DOCUMENT_VERSION_NOT_FOUND',
          message: 'No document versions exist',
        });
      }
    }

    const job = await this.jobsService.enqueueJob({
      documentId,
      documentVersionId: targetVersionId,
      jobType: params.jobType,
    });

    await this.auditService.record({
      userId,
      projectId: doc.projectId,
      action: 'document.job.enqueue',
      resourceType: 'document_processing_job',
      resourceId: job.id,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: { documentId, jobType: params.jobType },
    });

    return job;
  }

  async retryJob(
    documentId: string,
    jobId: string,
    userId: string,
    meta: AuthRequestMeta,
  ): Promise<DocumentProcessingJobDto> {
    const doc = await this.assertDocumentAccess(documentId, userId, 'editor');

    if (doc.status === 'archived') {
      throw new ConflictException({
        code: 'DOCUMENT_ARCHIVED',
        message: 'Cannot retry processing jobs for an archived document',
      });
    }
    const retried = await this.jobsService.retryFailedJob(jobId, documentId);

    await this.auditService.record({
      userId,
      projectId: doc.projectId,
      action: 'document.job.retry',
      resourceType: 'document_processing_job',
      resourceId: retried.id,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    return retried;
  }

  async deleteDocument(
    documentId: string,
    userId: string,
    permanent: boolean,
    meta: AuthRequestMeta,
  ): Promise<{ deleted: true; permanent: boolean; pendingCleanupKeys: number }> {
    const doc = await this.assertDocumentAccess(
      documentId,
      userId,
      permanent ? 'owner' : 'editor',
      permanent,
    );

    if (!permanent) {
      await this.drizzleService.db
        .update(documents)
        .set({ deletedAt: new Date(), updatedAt: new Date() })
        .where(eq(documents.id, documentId));

      await this.auditService.record({
        userId,
        projectId: doc.projectId,
        action: 'document.delete.soft',
        resourceType: 'document',
        resourceId: documentId,
        outcome: 'success',
        requestId: meta.requestId ?? null,
        ipAddress: meta.ipAddress ?? null,
      });

      return { deleted: true, permanent: false, pendingCleanupKeys: 0 };
    }

    const keysToDelete = await this.drizzleService.db.transaction(async (tx) => {
      const versionRows = await tx
        .select({ storageKey: documentVersions.storageKey })
        .from(documentVersions)
        .where(eq(documentVersions.documentId, documentId));

      const keys = Array.from(new Set([doc.storageKey, ...versionRows.map((v) => v.storageKey)]));

      await tx.delete(documents).where(eq(documents.id, documentId));

      if (keys.length > 0) {
        await tx
          .insert(pendingFileDeletions)
          .values(keys.map((storageKey) => ({ storageKey })))
          .onConflictDoNothing();
      }

      return keys;
    });

    await this.auditService.record({
      userId,
      projectId: doc.projectId,
      action: 'document.delete.permanent',
      resourceType: 'document',
      resourceId: documentId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: { filesQueuedForCleanup: keysToDelete.length },
    });

    const cleanup = await this.flushPendingFileDeletions();
    return {
      deleted: true,
      permanent: true,
      pendingCleanupKeys: cleanup.remaining,
    };
  }

  async flushPendingFileDeletions(): Promise<{ deleted: number; remaining: number }> {
    const pending = await this.drizzleService.db.select().from(pendingFileDeletions);
    let deleted = 0;
    let remaining = 0;

    for (const item of pending) {
      try {
        await this.storage.deleteObject(item.storageKey);
        await this.drizzleService.db
          .delete(pendingFileDeletions)
          .where(eq(pendingFileDeletions.id, item.id));
        deleted++;
      } catch (err) {
        remaining++;
        const msg = err instanceof Error ? err.message : 'Unknown storage delete error';
        await this.drizzleService.db
          .update(pendingFileDeletions)
          .set({
            attempts: item.attempts + 1,
            lastError: msg.slice(0, 480),
          })
          .where(eq(pendingFileDeletions.id, item.id));
      }
    }

    return { deleted, remaining };
  }

  async assertDocumentAccess(
    documentId: string,
    userId: string,
    minimumProjectRole: ProjectRole,
    includeSoftDeleted = false,
  ): Promise<typeof documents.$inferSelect> {
    const whereCond = includeSoftDeleted
      ? eq(documents.id, documentId)
      : and(eq(documents.id, documentId), isNull(documents.deletedAt));

    const rows = await this.drizzleService.db
      .select()
      .from(documents)
      .where(whereCond)
      .limit(1);

    const doc = rows[0];
    if (!doc) {
      throw new NotFoundException({
        code: 'DOCUMENT_NOT_FOUND',
        message: 'Document not found',
      });
    }

    if (doc.scope === 'global' || !doc.projectId) {
      if (doc.userId !== userId) {
        throw new ForbiddenException({
          code: 'DOCUMENT_ACCESS_DENIED',
          message: 'You do not have access to this document',
        });
      }
      return doc;
    }

    await this.projectAccess.assertAccess(doc.projectId, userId, minimumProjectRole);
    return doc;
  }

  private async shouldRedactSecrets(userId: string): Promise<boolean> {
    const rows = await this.drizzleService.db
      .select({ privacySettings: userPreferences.privacySettings })
      .from(userPreferences)
      .where(eq(userPreferences.userId, userId))
      .limit(1);
    return rows[0]?.privacySettings.redactDetectedSecretsOnImport ?? true;
  }

  private async recordOrDeleteFailedUploadFile(storageKey: string): Promise<void> {
    try {
      await this.storage.deleteObject(storageKey);
    } catch {
      await this.drizzleService.db
        .insert(pendingFileDeletions)
        .values({ storageKey, lastError: 'Cleanup queued after failed upload transaction' })
        .onConflictDoNothing();
    }
  }

  private buildStorageKey(
    scope: DocumentScope,
    ownerOrProjectId: string,
    documentId: string,
    versionNum: number,
    safeFilename: string,
  ): string {
    return `${scope}/${ownerOrProjectId}/${documentId}/v${versionNum}-${randomUUID().slice(0, 8)}-${safeFilename}`;
  }

  private toSummaryDto(row: typeof documents.$inferSelect): DocumentSummaryDto {
    return {
      id: row.id,
      userId: row.userId,
      projectId: row.projectId ?? null,
      scope: row.scope as DocumentScope,
      docType: row.docType as DocumentType,
      filename: row.filename,
      mimeType: row.mimeType as AllowedDocumentMime,
      sizeBytes: row.sizeBytes,
      sha256: row.sha256,
      status: row.status as DocumentStatus,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private toVersionDto(row: typeof documentVersions.$inferSelect): DocumentVersionDto {
    return {
      id: row.id,
      documentId: row.documentId,
      versionNum: row.versionNum,
      mimeType: row.mimeType as AllowedDocumentMime,
      sizeBytes: row.sizeBytes,
      sha256: row.sha256,
      metadata: row.metadata,
      createdBy: row.createdBy,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
