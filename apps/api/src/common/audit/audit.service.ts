import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Logger } from 'pino';
import { APP_LOGGER } from '../../config/tokens';
import { DrizzleService } from '../../database/drizzle.service';
import { auditLogs } from '../../database/schema';

export interface AuditLogInput {
  userId?: string | null;
  projectId?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  outcome: 'success' | 'failure' | 'denied';
  ipAddress?: string | null;
  requestId?: string | null;
  metadata?: Record<string, unknown>;
}

@Injectable()
export class AuditService {
  constructor(
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
    @Inject(APP_LOGGER) private readonly logger: Logger,
  ) {}

  async record(input: AuditLogInput): Promise<void> {
    const ipHash = input.ipAddress
      ? createHash('sha256').update(input.ipAddress).digest('hex').slice(0, 32)
      : null;

    try {
      await this.drizzleService.db.insert(auditLogs).values({
        userId: input.userId ?? null,
        projectId: input.projectId ?? null,
        action: input.action,
        resourceType: input.resourceType,
        resourceId: input.resourceId ?? null,
        outcome: input.outcome,
        ipHash,
        requestId: input.requestId ?? null,
        metadata: input.metadata ?? {},
      });
    } catch (err) {
      this.logger.error(
        {
          action: input.action,
          errMessage: err instanceof Error ? err.message : 'Unknown audit error',
        },
        'Failed to write audit log',
      );
    }
  }
}
