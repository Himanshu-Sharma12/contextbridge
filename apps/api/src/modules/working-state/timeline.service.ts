import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, lt } from 'drizzle-orm';
import type { Logger } from 'pino';
import type {
  CaptureOrigin,
  TimelineEventType,
  TimelinePageDto,
  TimelineQuery,
} from '@contextbridge/shared-types';
import { APP_LOGGER } from '../../config/tokens';
import { DrizzleService } from '../../database/drizzle.service';
import { workingStateEvents } from '../../database/schema';
import { type NormalizedActor, actorColumns, redact, toTimelineEventDto } from './working-state.helpers';

/** Anything with the query-builder methods we need: the database or an open transaction. */
export type DbExecutor = Pick<DrizzleService['db'], 'insert' | 'select' | 'update' | 'delete'>;

export interface RecordEventInput {
  projectId: string;
  taskId?: string | null;
  eventType: TimelineEventType;
  summary: string;
  origin: CaptureOrigin;
  actor?: NormalizedActor;
  refType?: string;
  refId?: string | null;
  payload?: Record<string, unknown>;
  /** When set, recording the same key twice is a no-op (duplicate-ingestion prevention). */
  ingestionKey?: string | null;
  occurredAt?: Date;
  createdBy?: string | null;
}

@Injectable()
export class TimelineService {
  constructor(
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
    @Inject(APP_LOGGER) private readonly logger: Logger,
  ) {}

  /** Returns `inserted: false` when the ingestion key already exists. */
  async record(
    input: RecordEventInput,
    executor: DbExecutor = this.drizzleService.db,
  ): Promise<{ inserted: boolean; id: string | null }> {
    const actor = input.actor ?? { provider: null, model: null, sessionId: null };
    const base = executor.insert(workingStateEvents).values({
      projectId: input.projectId,
      taskId: input.taskId ?? null,
      eventType: input.eventType,
      summary: redact(input.summary).slice(0, 500),
      origin: input.origin,
      ...actorColumns(actor),
      refType: input.refType ?? null,
      refId: input.refId ?? null,
      payload: input.payload ?? {},
      ingestionKey: input.ingestionKey ?? null,
      occurredAt: input.occurredAt ?? new Date(),
      createdBy: input.createdBy ?? null,
    });

    const rows = input.ingestionKey
      ? await base
          .onConflictDoNothing({ target: [workingStateEvents.projectId, workingStateEvents.ingestionKey] })
          .returning({ id: workingStateEvents.id })
      : await base.returning({ id: workingStateEvents.id });
    const id = rows[0]?.id ?? null;
    return { inserted: id !== null, id };
  }

  /** Timeline writes from existing flows must never break the primary operation. */
  async recordSafe(input: RecordEventInput): Promise<void> {
    try {
      await this.record(input);
    } catch (err) {
      this.logger.warn(
        { eventType: input.eventType, err: err instanceof Error ? err.message : 'unknown' },
        'Failed to record timeline event',
      );
    }
  }

  async findByIngestionKey(
    projectId: string,
    ingestionKey: string,
    executor: DbExecutor = this.drizzleService.db,
  ) {
    const [row] = await executor
      .select()
      .from(workingStateEvents)
      .where(and(eq(workingStateEvents.projectId, projectId), eq(workingStateEvents.ingestionKey, ingestionKey)))
      .limit(1);
    return row ?? null;
  }

  async list(projectId: string, query: TimelineQuery): Promise<TimelinePageDto> {
    const conditions = [eq(workingStateEvents.projectId, projectId)];
    if (query.taskId) conditions.push(eq(workingStateEvents.taskId, query.taskId));
    if (query.provider) conditions.push(eq(workingStateEvents.actorProvider, query.provider.toLowerCase()));
    if (query.type) conditions.push(eq(workingStateEvents.eventType, query.type));
    if (query.before) conditions.push(lt(workingStateEvents.occurredAt, new Date(query.before)));

    const rows = await this.drizzleService.db
      .select()
      .from(workingStateEvents)
      .where(and(...conditions))
      .orderBy(desc(workingStateEvents.occurredAt), desc(workingStateEvents.createdAt))
      .limit(query.limit + 1);

    const page = rows.slice(0, query.limit);
    const hasMore = rows.length > query.limit;
    return {
      items: page.map(toTimelineEventDto),
      nextBefore: hasMore ? (page[page.length - 1]?.occurredAt.toISOString() ?? null) : null,
    };
  }
}
