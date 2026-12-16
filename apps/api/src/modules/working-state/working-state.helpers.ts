import { createHash } from 'node:crypto';
import type {
  ActorDto,
  ActorInput,
  CaptureOrigin,
  ConflictDto,
  FileChangeDto,
  FileChangeType,
  TestResultDto,
  TimelineEventDto,
  WorkItemDto,
} from '@contextbridge/shared-types';
import type {
  handoffPackages,
  workingStateConflicts,
  workingStateEvents,
  workingStateFileChanges,
  workingStateItems,
  workingStateTestResults,
} from '../../database/schema';
import { redactSecretsInText } from '../documents/security/secret-scanner.service';

export const WORKING_TREE_ACTOR = 'working_tree';

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** JSON with deterministic key order, so equal data always hashes equally. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export function redact(text: string): string {
  return redactSecretsInText(text).sanitizedText;
}

export function redactOptional(text: string | null | undefined): string | null {
  return text === undefined || text === null ? null : redact(text);
}

export interface NormalizedActor {
  provider: string | null;
  model: string | null;
  sessionId: string | null;
}

export function normalizeActor(actor?: ActorInput | null): NormalizedActor {
  return {
    provider: actor?.provider?.trim().toLowerCase() || null,
    model: actor?.model?.trim() || null,
    sessionId: actor?.sessionId ?? null,
  };
}

/**
 * Stable identity of "who made a change", used to tell tools apart in conflict detection.
 * Two sessions of the same tool count as different actors; the working tree is its own actor.
 */
export function actorKeyOf(actor: NormalizedActor, workingTree = false): string {
  if (workingTree) return WORKING_TREE_ACTOR;
  return `${actor.provider ?? 'unknown'}:${actor.sessionId ?? actor.model ?? '-'}`.slice(0, 220);
}

type ActorColumns = {
  actorProvider: string | null;
  actorModel: string | null;
  actorSessionId: string | null;
};

export function toActorDto(row: ActorColumns): ActorDto {
  return {
    provider: row.actorProvider,
    model: row.actorModel,
    sessionId: row.actorSessionId,
  };
}

export function actorColumns(actor: NormalizedActor): ActorColumns {
  return { actorProvider: actor.provider, actorModel: actor.model, actorSessionId: actor.sessionId };
}

export function asOrigin(value: string): CaptureOrigin {
  return value === 'automatic' || value === 'inferred' ? value : 'manual';
}

/**
 * Derives the idempotency key for one ingested record.
 *  - explicit key from the caller:   `<key>:<section>:<index>`
 *  - automatic capture without key:  content fingerprint (+ timestamp, so a genuine re-run later
 *    is not mistaken for a duplicate)
 *  - manual entry without key:       no deduplication (a person clicked the button)
 */
export function deriveIngestionKey(args: {
  baseKey: string | undefined;
  origin: CaptureOrigin;
  section: string;
  index: number;
  content: unknown;
  actor: NormalizedActor;
  occurredAt: string | undefined;
}): string | null {
  if (args.baseKey) return `${args.baseKey}:${args.section}:${args.index}`.slice(0, 160);
  if (args.origin !== 'automatic') return null;
  const stamp = args.occurredAt ?? new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString();
  return `fp:${sha256(canonicalJson({ s: args.section, c: args.content, a: args.actor, t: stamp })).slice(0, 48)}`;
}

// ---------------------------------------------------------------------------------------------
// Row -> DTO mappers
// ---------------------------------------------------------------------------------------------

export function toWorkItemDto(row: typeof workingStateItems.$inferSelect): WorkItemDto {
  return {
    id: row.id,
    projectId: row.projectId,
    taskId: row.taskId,
    parentItemId: row.parentItemId,
    kind: row.kind as WorkItemDto['kind'],
    title: row.title,
    detail: row.detail,
    status: row.status as WorkItemDto['status'],
    origin: asOrigin(row.origin),
    actor: toActorDto(row),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
  };
}

export function toTestResultDto(row: typeof workingStateTestResults.$inferSelect): TestResultDto {
  return {
    id: row.id,
    projectId: row.projectId,
    taskId: row.taskId,
    command: row.command,
    outcome: row.outcome as TestResultDto['outcome'],
    total: row.total,
    passed: row.passed,
    failed: row.failed,
    durationMs: row.durationMs,
    summary: row.summary,
    commitSha: row.commitSha,
    origin: asOrigin(row.origin),
    actor: toActorDto(row),
    recordedAt: row.recordedAt.toISOString(),
  };
}

export function toFileChangeDto(row: typeof workingStateFileChanges.$inferSelect): FileChangeDto {
  return {
    id: row.id,
    projectId: row.projectId,
    taskId: row.taskId,
    path: row.path,
    changeType: row.changeType as FileChangeType,
    contentHash: row.contentHash,
    baseHash: row.baseHash,
    origin: asOrigin(row.origin),
    actor: toActorDto(row),
    occurredAt: row.occurredAt.toISOString(),
  };
}

export function toTimelineEventDto(row: typeof workingStateEvents.$inferSelect): TimelineEventDto {
  return {
    id: row.id,
    projectId: row.projectId,
    taskId: row.taskId,
    eventType: row.eventType as TimelineEventDto['eventType'],
    summary: row.summary,
    origin: asOrigin(row.origin),
    actor: toActorDto(row),
    refType: row.refType,
    refId: row.refId,
    payload: row.payload,
    occurredAt: row.occurredAt.toISOString(),
  };
}

export function toConflictDto(row: typeof workingStateConflicts.$inferSelect): ConflictDto {
  return {
    id: row.id,
    projectId: row.projectId,
    filePath: row.filePath,
    kind: row.kind as ConflictDto['kind'],
    severity: row.severity as ConflictDto['severity'],
    status: row.status as ConflictDto['status'],
    summary: row.summary,
    involved: row.involved,
    detectedAt: row.detectedAt.toISOString(),
    resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
    resolutionNote: row.resolutionNote,
  };
}

export type HandoffPackageRow = typeof handoffPackages.$inferSelect;
