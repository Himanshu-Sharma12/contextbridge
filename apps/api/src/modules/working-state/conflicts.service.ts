import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type {
  ConflictDto,
  ConflictKind,
  ConflictSeverity,
  ConflictStatus,
  ResolveConflictPayload,
} from '@contextbridge/shared-types';
import { DrizzleService } from '../../database/drizzle.service';
import { workingStateConflicts, workingStateFileChanges } from '../../database/schema';
import { type DbExecutor, TimelineService } from './timeline.service';
import { WORKING_TREE_ACTOR, asOrigin, redact, toActorDto, toConflictDto } from './working-state.helpers';

type ChangeRow = typeof workingStateFileChanges.$inferSelect;

export interface ChangeLike {
  actorKey: string;
  actorLabel: string;
  changeType: string;
  contentHash: string | null;
  baseHash: string | null;
  occurredAt: Date;
}

export interface PairVerdict {
  kind: ConflictKind;
  severity: ConflictSeverity;
  summary: string;
}

const CONCURRENT_WINDOW_MS = 24 * 3_600_000;

/**
 * Decides whether two consecutive changes to the SAME file by DIFFERENT actors conflict.
 * Pure function: no database, no side effects. It only classifies; it never merges or resolves.
 *
 *  confirmed = hashes prove the second actor did not build on the first one's result
 *  potential = we cannot prove it (missing hashes), but two tools touched the same file
 */
export function classifyPair(prev: ChangeLike, next: ChangeLike, path: string): PairVerdict | null {
  const prevTree = prev.actorKey === WORKING_TREE_ACTOR;
  const nextTree = next.actorKey === WORKING_TREE_ACTOR;

  if (nextTree) {
    // The file on disk now differs from what a tool reported it wrote: someone/something else edited it.
    if (!prevTree && prev.contentHash && next.contentHash && prev.contentHash !== next.contentHash) {
      return {
        kind: 'external_modification',
        severity: 'potential',
        summary: `${path} on disk differs from what ${prev.actorLabel} reported writing; it was modified outside that tool.`,
      };
    }
    return null;
  }

  if (prevTree) {
    if (next.baseHash && prev.contentHash && next.baseHash !== prev.contentHash) {
      return {
        kind: 'stale_base',
        severity: 'confirmed',
        summary: `${next.actorLabel} edited ${path} starting from a version that differs from the file on disk.`,
      };
    }
    return null;
  }

  // Two different tools / sessions.
  // Byte-identical results are never a conflict, whatever each tool started from.
  if (prev.contentHash && next.contentHash && prev.contentHash === next.contentHash) return null;

  const prevDeleted = prev.changeType === 'deleted';
  const nextDeleted = next.changeType === 'deleted';
  if (prevDeleted && nextDeleted) return null;
  if (prevDeleted !== nextDeleted) {
    return {
      kind: 'concurrent_tools',
      severity: 'potential',
      summary: `${prev.actorLabel} and ${next.actorLabel} disagree on ${path}: one deleted it while the other modified it.`,
    };
  }

  if (next.baseHash && prev.contentHash) {
    if (next.baseHash === prev.contentHash) return null; // sequential: B built on A's result
    if (prev.baseHash && next.baseHash === prev.baseHash) {
      return {
        kind: 'divergent_edits',
        severity: 'confirmed',
        summary: `${prev.actorLabel} and ${next.actorLabel} both edited ${path} from the same starting version, and their results differ.`,
      };
    }
    return {
      kind: 'stale_base',
      severity: 'confirmed',
      summary: `${next.actorLabel} edited ${path} from a version that is neither the original nor ${prev.actorLabel}'s result.`,
    };
  }

  if (prev.baseHash && next.baseHash && prev.baseHash === next.baseHash) {
    if (prev.contentHash && next.contentHash && prev.contentHash === next.contentHash) return null; // identical edits
    return {
      kind: 'concurrent_tools',
      severity: 'potential',
      summary: `${prev.actorLabel} and ${next.actorLabel} both edited ${path} from the same starting version; results could not be compared.`,
    };
  }

  if (next.occurredAt.getTime() - prev.occurredAt.getTime() > CONCURRENT_WINDOW_MS) return null;
  return {
    kind: 'concurrent_tools',
    severity: 'potential',
    summary: `${prev.actorLabel} and ${next.actorLabel} both changed ${path}; no content hashes were reported, so it is unclear whether the second built on the first.`,
  };
}

function labelOf(row: ChangeRow): string {
  if (row.actorKey === WORKING_TREE_ACTOR) return 'the working tree';
  const parts = [row.actorProvider ?? 'an unidentified tool', row.actorModel].filter(Boolean);
  return parts.join(' / ');
}

function toChangeLike(row: ChangeRow): ChangeLike {
  return {
    actorKey: row.actorKey,
    actorLabel: labelOf(row),
    changeType: row.changeType,
    contentHash: row.contentHash,
    baseHash: row.baseHash,
    occurredAt: row.occurredAt,
  };
}

@Injectable()
export class ConflictsService {
  constructor(
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
    @Inject(TimelineService) private readonly timeline: TimelineService,
  ) {}

  /** Inspects the change history of the given files and records any NEW conflicts as `open`. */
  async detectForPaths(
    projectId: string,
    paths: string[],
    executor: DbExecutor = this.drizzleService.db,
  ): Promise<ConflictDto[]> {
    const created: ConflictDto[] = [];

    for (const path of [...new Set(paths)]) {
      const history = await executor
        .select()
        .from(workingStateFileChanges)
        .where(and(eq(workingStateFileChanges.projectId, projectId), eq(workingStateFileChanges.path, path)))
        .orderBy(desc(workingStateFileChanges.occurredAt), desc(workingStateFileChanges.createdAt))
        .limit(50);
      const rows = history.reverse(); // oldest -> newest
      if (rows.length < 2) continue;

      const addressed = await executor
        .select({ resolvedAt: workingStateConflicts.resolvedAt })
        .from(workingStateConflicts)
        .where(
          and(
            eq(workingStateConflicts.projectId, projectId),
            eq(workingStateConflicts.filePath, path),
            inArray(workingStateConflicts.status, ['resolved', 'dismissed']),
          ),
        );
      const latestAddressedAt = addressed.reduce<number>(
        (max, r) => Math.max(max, r.resolvedAt?.getTime() ?? 0),
        0,
      );

      for (let i = 1; i < rows.length; i++) {
        const prev = rows[i - 1] as ChangeRow;
        const next = rows[i] as ChangeRow;
        if (prev.actorKey === next.actorKey) continue;
        if (next.occurredAt.getTime() <= latestAddressedAt) continue; // a person already handled this

        const verdict = classifyPair(toChangeLike(prev), toChangeLike(next), path);
        if (!verdict) continue;

        const dto = await this.createIfNew(projectId, path, verdict, [prev, next], executor);
        if (dto) created.push(dto);
      }
    }
    return created;
  }

  private async createIfNew(
    projectId: string,
    path: string,
    verdict: PairVerdict,
    involvedRows: ChangeRow[],
    executor: DbExecutor,
  ): Promise<ConflictDto | null> {
    const existing = await executor
      .select({ id: workingStateConflicts.id })
      .from(workingStateConflicts)
      .where(
        and(
          eq(workingStateConflicts.projectId, projectId),
          eq(workingStateConflicts.filePath, path),
          eq(workingStateConflicts.kind, verdict.kind),
          inArray(workingStateConflicts.status, ['open', 'acknowledged']),
        ),
      )
      .limit(1);
    if (existing.length > 0) return null;

    let row: typeof workingStateConflicts.$inferSelect | undefined;
    try {
      [row] = await executor
        .insert(workingStateConflicts)
        .values({
          projectId,
          filePath: path,
          kind: verdict.kind,
          severity: verdict.severity,
          status: 'open',
          summary: redact(verdict.summary).slice(0, 500),
          involved: involvedRows.map((r) => ({
            actor: toActorDto(r),
            origin: asOrigin(r.origin),
            occurredAt: r.occurredAt.toISOString(),
            contentHash: r.contentHash,
            baseHash: r.baseHash,
          })),
        })
        .returning();
    } catch (err) {
      if ((err as { code?: string }).code === '23505') return null; // lost a race to an identical insert
      throw err;
    }
    if (!row) return null;

    await this.timeline.record(
      {
        projectId,
        eventType: 'conflict_detected',
        summary: `Conflict (${verdict.severity}): ${verdict.summary}`,
        origin: 'inferred',
        refType: 'conflict',
        refId: row.id,
        payload: { kind: verdict.kind, severity: verdict.severity, filePath: path },
        ingestionKey: `conflict:${row.id}`,
      },
      executor,
    );
    return toConflictDto(row);
  }

  async list(projectId: string, statuses: ConflictStatus[] = ['open', 'acknowledged']): Promise<ConflictDto[]> {
    const rows = await this.drizzleService.db
      .select()
      .from(workingStateConflicts)
      .where(and(eq(workingStateConflicts.projectId, projectId), inArray(workingStateConflicts.status, statuses)))
      .orderBy(asc(workingStateConflicts.detectedAt));
    return rows.map(toConflictDto);
  }

  /** The only way a conflict leaves `open`: an explicit action by a person. */
  async setStatus(
    projectId: string,
    conflictId: string,
    userId: string,
    input: ResolveConflictPayload,
  ): Promise<ConflictDto> {
    const [existing] = await this.drizzleService.db
      .select()
      .from(workingStateConflicts)
      .where(and(eq(workingStateConflicts.id, conflictId), eq(workingStateConflicts.projectId, projectId)))
      .limit(1);
    if (!existing) {
      throw new NotFoundException({ code: 'CONFLICT_NOT_FOUND', message: 'Conflict not found' });
    }

    const terminal = input.status === 'resolved' || input.status === 'dismissed';
    const [updated] = await this.drizzleService.db
      .update(workingStateConflicts)
      .set({
        status: input.status,
        resolvedBy: terminal ? userId : null,
        resolvedAt: terminal ? new Date() : null,
        resolutionNote: input.note ? redact(input.note) : existing.resolutionNote,
      })
      .where(eq(workingStateConflicts.id, conflictId))
      .returning();

    await this.timeline.record({
      projectId,
      eventType: 'conflict_updated',
      summary: `Conflict on ${existing.filePath} marked ${input.status}${input.note ? `: ${input.note}` : ''}`,
      origin: 'manual',
      refType: 'conflict',
      refId: conflictId,
      createdBy: userId,
    });
    return toConflictDto(updated as typeof workingStateConflicts.$inferSelect);
  }
}
