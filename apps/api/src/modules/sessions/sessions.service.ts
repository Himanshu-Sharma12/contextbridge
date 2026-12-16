import { createHash } from 'node:crypto';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type {
  AiPlatformCapabilitiesDto,
  AiSessionDetailDto,
  AiSessionDto,
  ImportAiSessionPayload,
  TaskType,
} from '@contextbridge/shared-types';
import { AuditService } from '../../common/audit/audit.service';
import { DrizzleService } from '../../database/drizzle.service';
import {
  aiSessionSignals,
  aiSessionTurns,
  aiSessions,
  aiUsageEvents,
} from '../../database/schema';
import type { AuthRequestMeta } from '../auth/auth.service';
import { SecretScannerService } from '../documents/security/secret-scanner.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { TimelineService } from '../working-state/timeline.service';
import { PlatformAdapterRegistry } from './platform-adapter.registry';

@Injectable()
export class SessionsService {
  constructor(
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
    @Inject(ProjectAccessService) private readonly projectAccess: ProjectAccessService,
    @Inject(SecretScannerService) private readonly secretScanner: SecretScannerService,
    @Inject(PlatformAdapterRegistry) private readonly registry: PlatformAdapterRegistry,
    @Inject(AuditService) private readonly auditService: AuditService,
    @Inject(TimelineService) private readonly timeline: TimelineService,
  ) {}

  listPlatforms(): AiPlatformCapabilitiesDto[] {
    return this.registry.listCapabilities();
  }

  async importSession(
    userId: string,
    input: ImportAiSessionPayload,
    meta: AuthRequestMeta,
  ): Promise<AiSessionDetailDto> {
    if (input.projectId) {
      await this.projectAccess.assertAccess(input.projectId, userId, 'editor');
    }

    const sanitizedRaw = this.secretScanner.scanAndRedact(input.rawContent).sanitizedText;
    const normalized = this.registry.normalizeSession(
      input.platformId,
      sanitizedRaw,
      input.modelUsed,
    );

    const extractedSignals = this.extractSignalsFromTurns(normalized.turns);

    // Importing the same transcript twice must not create a second session (which would double
    // its signals and fake a "repeated pattern"). The content fingerprint is stored in the
    // existing external_session_ref column, so no schema change is needed.
    const contentRef = `sha256:${createHash('sha256')
      .update(`${input.platformId}\n${input.rawContent}`)
      .digest('hex')}`;

    const { sessionId: createdId, duplicate } = await this.drizzleService.db.transaction(
      async (tx) => {
        // Serialise concurrent imports of the same content for this user.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${userId}:${contentRef}`}))`);
        const [already] = await tx
          .select({ id: aiSessions.id })
          .from(aiSessions)
          .where(
            and(
              eq(aiSessions.userId, userId),
              eq(aiSessions.externalSessionRef, contentRef),
              input.projectId
                ? eq(aiSessions.projectId, input.projectId)
                : isNull(aiSessions.projectId),
            ),
          )
          .limit(1);
        if (already) return { sessionId: already.id, duplicate: true };

        const [sessionRow] = await tx
          .insert(aiSessions)
          .values({
            userId,
            projectId: input.projectId ?? null,
            externalSessionRef: contentRef,
            platformId: input.platformId,
            taskType: input.taskType,
            title: input.title,
            summary: normalized.summary,
            modelUsed: input.modelUsed ?? normalized.detectedModel,
            providerUsed: input.providerUsed ?? normalized.detectedProvider ?? input.platformId,
            status: 'completed',
            unresolvedIssues: input.unresolvedIssues ?? [],
            activeFiles: input.activeFiles ?? [],
            endedAt: new Date(),
          })
          .returning();

        if (normalized.turns.length > 0) {
          await tx.insert(aiSessionTurns).values(
            normalized.turns.map((t, idx) => ({
              sessionId: sessionRow!.id,
              turnIndex: idx,
              role: t.role,
              content: this.secretScanner.scanAndRedact(t.content).sanitizedText,
              acceptedOrRejected: t.acceptedOrRejected,
            })),
          );
        }

        if (extractedSignals.length > 0) {
          await tx.insert(aiSessionSignals).values(
            extractedSignals.map((sig) => ({
              sessionId: sessionRow!.id,
              userId,
              signalType: sig.signalType,
              excerpt: sig.excerpt,
              confidence: sig.confidence,
            })),
          );
        }

        await tx.insert(aiUsageEvents).values({
          userId,
          projectId: input.projectId ?? null,
          sessionId: sessionRow!.id,
          provider: input.providerUsed ?? normalized.detectedProvider ?? input.platformId,
          model: input.modelUsed ?? normalized.detectedModel ?? 'unknown',
          measurementSource: normalized.usageMetadata.measurementSource,
          inputTokens: normalized.usageMetadata.inputTokens,
          outputTokens: normalized.usageMetadata.outputTokens,
          cachedTokens: normalized.usageMetadata.cachedTokens,
          confidence: normalized.usageMetadata.measurementSource === 'imported_metadata' ? 0.95 : 0.6,
          recordOrigin: 'session_import',
          occurredAt: sessionRow!.startedAt,
        });

        return { sessionId: sessionRow!.id, duplicate: false };
      },
    );

    if (duplicate) {
      await this.auditService.record({
        userId,
        projectId: input.projectId ?? null,
        action: 'session.import.duplicate',
        resourceType: 'ai_session',
        resourceId: createdId,
        outcome: 'success',
        requestId: meta.requestId ?? null,
        ipAddress: meta.ipAddress ?? null,
        metadata: { platformId: input.platformId },
      });
      return this.getSession(createdId, userId);
    }

    await this.auditService.record({
      userId,
      projectId: input.projectId ?? null,
      action: 'session.import',
      resourceType: 'ai_session',
      resourceId: createdId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: {
        platformId: input.platformId,
        turnCount: normalized.turns.length,
        signalCount: extractedSignals.length,
      },
    });

    if (input.projectId) {
      await this.timeline.recordSafe({
        projectId: input.projectId,
        eventType: 'session_imported',
        summary: `AI session transcript imported: ${input.title} (${input.platformId}, ${normalized.turns.length} turns)`,
        origin: 'manual',
        actor: {
          provider: (input.providerUsed ?? normalized.detectedProvider ?? input.platformId).toLowerCase(),
          model: input.modelUsed ?? normalized.detectedModel ?? null,
          sessionId: createdId,
        },
        refType: 'ai_session',
        refId: createdId,
        ingestionKey: `session:${createdId}`,
        createdBy: userId,
      });
    }

    return this.getSession(createdId, userId);
  }

  async listSessions(userId: string, projectId?: string): Promise<AiSessionDto[]> {
    if (projectId) {
      await this.projectAccess.assertAccess(projectId, userId, 'viewer');
    }

    const rows = await this.drizzleService.db
      .select()
      .from(aiSessions)
      .where(
        projectId
          ? and(eq(aiSessions.userId, userId), eq(aiSessions.projectId, projectId))
          : eq(aiSessions.userId, userId),
      )
      .orderBy(desc(aiSessions.createdAt))
      .limit(40);

    return rows.map((r) => this.toSessionDto(r));
  }

  async getSession(sessionId: string, userId: string): Promise<AiSessionDetailDto> {
    const [row] = await this.drizzleService.db
      .select()
      .from(aiSessions)
      .where(and(eq(aiSessions.id, sessionId), eq(aiSessions.userId, userId)))
      .limit(1);

    if (!row) {
      throw new NotFoundException({ code: 'SESSION_NOT_FOUND', message: 'AI session not found' });
    }

    const [turns, signals] = await Promise.all([
      this.drizzleService.db
        .select()
        .from(aiSessionTurns)
        .where(eq(aiSessionTurns.sessionId, sessionId))
        .orderBy(aiSessionTurns.turnIndex),
      this.drizzleService.db
        .select()
        .from(aiSessionSignals)
        .where(eq(aiSessionSignals.sessionId, sessionId)),
    ]);

    return {
      ...this.toSessionDto(row),
      turns: turns.map((t) => ({
        id: t.id,
        turnIndex: t.turnIndex,
        role: t.role as AiSessionDetailDto['turns'][number]['role'],
        content: t.content,
        acceptedOrRejected:
          t.acceptedOrRejected as AiSessionDetailDto['turns'][number]['acceptedOrRejected'],
        createdAt: t.createdAt.toISOString(),
      })),
      signals: signals.map((s) => ({
        id: s.id,
        signalType: s.signalType,
        excerpt: s.excerpt,
        confidence: s.confidence,
        createdAt: s.createdAt.toISOString(),
      })),
    };
  }

  private extractSignalsFromTurns(
    turns: Array<{ role: string; content: string }>,
  ): Array<{ signalType: string; excerpt: string; confidence: number }> {
    const signals: Array<{ signalType: string; excerpt: string; confidence: number }> = [];
    const seen = new Set<string>();

    for (const turn of turns) {
      if (turn.role !== 'user') continue;
      for (const rawLine of turn.content.split(/\r?\n/)) {
        if (signals.length >= 10) break;
        const line = rawLine.replace(/^[-*•\d.)\s]+/, '').trim();
        if (line.length < 14) continue;

        const lower = line.toLowerCase();
        let signalType: string | null = null;
        if (/\b(always|never|prefer|avoid|must|instead of|please use|don't)\b/.test(lower)) {
          signalType = 'repeated_instruction';
        } else if (/\b(wrong|fix|no,|actually|don't do|correction)\b/.test(lower)) {
          signalType = 'correction';
        } else if (/\b(architecture|pattern|test|typescript|python|react|nest|sql)\b/.test(lower)) {
          signalType = 'coding_style';
        }

        if (!signalType) continue;
        const key = line.toLowerCase().slice(0, 80);
        if (seen.has(key)) continue;
        seen.add(key);

        signals.push({
          signalType,
          excerpt: line.slice(0, 480),
          confidence: 0.7,
        });
      }
    }

    return signals;
  }

  private toSessionDto(row: typeof aiSessions.$inferSelect): AiSessionDto {
    return {
      id: row.id,
      userId: row.userId,
      projectId: row.projectId,
      platformId: row.platformId,
      externalSessionRef: row.externalSessionRef,
      taskType: row.taskType as TaskType,
      title: row.title,
      summary: row.summary,
      modelUsed: row.modelUsed,
      providerUsed: row.providerUsed,
      status: row.status as AiSessionDto['status'],
      unresolvedIssues: row.unresolvedIssues,
      activeFiles: row.activeFiles,
      startedAt: row.startedAt.toISOString(),
      endedAt: row.endedAt ? row.endedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
