import { z } from 'zod';
import type { CaptureOrigin, RepositoryRefreshResultDto, TimelineEventDto } from './working-state';

// ---------------------------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------------------------

export const WorkflowNodeKindSchema = z.enum([
  'phase',
  'module',
  'api',
  'database',
  'integration',
  'documentation',
  'task',
  'subtask',
  'blocker',
  'verification',
  'decision',
  'lesson',
  'failure',
  'conflict',
  'ai_activity',
]);
export type WorkflowNodeKind = z.infer<typeof WorkflowNodeKindSchema>;

/**
 * Node status. `completed` is only ever shown together with a verification state that says HOW
 * it is known to be completed (a person marked it, a tool reported it, or independent test
 * evidence backs it). `needs_verification` means: the work looks done or was detected in the
 * repository, but nothing verifies it.
 */
export const WorkflowStatusSchema = z.enum([
  'completed',
  'in_progress',
  'pending',
  'blocked',
  'needs_verification',
]);
export type WorkflowStatus = z.infer<typeof WorkflowStatusSchema>;

/** Statuses a person may set by hand. `needs_verification` is computed, never set manually. */
export const ManualWorkflowStatusSchema = z.enum(['completed', 'in_progress', 'pending', 'blocked']);
export type ManualWorkflowStatus = z.infer<typeof ManualWorkflowStatusSchema>;

/**
 * HOW a node's state is known. These are deliberately separate; none implies the next one.
 *  - detected: found in the repository / recorded, but nothing says it works.
 *  - manually_marked: a person marked it completed. Not verified.
 *  - tool_reported: an AI tool reported it done. Not verified.
 *  - tests_passing: a recorded passing, non-stale test run exists, but it does not meet every
 *    condition for independent verification (see `remaining`).
 *  - independently_verified: ALL of: a run scoped to this node, tests exist for it, the run
 *    reported executing tests and passed, it was reported by a tool (not typed by hand), it is tied
 *    to the current commit, the working tree is clean, and nothing changed after it ran.
 *    ContextBridge never runs tests itself.
 *  - needs_verification: previously-supported or claimed work whose evidence is stale or missing.
 *  - failed: the latest relevant test run failed.
 */
export type WorkflowVerificationState =
  | 'detected'
  | 'manually_marked'
  | 'tool_reported'
  | 'tests_passing'
  | 'independently_verified'
  | 'needs_verification'
  | 'failed'
  | 'not_applicable'

export const WORKFLOW_PHASE_KEYS = [
  'phase:setup',
  'phase:backend',
  'phase:frontend',
  'phase:database',
  'phase:integrations',
  'phase:work',
  'phase:verification',
  'phase:ai',
  'phase:knowledge',
] as const;
export type WorkflowPhaseKey = (typeof WORKFLOW_PHASE_KEYS)[number];

export const WorkflowPhaseKeySchema = z.enum(WORKFLOW_PHASE_KEYS);

export const WorkflowExportFileNameSchema = z.enum([
  'CONTEXTBRIDGE_WORKFLOW.md',
  'workflow.json',
  'PROJECT_INTELLIGENCE.md',
  'PERSONAL_CODING_DNA.md',
  'AI_TOKEN_USAGE.md',
  'AI_TOKEN_USAGE.json',
]);
export type WorkflowExportFileName = z.infer<typeof WorkflowExportFileNameSchema>;

// ---------------------------------------------------------------------------------------------
// Write payloads
// ---------------------------------------------------------------------------------------------

const NodeKeySchema = z.string().trim().min(3).max(200);

export const PreviewWorkflowSchema = z.object({
  /** Re-read the linked repository (read-only git) before building the candidate workflow. */
  refreshRepository: z.boolean().default(true),
  /** Re-run the existing read-only Project DNA / repository analysis on the linked folder. */
  refreshAnalysis: z.boolean().default(true),
});
export type PreviewWorkflowPayload = z.infer<typeof PreviewWorkflowSchema>;

export const SaveWorkflowVersionSchema = z.object({
  /** Hash of the candidate the user reviewed. The save is refused if the data moved on since. */
  expectedHash: z.string().regex(/^[a-f0-9]{64}$/),
  summary: z.string().trim().max(500).optional(),
});
export type SaveWorkflowVersionPayload = z.infer<typeof SaveWorkflowVersionSchema>;

export const UpdateWorkflowNodeSchema = z
  .object({
    /** `null` clears a manual override on a derived node. */
    status: ManualWorkflowStatusSchema.nullable().optional(),
    note: z.string().trim().max(2000).nullable().optional(),
    /** Only for user-created tasks. */
    title: z.string().trim().min(3).max(200).optional(),
    objective: z.string().trim().min(3).max(4000).optional(),
  })
  .refine(
    (v) => v.status !== undefined || v.note !== undefined || v.title !== undefined || v.objective !== undefined,
    'Provide at least one field to update',
  );
export type UpdateWorkflowNodePayload = z.infer<typeof UpdateWorkflowNodeSchema>;

export const SetNodeDependenciesSchema = z.object({
  dependsOn: z.array(NodeKeySchema).max(50),
});
export type SetNodeDependenciesPayload = z.infer<typeof SetNodeDependenciesSchema>;

export const CreateWorkflowTaskSchema = z.object({
  title: z.string().trim().min(3).max(200),
  objective: z.string().trim().min(3).max(4000),
  phaseKey: WorkflowPhaseKeySchema.optional(),
  dependsOn: z.array(NodeKeySchema).max(50).optional(),
});
export type CreateWorkflowTaskPayload = z.infer<typeof CreateWorkflowTaskSchema>;

export const AddNodeBlockerSchema = z.object({
  title: z.string().trim().min(2).max(200),
  detail: z.string().trim().max(2000).optional(),
});
export type AddNodeBlockerPayload = z.infer<typeof AddNodeBlockerSchema>;

export const WorkflowDiffQuerySchema = z.object({
  from: z.coerce.number().int().min(1),
  /** Omit to compare against the live workflow. */
  to: z.coerce.number().int().min(1).optional(),
});
export type WorkflowDiffQuery = z.infer<typeof WorkflowDiffQuerySchema>;

export const ExportPreviewSchema = z.object({
  /** A saved version number; omit to export the live workflow. */
  version: z.coerce.number().int().min(1).optional(),
  files: z.array(WorkflowExportFileNameSchema).min(1).max(6).optional(),
});
export type ExportPreviewPayload = z.infer<typeof ExportPreviewSchema>;

export const ExportWriteSchema = z.object({
  version: z.coerce.number().int().min(1).optional(),
  /** The user must explicitly confirm writing into their repository. */
  confirmWrite: z.literal(true),
  files: z
    .array(
      z.object({
        name: WorkflowExportFileNameSchema,
        /** Must be true to replace a file that already exists. */
        overwrite: z.boolean().default(false),
        /** Hash of the content the user reviewed in the preview; the write is refused if it changed. */
        contentHash: z.string().regex(/^[a-f0-9]{64}$/),
        /** For overwrites: hash of the file as it is now on disk, as shown in the preview. */
        existingHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
      }),
    )
    .min(1)
    .max(6),
});
export type ExportWritePayload = z.infer<typeof ExportWriteSchema>;

// ---------------------------------------------------------------------------------------------
// Read models
// ---------------------------------------------------------------------------------------------

export type WorkflowEvidenceType =
  | 'file'
  | 'route'
  | 'migration'
  | 'table'
  | 'decision'
  | 'test'
  | 'handoff'
  | 'session'
  | 'usage'
  | 'document'
  | 'task'
  | 'item'
  | 'conflict'
  | 'commit'
  | 'repository'
  | 'ci'
  | 'finding'
  | 'outcome'
  | 'failure'
  | 'workspace';

export interface WorkflowEvidenceDto {
  type: WorkflowEvidenceType;
  ref: string;
  detail: string;
  origin?: CaptureOrigin;
}

export type WorkflowMeasurement =
  | 'provider_reported'
  | 'imported_metadata'
  | 'tokenizer_estimate'
  | 'subscription_unmetered'
  | 'mixed';

/** Usage is only ever filled from recorded events. Absent data stays null; nothing is estimated here. */
export interface WorkflowUsageDto {
  measurement: WorkflowMeasurement;
  eventCount: number;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  /** Sum of the cost values supplied with events. ContextBridge calculates no prices. */
  suppliedCostUsd: number | null;
  note: string;
}

export interface WorkflowTestRefDto {
  command: string;
  outcome: 'passed' | 'failed' | 'error' | 'skipped';
  recordedAt: string;
  origin: CaptureOrigin;
  possiblyStale: boolean;
  summary: string | null;
}

export interface WorkflowNodeDto {
  /** Stable across regenerations: derived from the evidence or from the record's own id. */
  key: string;
  kind: WorkflowNodeKind;
  phaseKey: string | null;
  title: string;
  summary: string;
  source: 'derived' | 'user' | 'working_state';
  status: WorkflowStatus;
  statusBasis: string;
  manualStatus: ManualWorkflowStatus | null;
  verification: {
    state: WorkflowVerificationState;
    basis: string;
    /** What was actually tested (recorded runs). Empty when nothing was. */
    tested: string[];
    /** What is still unverified, and why it does not count as independent verification. */
    remaining: string[];
  };
  module: string | null;
  dependsOn: string[];
  /** Dependencies that are not completed yet. */
  waitingOn: string[];
  evidence: WorkflowEvidenceDto[];
  files: string[];
  ai: Array<{ provider: string; model: string | null }>;
  usage: WorkflowUsageDto | null;
  tests: WorkflowTestRefDto[];
  nextAction: { text: string; origin: CaptureOrigin; reason: string } | null;
  note: string | null;
  taskId: string | null;
  itemId: string | null;
  childCount: number;
  editable: { status: boolean; details: boolean; dependencies: boolean };
}

export type WorkflowEdgeKind =
  | 'contains'
  | 'depends_on'
  | 'blocks'
  | 'verified_by'
  | 'informs'
  | 'workspace_dependency';

export interface WorkflowEdgeDto {
  id: string;
  from: string;
  to: string;
  kind: WorkflowEdgeKind;
  origin: 'derived' | 'user';
  label: string;
}

export interface WorkflowProgressDto {
  totalNodes: number;
  completed: number;
  /** Completed AND independently verified (every condition met). */
  independentlyVerified: number;
  /** Completed with a passing, non-stale run that does not meet every independence condition. */
  testsPassingCompleted: number;
  manuallyCompleted: number;
  toolReportedCompleted: number;
  inProgress: number;
  pending: number;
  blocked: number;
  needsVerification: number;
  percentComplete: number;
  percentIndependentlyVerified: number;
}

export interface WorkflowGapDto {
  code: string;
  severity: 'info' | 'warning';
  message: string;
}

export interface WorkflowGraphDto {
  schemaVersion: 1;
  projectId: string;
  projectName: string;
  generatedAt: string;
  contentHash: string;
  basis: {
    repositoryHead: string | null;
    branch: string | null;
    workingStateVersion: number;
    analysisScanId: string | null;
    latestSavedVersion: number | null;
  };
  nodes: WorkflowNodeDto[];
  edges: WorkflowEdgeDto[];
  progress: WorkflowProgressDto;
  gaps: WorkflowGapDto[];
  modules: string[];
  providers: string[];
  usage: WorkflowUsageDto | null;
}

export interface WorkflowVersionSummaryDto {
  id: string;
  version: number;
  summary: string;
  nodeCount: number;
  edgeCount: number;
  contentHash: string;
  repositoryHead: string | null;
  createdAt: string;
  createdBy: string | null;
}

export interface WorkflowVersionDto extends WorkflowVersionSummaryDto {
  graph: WorkflowGraphDto;
  diffFromPrevious: WorkflowDiffDto | null;
}

export interface WorkflowNodeChangeDto {
  key: string;
  title: string;
  kind: WorkflowNodeKind;
  source: WorkflowNodeDto['source'];
  status: WorkflowStatus;
}

export interface WorkflowStatusChangeDto {
  key: string;
  title: string;
  kind: WorkflowNodeKind;
  from: WorkflowStatus;
  to: WorkflowStatus;
  verificationFrom: WorkflowVerificationState;
  verificationTo: WorkflowVerificationState;
}

export interface WorkflowDiffDto {
  from: { label: string; version: number | null };
  to: { label: string; version: number | null };
  added: WorkflowNodeChangeDto[];
  /** Derived nodes that are no longer supported by evidence. They remain in the older version. */
  removed: WorkflowNodeChangeDto[];
  statusChanges: WorkflowStatusChangeDto[];
  newlyCompleted: WorkflowStatusChangeDto[];
  newlyBlocked: WorkflowStatusChangeDto[];
  /** Nodes that were independently verified before and no longer are (failing, stale or changed). */
  lostVerification: WorkflowStatusChangeDto[];
  unblocked: WorkflowStatusChangeDto[];
  dependencyChanges: Array<{ key: string; title: string; added: string[]; removed: string[] }>;
  evidenceChanges: Array<{ key: string; title: string; before: number; after: number }>;
  /** User-created tasks, subtasks and blockers present in the new workflow: always kept. */
  userNodesPreserved: number;
  unchanged: number;
  hasChanges: boolean;
  summary: string;
}

export interface WorkflowPreviewDto {
  candidate: WorkflowGraphDto;
  diff: WorkflowDiffDto;
  refresh: {
    repository: RepositoryRefreshResultDto | null;
    analysis: { performed: boolean; note: string };
  };
  expectedHash: string;
  canSave: boolean;
  saveBlockedReason: string | null;
}

export interface WorkflowNodeDetailDto {
  node: WorkflowNodeDto;
  dependsOnNodes: Array<{ key: string; title: string; status: WorkflowStatus }>;
  dependentNodes: Array<{ key: string; title: string; status: WorkflowStatus }>;
  conventions: string[];
  instructions: string[];
  timeline: TimelineEventDto[];
  previousImplementation: Array<{ path: string; changeType: string; actor: string | null; occurredAt: string; origin: CaptureOrigin }>;
  outcomes: Array<{ outcome: string; summary: string; lessonsLearned: string | null; createdAt: string }>;
  failures: Array<{ failedApproach: string; errorMessage: string; workingSolution: string | null; solutionStatus: string }>;
  suggestedActions: Array<{ text: string; origin: CaptureOrigin; reason: string }>;
}

export interface WorkflowExportFilePreviewDto {
  name: WorkflowExportFileName;
  relativePath: string;
  content: string;
  contentHash: string;
  bytes: number;
  /** The file already exists in the linked repository. */
  exists: boolean | null;
  existingHash: string | null;
  identicalToExisting: boolean;
  wouldOverwrite: boolean;
  containsPersonalData: boolean;
}

export interface WorkflowExportPreviewDto {
  version: number | null;
  graphHash: string;
  files: WorkflowExportFilePreviewDto[];
  repository: {
    linked: boolean;
    label: string | null;
    /** Writing into the repository is disabled unless the operator enabled it. */
    writeEnabled: boolean;
    writeBlockedReason: string | null;
    directory: 'contextbridge/';
  };
}

export interface WorkflowExportWriteResultDto {
  written: Array<{ name: WorkflowExportFileName; relativePath: string; bytes: number; overwritten: boolean }>;
  skipped: Array<{ name: WorkflowExportFileName; reason: string }>;
}
