import { z } from 'zod';

export const MemoryScopeSchema = z.enum(['global', 'project']);
export type MemoryScope = z.infer<typeof MemoryScopeSchema>;

export const MemoryTypeSchema = z.enum([
  'episodic',
  'semantic',
  'procedural',
  'project',
  'temporal',
  'decision',
  'failure',
  // Durable lessons and file/task-specific gotchas are first-class memory
  // types. They remain subject to the same approval and provenance rules as
  // every other memory, so an agent cannot silently promote a guess.
  'lesson',
  'gotcha',
]);
export type MemoryType = z.infer<typeof MemoryTypeSchema>;

export const MemoryOriginSchema = z.enum(['user_provided', 'ai_inferred']);
export type MemoryOrigin = z.infer<typeof MemoryOriginSchema>;

export const MemoryStatusSchema = z.enum(['active', 'archived', 'superseded', 'rejected']);
export type MemoryStatus = z.infer<typeof MemoryStatusSchema>;

export const VerificationStatusSchema = z.enum([
  'pending_review',
  'approved',
  'rejected',
  'expired',
]);
export type VerificationStatus = z.infer<typeof VerificationStatusSchema>;

export const MemorySourceTypeSchema = z.enum([
  'user_manual',
  'conversation_import',
  'document',
  'repo_scan',
  'task_outcome',
]);
export type MemorySourceType = z.infer<typeof MemorySourceTypeSchema>;

export const MemoryEvidenceTypeSchema = z.enum([
  'quote',
  'code_ref',
  'decision_record',
  'error_log',
  'user_statement',
]);
export type MemoryEvidenceType = z.infer<typeof MemoryEvidenceTypeSchema>;

export const MemoryFeedbackActionSchema = z.enum([
  'approve',
  'reject',
  'edit',
  'confirm',
  'flag_stale',
]);
export type MemoryFeedbackAction = z.infer<typeof MemoryFeedbackActionSchema>;

export const CreateMemorySourceInputSchema = z.object({
  sourceType: MemorySourceTypeSchema.default('user_manual'),
  documentId: z.string().uuid().optional(),
  sourceUri: z.string().trim().max(500).optional(),
  provider: z.string().trim().max(64).optional(),
  externalId: z.string().trim().max(255).optional(),
  rawExcerptHash: z.string().trim().max(128).optional(),
  metadata: z.record(z.unknown()).optional(),
});
export type CreateMemorySourceInput = z.infer<typeof CreateMemorySourceInputSchema>;

export const CreateMemoryEvidenceInputSchema = z.object({
  evidenceType: MemoryEvidenceTypeSchema.default('user_statement'),
  excerpt: z.string().trim().min(1).max(4000),
  filePath: z.string().trim().max(500).optional(),
  lineRange: z.string().trim().max(64).optional(),
});
export type CreateMemoryEvidenceInput = z.infer<typeof CreateMemoryEvidenceInputSchema>;

export const CreateMemorySchema = z
  .object({
    projectId: z.string().uuid().optional(),
    scope: MemoryScopeSchema.optional(),
    memoryType: MemoryTypeSchema,
    title: z.string().trim().min(1).max(200),
    content: z.string().trim().min(1).max(20000),
    origin: MemoryOriginSchema.default('user_provided'),
    confidence: z.number().min(0).max(1).optional(),
    expiresAt: z.string().datetime().optional(),
    source: CreateMemorySourceInputSchema.optional(),
    evidence: z.array(CreateMemoryEvidenceInputSchema).max(20).optional(),
  })
  .superRefine((val, ctx) => {
    const resolvedScope = val.scope ?? (val.projectId ? 'project' : 'global');
    if (resolvedScope === 'project' && !val.projectId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['projectId'],
        message: 'projectId is required when scope is project',
      });
    }
    if (resolvedScope === 'global' && val.projectId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['projectId'],
        message: 'projectId must not be set when scope is global',
      });
    }
  });
export type CreateMemoryPayload = z.infer<typeof CreateMemorySchema>;

export const UpdateMemorySchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    content: z.string().trim().min(1).max(20000).optional(),
    memoryType: MemoryTypeSchema.optional(),
    confidence: z.number().min(0).max(1).optional(),
    expiresAt: z.string().datetime().nullable().optional(),
    changeReason: z.string().trim().min(1).max(500).optional(),
  })
  .refine(
    (val) =>
      val.title !== undefined ||
      val.content !== undefined ||
      val.memoryType !== undefined ||
      val.confidence !== undefined ||
      val.expiresAt !== undefined,
    'At least one memory field must be provided for update',
  );
export type UpdateMemoryPayload = z.infer<typeof UpdateMemorySchema>;

export const AddMemoryProvenanceSchema = z.object({
  source: CreateMemorySourceInputSchema,
  evidence: z.array(CreateMemoryEvidenceInputSchema).max(20).optional(),
});
export type AddMemoryProvenancePayload = z.infer<typeof AddMemoryProvenanceSchema>;

export const TransitionMemoryStatusSchema = z
  .object({
    targetStatus: MemoryStatusSchema,
    supersededById: z.string().uuid().optional(),
    reason: z.string().trim().min(1).max(500).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.targetStatus === 'superseded' && !val.supersededById) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['supersededById'],
        message: 'supersededById is required when transitioning status to superseded',
      });
    }
  });
export type TransitionMemoryStatusPayload = z.infer<typeof TransitionMemoryStatusSchema>;

export const SubmitMemoryFeedbackSchema = z.object({
  action: MemoryFeedbackActionSchema,
  notes: z.string().trim().max(1000).optional(),
});
export type SubmitMemoryFeedbackPayload = z.infer<typeof SubmitMemoryFeedbackSchema>;

export const ListMemoriesQuerySchema = z.object({
  scope: MemoryScopeSchema.optional(),
  projectId: z.string().uuid().optional(),
  memoryType: MemoryTypeSchema.optional(),
  status: MemoryStatusSchema.optional(),
  verificationStatus: VerificationStatusSchema.optional(),
  origin: MemoryOriginSchema.optional(),
  minConfidence: z.coerce.number().min(0).max(1).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type ListMemoriesQuery = z.infer<typeof ListMemoriesQuerySchema>;

export interface MemorySourceDto {
  id: string;
  memoryId: string;
  documentId: string | null;
  sourceType: MemorySourceType;
  sourceUri: string | null;
  provider: string | null;
  externalId: string | null;
  rawExcerptHash: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface MemoryEvidenceDto {
  id: string;
  memoryId: string;
  sourceId: string | null;
  evidenceType: MemoryEvidenceType;
  excerpt: string;
  filePath: string | null;
  lineRange: string | null;
  capturedAt: string;
}

export interface MemoryVersionDto {
  id: string;
  memoryId: string;
  versionNum: number;
  previousTitle: string;
  newTitle: string;
  previousContent: string;
  newContent: string;
  previousMetadata: Record<string, unknown>;
  newMetadata: Record<string, unknown>;
  changedBy: string;
  changeReason: string | null;
  createdAt: string;
}

export interface MemoryFeedbackDto {
  id: string;
  memoryId: string;
  userId: string;
  action: MemoryFeedbackAction;
  notes: string | null;
  createdAt: string;
}

export interface MemorySummaryDto {
  id: string;
  userId: string;
  projectId: string | null;
  scope: MemoryScope;
  memoryType: MemoryType;
  title: string;
  content: string;
  origin: MemoryOrigin;
  status: MemoryStatus;
  verificationStatus: VerificationStatus;
  confidence: number;
  freshnessScore: number;
  supersededById: string | null;
  lastConfirmedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MemoryDetailDto extends MemorySummaryDto {
  sources: MemorySourceDto[];
  evidence: MemoryEvidenceDto[];
  versions: MemoryVersionDto[];
  feedback: MemoryFeedbackDto[];
}

export const RetrieveMemoriesSchema = z.object({
  query: z.string().trim().min(1).max(1000),
  projectId: z.string().uuid().optional(),
  scope: MemoryScopeSchema.optional(),
  memoryTypes: z.array(MemoryTypeSchema).max(10).optional(),
  includePendingReview: z.boolean().default(false),
  limit: z.coerce.number().int().min(1).max(50).default(15),
});
export type RetrieveMemoriesPayload = z.infer<typeof RetrieveMemoriesSchema>;

export interface RetrievedMemoryItemDto {
  memory: MemorySummaryDto;
  score: number;
  keywordScore: number;
  semanticScore: number | null;
  matchedBy: string[];
}

export interface RetrieveMemoriesResultDto {
  items: RetrievedMemoryItemDto[];
  retrievalMode: 'hybrid' | 'keyword';
  semanticAvailable: boolean;
  semanticUnavailableReason: string | null;
}

export interface DeleteMemoryResultDto {
  deleted: true;
  permanent: boolean;
}
