import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, desc, eq, lt, ne, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type {
  DocumentJobStatus,
  DocumentJobType,
  DocumentProcessingJobDto,
} from '@contextbridge/shared-types';
import { DrizzleService } from '../../database/drizzle.service';
import { documentProcessingJobs } from '../../database/schema';
import { SecretScannerService } from './security/secret-scanner.service';

@Injectable()
export class DocumentJobsService {
  public readonly workerId = `api-worker-${randomUUID().slice(0, 8)}`;

  constructor(
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
    @Inject(SecretScannerService) private readonly secretScanner: SecretScannerService,
  ) {}

  async enqueueJob(params: {
    documentId: string;
    documentVersionId: string;
    jobType: DocumentJobType;
    maxAttempts?: number;
  }): Promise<DocumentProcessingJobDto> {
    try {
      const [job] = await this.drizzleService.db
        .insert(documentProcessingJobs)
        .values({
          documentId: params.documentId,
          documentVersionId: params.documentVersionId,
          jobType: params.jobType,
          status: 'queued',
          attempts: 0,
          maxAttempts: params.maxAttempts ?? 3,
        })
        .returning();

      if (!job) {
        throw new Error('Failed to create document processing job');
      }

      return this.toJobDto(job);
    } catch (err) {
      if (this.isUniqueViolation(err)) {
        throw new ConflictException({
          code: 'DUPLICATE_PROCESSING_JOB',
          message: 'An active processing job already exists for this document version and job type',
        });
      }
      throw err;
    }
  }

  async claimNextJob(workerId: string = this.workerId): Promise<DocumentProcessingJobDto | null> {
    const result = await this.drizzleService.db.execute<
      typeof documentProcessingJobs.$inferSelect
    >(sql`
      UPDATE document_processing_jobs
      SET
        status = 'running',
        attempts = attempts + 1,
        worker_id = ${workerId},
        started_at = COALESCE(started_at, now()),
        heartbeat_at = now(),
        updated_at = now()
      WHERE id = (
        SELECT id
        FROM document_processing_jobs
        WHERE status = 'queued'
        ORDER BY created_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      RETURNING *
    `);

    const row = result.rows[0];
    return row ? this.mapRawJobRow(row as unknown as Record<string, unknown>) : null;
  }

  async claimJobById(
    jobId: string,
    workerId: string = this.workerId,
  ): Promise<DocumentProcessingJobDto | null> {
    const [claimed] = await this.drizzleService.db
      .update(documentProcessingJobs)
      .set({
        status: 'running',
        attempts: sql`${documentProcessingJobs.attempts} + 1`,
        workerId,
        startedAt: sql`COALESCE(${documentProcessingJobs.startedAt}, now())`,
        heartbeatAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(documentProcessingJobs.id, jobId),
          eq(documentProcessingJobs.status, 'queued'),
        ),
      )
      .returning();

    return claimed ? this.toJobDto(claimed) : null;
  }

  async heartbeatJob(jobId: string, workerId: string = this.workerId): Promise<boolean> {
    const [updated] = await this.drizzleService.db
      .update(documentProcessingJobs)
      .set({ heartbeatAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(documentProcessingJobs.id, jobId),
          eq(documentProcessingJobs.status, 'running'),
          eq(documentProcessingJobs.workerId, workerId),
        ),
      )
      .returning({ id: documentProcessingJobs.id });

    return Boolean(updated);
  }

  async completeJob(jobId: string, workerId: string = this.workerId): Promise<DocumentProcessingJobDto> {
    const [updated] = await this.drizzleService.db
      .update(documentProcessingJobs)
      .set({
        status: 'completed',
        errorMessage: null,
        finishedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(documentProcessingJobs.id, jobId),
          eq(documentProcessingJobs.status, 'running'),
          eq(documentProcessingJobs.workerId, workerId),
        ),
      )
      .returning();

    if (!updated) {
      throw new ConflictException({
        code: 'JOB_CLAIM_LOST',
        message: 'Cannot complete job because it is not currently running under this worker',
      });
    }

    return this.toJobDto(updated);
  }

  async failJob(
    jobId: string,
    rawError: string,
    workerId: string = this.workerId,
  ): Promise<DocumentProcessingJobDto> {
    const sanitizedError = this.secretScanner.scanAndRedact(rawError).sanitizedText.slice(0, 950);

    const [updated] = await this.drizzleService.db
      .update(documentProcessingJobs)
      .set({
        status: 'failed',
        errorMessage: sanitizedError,
        finishedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(documentProcessingJobs.id, jobId),
          eq(documentProcessingJobs.status, 'running'),
          eq(documentProcessingJobs.workerId, workerId),
        ),
      )
      .returning();

    if (!updated) {
      throw new ConflictException({
        code: 'JOB_CLAIM_LOST',
        message: 'Cannot fail job because it is not currently running under this worker',
      });
    }

    return this.toJobDto(updated);
  }

  async retryFailedJob(jobId: string, documentId: string): Promise<DocumentProcessingJobDto> {
    const updated = await this.drizzleService.db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(documentProcessingJobs)
        .where(
          and(
            eq(documentProcessingJobs.id, jobId),
            eq(documentProcessingJobs.documentId, documentId),
          ),
        )
        .for('update')
        .limit(1);

      const job = rows[0];
      if (!job) {
        throw new NotFoundException({
          code: 'DOCUMENT_JOB_NOT_FOUND',
          message: 'Document processing job not found',
        });
      }

      if (job.status !== 'failed') {
        throw new ConflictException({
          code: 'JOB_NOT_RETRYABLE',
          message: `Only 'failed' jobs can be retried (current status: '${job.status}')`,
        });
      }

      if (job.attempts >= job.maxAttempts) {
        throw new ConflictException({
          code: 'JOB_MAX_ATTEMPTS_REACHED',
          message: `Job has reached its maximum retry limit (${job.maxAttempts})`,
        });
      }

      try {
        const [requeued] = await tx
          .update(documentProcessingJobs)
          .set({
            status: 'queued',
            workerId: null,
            heartbeatAt: null,
            errorMessage: null,
            finishedAt: null,
            updatedAt: new Date(),
          })
          .where(eq(documentProcessingJobs.id, job.id))
          .returning();

        return requeued;
      } catch (err) {
        if (this.isUniqueViolation(err)) {
          throw new ConflictException({
            code: 'DUPLICATE_PROCESSING_JOB',
            message: 'Another active job already exists for this document version',
          });
        }
        throw err;
      }
    });

    if (!updated) {
      throw new NotFoundException({
        code: 'DOCUMENT_JOB_NOT_FOUND',
        message: 'Document processing job not found',
      });
    }

    return this.toJobDto(updated);
  }

  /**
   * Recovers jobs left in 'running' state by dead workers whose heartbeat expired,
   * without terminating jobs actively heartbeating under the current worker.
   */
  async recoverStaleJobs(staleBefore: Date, currentWorkerId: string = this.workerId): Promise<{
    requeued: number;
    failed: number;
  }> {
    const staleRows = await this.drizzleService.db
      .select()
      .from(documentProcessingJobs)
      .where(
        and(
          eq(documentProcessingJobs.status, 'running'),
          ne(documentProcessingJobs.workerId, currentWorkerId),
          lt(documentProcessingJobs.heartbeatAt, staleBefore),
        ),
      );

    let requeued = 0;
    let failed = 0;

    for (const job of staleRows) {
      if (job.attempts < job.maxAttempts) {
        try {
          const [res] = await this.drizzleService.db
            .update(documentProcessingJobs)
            .set({
              status: 'queued',
              workerId: null,
              heartbeatAt: null,
              errorMessage: 'Recovered after previous worker interruption; re-queued',
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(documentProcessingJobs.id, job.id),
                eq(documentProcessingJobs.status, 'running'),
                eq(documentProcessingJobs.workerId, job.workerId ?? ''),
              ),
            )
            .returning({ id: documentProcessingJobs.id });
          if (res) requeued++;
        } catch (err) {
          if (!this.isUniqueViolation(err)) {
            throw err;
          }
        }
      } else {
        const [res] = await this.drizzleService.db
          .update(documentProcessingJobs)
          .set({
            status: 'failed',
            errorMessage: 'INTERRUPTED_BY_RESTART: Maximum retry attempts reached',
            finishedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(documentProcessingJobs.id, job.id),
              eq(documentProcessingJobs.status, 'running'),
              eq(documentProcessingJobs.workerId, job.workerId ?? ''),
            ),
          )
          .returning({ id: documentProcessingJobs.id });
        if (res) failed++;
      }
    }

    return { requeued, failed };
  }

  async listJobsForDocument(documentId: string): Promise<DocumentProcessingJobDto[]> {
    const rows = await this.drizzleService.db
      .select()
      .from(documentProcessingJobs)
      .where(eq(documentProcessingJobs.documentId, documentId))
      .orderBy(desc(documentProcessingJobs.createdAt));

    return rows.map((row) => this.toJobDto(row));
  }

  toJobDto(row: typeof documentProcessingJobs.$inferSelect): DocumentProcessingJobDto {
    return {
      id: row.id,
      documentId: row.documentId,
      documentVersionId: row.documentVersionId,
      jobType: row.jobType as DocumentJobType,
      status: row.status as DocumentJobStatus,
      attempts: row.attempts,
      maxAttempts: row.maxAttempts,
      errorMessage: row.errorMessage ?? null,
      startedAt: row.startedAt ? row.startedAt.toISOString() : null,
      finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private mapRawJobRow(raw: Record<string, unknown>): DocumentProcessingJobDto {
    const toIso = (val: unknown): string | null => {
      if (!val) return null;
      return val instanceof Date ? val.toISOString() : new Date(String(val)).toISOString();
    };

    return {
      id: String(raw.id),
      documentId: String(raw.document_id),
      documentVersionId: String(raw.document_version_id),
      jobType: String(raw.job_type) as DocumentJobType,
      status: String(raw.status) as DocumentJobStatus,
      attempts: Number(raw.attempts),
      maxAttempts: Number(raw.max_attempts),
      errorMessage: raw.error_message ? String(raw.error_message) : null,
      startedAt: toIso(raw.started_at),
      finishedAt: toIso(raw.finished_at),
      createdAt: toIso(raw.created_at)!,
      updatedAt: toIso(raw.updated_at)!,
    };
  }

  private isUniqueViolation(err: unknown): boolean {
    return (
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code?: string }).code === '23505'
    );
  }
}
