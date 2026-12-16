import { z } from 'zod';
import type { AiHandoffProvider, TaskDto } from './handoffs-and-outcomes';

// ---------------------------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------------------------

/**
 * How a piece of information got into ContextBridge. This is shown everywhere a handoff or the
 * working state is displayed, so nobody mistakes a guess for a recorded fact:
 *  - automatic: captured by a tool or read from the repository (ContextBridge did not guess)
 *  - manual:    typed or confirmed by a person
 *  - inferred:  derived by ContextBridge heuristics; verify before relying on it
 */
export const CaptureOriginSchema = z.enum(['automatic', 'manual', 'inferred']);
export type CaptureOrigin = z.infer<typeof CaptureOriginSchema>;

export const WorkItemKindSchema = z.enum(['subtask', 'blocker', 'issue', 'note', 'decision']);
export type WorkItemKind = z.infer<typeof WorkItemKindSchema>;

export const WorkItemStatusSchema = z.enum([
  'pending',
  'in_progress',
  'completed',
  'blocked',
  'dropped',
]);
export type WorkItemStatus = z.infer<typeof WorkItemStatusSchema>;

export const TestOutcomeSchema = z.enum(['passed', 'failed', 'error', 'skipped']);
export type TestOutcome = z.infer<typeof TestOutcomeSchema>;

export const FileChangeTypeSchema = z.enum(['added', 'modified', 'deleted', 'renamed']);
export type FileChangeType = z.infer<typeof FileChangeTypeSchema>;

export const WorkingTaskStatusSchema = z.enum([
  'open',
  'in_progress',
  'blocked',
  'completed',
  'failed',
]);
export type WorkingTaskStatus = z.infer<typeof WorkingTaskStatusSchema>;

export const TimelineEventTypeSchema = z.enum([
  'state_updated',
  'task_created',
  'task_status',
  'work_item',
  'file_change',
  'test_result',
  'repo_refresh',
  'repo_head_changed',
  'session_imported',
  'handoff_prepared',
  'handoff_delivered',
  'handoff_dispatched',
  'task_handoff',
  'outcome_recorded',
  'conflict_detected',
  'conflict_updated',
  'workflow_saved',
  'workflow_node_updated',
  'workflow_exported',
]);
export type TimelineEventType = z.infer<typeof TimelineEventTypeSchema>;

export const ConflictKindSchema = z.enum([
  'divergent_edits',
  'stale_base',
  'concurrent_tools',
  'external_modification',
]);
export type ConflictKind = z.infer<typeof ConflictKindSchema>;

export const ConflictSeveritySchema = z.enum(['confirmed', 'potential']);
export type ConflictSeverity = z.infer<typeof ConflictSeveritySchema>;

export const ConflictStatusSchema = z.enum(['open', 'acknowledged', 'resolved', 'dismissed']);
export type ConflictStatus = z.infer<typeof ConflictStatusSchema>;

export const HandoffDestinationSchema = z.enum([
  'claude_code',
  'codex',
  'gemini',
  'antigravity',
  'ollama_local',
  'generic_markdown',
]);
export type HandoffDestination = z.infer<typeof HandoffDestinationSchema>;

export const HandoffPackageStatusSchema = z.enum([
  'prepared',
  'delivered_manually',
  'dispatched',
  'superseded',
]);
export type HandoffPackageStatus = z.infer<typeof HandoffPackageStatusSchema>;

// ---------------------------------------------------------------------------------------------
// Write payloads
// ---------------------------------------------------------------------------------------------

/** Who produced a piece of information. All fields optional: provider-independent by design. */
export const ActorSchema = z.object({
  provider: z.string().trim().min(1).max(64).optional(),
  model: z.string().trim().min(1).max(128).optional(),
  sessionId: z.string().uuid().optional(),
});
export type ActorInput = z.infer<typeof ActorSchema>;

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/i, 'Expected a 64-character hex SHA-256');
const IngestionKeySchema = z.string().trim().min(8).max(120);

export const UpdateWorkingStateSchema = z
  .object({
    currentPhase: z.string().trim().max(120).nullable().optional(),
    summary: z.string().trim().max(4000).nullable().optional(),
    nextAction: z.string().trim().max(500).nullable().optional(),
    activeTaskId: z.string().uuid().nullable().optional(),
    /** Optimistic concurrency: the update is refused (409) if the state moved on in the meantime. */
    expectedVersion: z.coerce.number().int().min(1).optional(),
  })
  .refine(
    (v) =>
      v.currentPhase !== undefined ||
      v.summary !== undefined ||
      v.nextAction !== undefined ||
      v.activeTaskId !== undefined,
    'Provide at least one field to update',
  );
export type UpdateWorkingStatePayload = z.infer<typeof UpdateWorkingStateSchema>;

export const CreateWorkingTaskSchema = z.object({
  title: z.string().trim().min(3).max(200),
  objective: z.string().trim().min(3).max(4000),
  setActive: z.boolean().default(true),
});
export type CreateWorkingTaskPayload = z.infer<typeof CreateWorkingTaskSchema>;

export const UpdateWorkingTaskSchema = z.object({
  status: WorkingTaskStatusSchema,
  note: z.string().trim().max(1000).optional(),
});
export type UpdateWorkingTaskPayload = z.infer<typeof UpdateWorkingTaskSchema>;

export const WorkItemInputSchema = z.object({
  taskId: z.string().uuid().optional(),
  parentItemId: z.string().uuid().optional(),
  kind: WorkItemKindSchema,
  title: z.string().trim().min(2).max(200),
  detail: z.string().trim().max(2000).optional(),
  status: WorkItemStatusSchema.default('pending'),
});
export type WorkItemInput = z.infer<typeof WorkItemInputSchema>;

export const CreateWorkItemSchema = WorkItemInputSchema.extend({
  actor: ActorSchema.optional(),
  origin: CaptureOriginSchema.default('manual'),
  ingestionKey: IngestionKeySchema.optional(),
});
export type CreateWorkItemPayload = z.infer<typeof CreateWorkItemSchema>;

export const UpdateWorkItemSchema = z
  .object({
    status: WorkItemStatusSchema.optional(),
    title: z.string().trim().min(2).max(200).optional(),
    detail: z.string().trim().max(2000).nullable().optional(),
  })
  .refine(
    (v) => v.status !== undefined || v.title !== undefined || v.detail !== undefined,
    'Provide at least one field to update',
  );
export type UpdateWorkItemPayload = z.infer<typeof UpdateWorkItemSchema>;

export const TestResultInputSchema = z.object({
  taskId: z.string().uuid().optional(),
  command: z.string().trim().min(1).max(300),
  outcome: TestOutcomeSchema,
  total: z.coerce.number().int().min(0).max(1_000_000).optional(),
  passed: z.coerce.number().int().min(0).max(1_000_000).optional(),
  failed: z.coerce.number().int().min(0).max(1_000_000).optional(),
  durationMs: z.coerce.number().int().min(0).max(86_400_000).optional(),
  summary: z.string().trim().max(2000).optional(),
  commitSha: z.string().trim().min(7).max(64).optional(),
});
export type TestResultInput = z.infer<typeof TestResultInputSchema>;

export const RecordTestResultSchema = TestResultInputSchema.extend({
  actor: ActorSchema.optional(),
  origin: CaptureOriginSchema.default('manual'),
  ingestionKey: IngestionKeySchema.optional(),
  occurredAt: z.string().datetime().optional(),
});
export type RecordTestResultPayload = z.infer<typeof RecordTestResultSchema>;

export const FileChangeInputSchema = z.object({
  path: z.string().trim().min(1).max(500),
  changeType: FileChangeTypeSchema,
  /** SHA-256 of the file after the change, when the reporting tool knows it. */
  contentHash: Sha256Schema.optional(),
  /** SHA-256 of the file the tool started from; enables precise conflict detection. */
  baseHash: Sha256Schema.optional(),
});
export type FileChangeInput = z.infer<typeof FileChangeInputSchema>;

export const ReportFileChangesSchema = z.object({
  taskId: z.string().uuid().optional(),
  files: z.array(FileChangeInputSchema).min(1).max(200),
  baseCommit: z.string().trim().min(7).max(64).optional(),
  actor: ActorSchema.optional(),
  origin: CaptureOriginSchema.default('manual'),
  ingestionKey: IngestionKeySchema.optional(),
  occurredAt: z.string().datetime().optional(),
});
export type ReportFileChangesPayload = z.infer<typeof ReportFileChangesSchema>;

/** One call that lets a tool (or script, or MCP client) report progress; fully idempotent. */
export const IngestWorkingStateSchema = z
  .object({
    taskId: z.string().uuid().optional(),
    actor: ActorSchema.optional(),
    origin: CaptureOriginSchema.default('automatic'),
    ingestionKey: IngestionKeySchema.optional(),
    occurredAt: z.string().datetime().optional(),
    note: z.string().trim().max(1000).optional(),
    items: z.array(WorkItemInputSchema).max(50).optional(),
    tests: z.array(TestResultInputSchema).max(20).optional(),
    files: z.array(FileChangeInputSchema).max(200).optional(),
    baseCommit: z.string().trim().min(7).max(64).optional(),
  })
  .refine(
    (v) =>
      Boolean(v.note) ||
      (v.items?.length ?? 0) > 0 ||
      (v.tests?.length ?? 0) > 0 ||
      (v.files?.length ?? 0) > 0,
    'Provide at least one of note, items, tests or files',
  );
export type IngestWorkingStatePayload = z.infer<typeof IngestWorkingStateSchema>;

export const LinkRepositorySchema = z.object({
  localPath: z.string().trim().min(1).max(500),
});
export type LinkRepositoryPayload = z.infer<typeof LinkRepositorySchema>;

export const ResolveConflictSchema = z.object({
  status: z.enum(['acknowledged', 'resolved', 'dismissed']),
  note: z.string().trim().max(1000).optional(),
});
export type ResolveConflictPayload = z.infer<typeof ResolveConflictSchema>;

export const PrepareHandoffSchema = z.object({
  destination: HandoffDestinationSchema,
  taskId: z.string().uuid().optional(),
  /** Re-read the linked repository (read-only git) before building the handoff. Default: true. */
  refreshRepository: z.boolean().default(true),
  includeMemories: z.boolean().default(true),
  /** Required to hand off a task that is already completed. */
  acknowledgeCompletedTask: z.boolean().default(false),
  /** Free-text message from the user to the next AI (always labelled manual). */
  note: z.string().trim().max(2000).optional(),
  /** The AI that did the previous work, if the user wants to state it explicitly. */
  source: ActorSchema.optional(),
});
export type PrepareHandoffPayload = z.infer<typeof PrepareHandoffSchema>;

export const MarkHandoffDeliveredSchema = z.object({
  method: z.enum(['copied', 'downloaded', 'pasted_into_tool', 'saved_to_workspace_file']),
});
export type MarkHandoffDeliveredPayload = z.infer<typeof MarkHandoffDeliveredSchema>;

export const DispatchHandoffSchema = z.object({
  provider: z.enum(['ollama', 'openai', 'gemini']),
  /**
   * Required for hosted providers (openai, gemini): the handoff text is sent to a third party.
   * Local Ollama never leaves the machine and does not need it.
   */
  confirmExternalTransmission: z.boolean().default(false),
});
export type DispatchHandoffPayload = z.infer<typeof DispatchHandoffSchema>;

export const TimelineQuerySchema = z.object({
  taskId: z.string().uuid().optional(),
  provider: z.string().trim().max(64).optional(),
  type: TimelineEventTypeSchema.optional(),
  before: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type TimelineQuery = z.infer<typeof TimelineQuerySchema>;

// ---------------------------------------------------------------------------------------------
// Read models
// ---------------------------------------------------------------------------------------------

export interface ActorDto {
  provider: string | null;
  model: string | null;
  sessionId: string | null;
}

export interface WorkItemDto {
  id: string;
  projectId: string;
  taskId: string | null;
  parentItemId: string | null;
  kind: WorkItemKind;
  title: string;
  detail: string | null;
  status: WorkItemStatus;
  origin: CaptureOrigin;
  actor: ActorDto;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface TestResultDto {
  id: string;
  projectId: string;
  taskId: string | null;
  command: string;
  outcome: TestOutcome;
  total: number | null;
  passed: number | null;
  failed: number | null;
  durationMs: number | null;
  summary: string | null;
  commitSha: string | null;
  origin: CaptureOrigin;
  actor: ActorDto;
  recordedAt: string;
}

export interface FileChangeDto {
  id: string;
  projectId: string;
  taskId: string | null;
  path: string;
  changeType: FileChangeType;
  contentHash: string | null;
  baseHash: string | null;
  origin: CaptureOrigin;
  actor: ActorDto;
  occurredAt: string;
}

export interface TimelineEventDto {
  id: string;
  projectId: string;
  taskId: string | null;
  eventType: TimelineEventType;
  summary: string;
  origin: CaptureOrigin;
  actor: ActorDto;
  refType: string | null;
  refId: string | null;
  payload: Record<string, unknown>;
  occurredAt: string;
}

export interface TimelinePageDto {
  items: TimelineEventDto[];
  nextBefore: string | null;
}

export interface ConflictDto {
  id: string;
  projectId: string;
  filePath: string;
  kind: ConflictKind;
  severity: ConflictSeverity;
  status: ConflictStatus;
  summary: string;
  involved: Array<{
    actor: ActorDto;
    origin: CaptureOrigin;
    occurredAt: string;
    contentHash: string | null;
    baseHash: string | null;
  }>;
  detectedAt: string;
  resolvedAt: string | null;
  resolutionNote: string | null;
}

export type RepositoryRefreshStatus = 'never' | 'refreshed' | 'skipped' | 'failed';

export interface RepositoryStateDto {
  linked: boolean;
  /** Safe label (authorized-root name + relative path); the absolute server path is never exposed. */
  label: string | null;
  branch: string | null;
  head: string | null;
  dirty: boolean | null;
  lastRefreshAt: string | null;
  lastRefreshStatus: RepositoryRefreshStatus;
  note: string | null;
}

export interface RepositoryRefreshResultDto {
  status: Exclude<RepositoryRefreshStatus, 'never'>;
  reason: string | null;
  branch: string | null;
  head: string | null;
  headChanged: boolean;
  dirty: boolean | null;
  changedFiles: Array<{ path: string; changeType: FileChangeType; hashed: boolean }>;
  omittedSensitiveFiles: number;
  newConflicts: number;
}

export type WarningSeverity = 'info' | 'warning' | 'critical';

export interface WorkingStateWarningDto {
  code: string;
  severity: WarningSeverity;
  message: string;
}

export interface ProvenanceCountsDto {
  automatic: number;
  manual: number;
  inferred: number;
}

export interface HandoffPackageSummaryDto {
  id: string;
  version: number;
  destination: HandoffDestination;
  status: HandoffPackageStatus;
  taskId: string | null;
  createdAt: string;
}

export interface WorkingStateViewDto {
  projectId: string;
  version: number;
  currentPhase: string | null;
  summary: string;
  nextAction: string | null;
  updatedAt: string;
  repository: RepositoryStateDto;
  activeTask: TaskDto | null;
  tasks: TaskDto[];
  items: WorkItemDto[];
  recentTests: TestResultDto[];
  recentFileChanges: FileChangeDto[];
  openConflicts: ConflictDto[];
  latestHandoff: HandoffPackageSummaryDto | null;
  provenance: ProvenanceCountsDto;
  warnings: WorkingStateWarningDto[];
}

// ---------------------------------------------------------------------------------------------
// Handoff snapshot (provider-independent)
// ---------------------------------------------------------------------------------------------

export interface TaggedItemDto {
  title: string;
  detail: string | null;
  status: WorkItemStatus;
  origin: CaptureOrigin;
  actor: ActorDto;
}

export interface HandoffSnapshotDto {
  schemaVersion: 1;
  generatedAt: string;
  projectId: string;
  projectName: string;
  destination: HandoffDestination;
  /** The AI (or person) that did the previous work, and how we know. */
  source: { provider: string | null; model: string | null; sessionId: string | null; origin: CaptureOrigin | 'unknown'; basis: string };
  phase: { value: string | null; origin: CaptureOrigin | 'unknown' };
  summary: { value: string; origin: CaptureOrigin | 'unknown' };
  task: { id: string; title: string; objective: string; status: string } | null;
  progress: {
    completed: TaggedItemDto[];
    inProgress: TaggedItemDto[];
    pending: TaggedItemDto[];
    blocked: TaggedItemDto[];
  };
  blockers: TaggedItemDto[];
  unresolvedIssues: TaggedItemDto[];
  notes: TaggedItemDto[];
  decisions: Array<{ title: string; detail: string | null; origin: CaptureOrigin; basis: string }>;
  filesChanged: Array<{
    path: string;
    changeType: FileChangeType;
    origin: CaptureOrigin;
    actor: ActorDto;
    occurredAt: string;
  }>;
  tests: Array<{
    command: string;
    outcome: TestOutcome;
    total: number | null;
    passed: number | null;
    failed: number | null;
    summary: string | null;
    origin: CaptureOrigin;
    actor: ActorDto;
    recordedAt: string;
    /** True when files changed (or HEAD moved) after this result was recorded. */
    possiblyStale: boolean;
  }>;
  errorsAndFixes: Array<{
    failedApproach: string;
    errorMessage: string;
    workingSolution: string | null;
    solutionStatus: 'unverified' | 'confirmed';
  }>;
  conflicts: Array<{ filePath: string; kind: ConflictKind; severity: ConflictSeverity; summary: string; status: ConflictStatus }>;
  instructions: string[];
  memories: Array<{
    id: string;
    title: string;
    content: string;
    memoryType: string;
    verificationStatus: string;
    confidence: number;
  }>;
  projectContext: { languages: string[]; frameworks: string[]; databases: string[]; conventions: string[] } | null;
  repository: {
    status: RepositoryRefreshStatus | 'not_linked';
    branch: string | null;
    head: string | null;
    dirty: boolean | null;
    refreshedAt: string | null;
    note: string | null;
  };
  nextAction: { text: string; origin: CaptureOrigin; reason: string };
  userNote: string | null;
  warnings: WorkingStateWarningDto[];
  provenance: ProvenanceCountsDto;
}

export interface HandoffStalenessDto {
  isStale: boolean;
  reasons: Array<{ code: string; message: string }>;
}

export interface HandoffPackageDto {
  id: string;
  projectId: string;
  taskId: string | null;
  version: number;
  destination: HandoffDestination;
  status: HandoffPackageStatus;
  stateVersion: number;
  repoHead: string | null;
  contentHash: string;
  estimatedTokens: number;
  snapshot: HandoffSnapshotDto;
  renderedMarkdown: string;
  suggestedFileName: string | null;
  deliveryMethod: string | null;
  deliveredAt: string | null;
  taskHandoffId: string | null;
  supersedesId: string | null;
  createdAt: string;
  staleness: HandoffStalenessDto;
  /** True when an identical handoff already existed, so no new version was created. */
  duplicateOfExisting: boolean;
}

export type HandoffDeliveryMethodAvailability =
  | 'supported'
  | 'requires_user_setup'
  | 'unverified'
  | 'unsupported';

export interface HandoffPlatformDto {
  platformId: HandoffDestination;
  displayName: string;
  /** Always 'none': ContextBridge never writes into another tool's session or workspace. */
  automaticInjection: 'none';
  deliveryMethods: Array<{
    method: 'copy_prompt' | 'workspace_file' | 'mcp' | 'local_dispatch' | 'download';
    availability: HandoffDeliveryMethodAvailability;
    note: string;
  }>;
  suggestedFileName: string | null;
  limitations: string[];
}

export interface DispatchHandoffResultDto {
  package: HandoffPackageDto;
  provider: AiHandoffProvider;
  deliveryStatus: string;
  deliveryNote: string;
}
