import { z } from 'zod';

export const MAX_DOCUMENT_SIZE_BYTES = 2 * 1024 * 1024; // 2 MB

export const DocumentScopeSchema = z.enum(['global', 'project']);
export type DocumentScope = z.infer<typeof DocumentScopeSchema>;

export const DocumentTypeSchema = z.enum(['conversation_import', 'project_doc', 'export']);
export type DocumentType = z.infer<typeof DocumentTypeSchema>;

export const DocumentStatusSchema = z.enum(['active', 'archived']);
export type DocumentStatus = z.infer<typeof DocumentStatusSchema>;

export const AllowedDocumentMimeSchema = z.enum([
  'application/json',
  'text/markdown',
  'text/plain',
]);
export type AllowedDocumentMime = z.infer<typeof AllowedDocumentMimeSchema>;

export const DocumentJobTypeSchema = z.enum(['extract_memories', 'parse_project_doc']);
export type DocumentJobType = z.infer<typeof DocumentJobTypeSchema>;

export const DocumentJobStatusSchema = z.enum(['queued', 'running', 'completed', 'failed']);
export type DocumentJobStatus = z.infer<typeof DocumentJobStatusSchema>;

export const UploadDocumentSchema = z
  .object({
    projectId: z.string().uuid().optional(),
    scope: DocumentScopeSchema.optional(),
    docType: DocumentTypeSchema,
    filename: z.string().trim().min(1).max(255),
    mimeType: AllowedDocumentMimeSchema,
    contentText: z.string().optional(),
    contentBase64: z.string().optional(),
    enqueueProcessingJob: z.boolean().default(false),
    jobType: DocumentJobTypeSchema.optional(),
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
    if (Boolean(val.contentText !== undefined) === Boolean(val.contentBase64 !== undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['contentText'],
        message: 'Provide exactly one of contentText or contentBase64',
      });
    }
  });
export type UploadDocumentPayload = z.infer<typeof UploadDocumentSchema>;

export const AddDocumentVersionSchema = z
  .object({
    mimeType: AllowedDocumentMimeSchema.optional(),
    contentText: z.string().optional(),
    contentBase64: z.string().optional(),
  })
  .refine(
    (val) => Boolean(val.contentText !== undefined) !== Boolean(val.contentBase64 !== undefined),
    'Provide exactly one of contentText or contentBase64',
  );
export type AddDocumentVersionPayload = z.infer<typeof AddDocumentVersionSchema>;

export const UpdateDocumentSchema = z
  .object({
    filename: z.string().trim().min(1).max(255).optional(),
    status: DocumentStatusSchema.optional(),
  })
  .refine(
    (val) => val.filename !== undefined || val.status !== undefined,
    'At least one field must be provided for update',
  );
export type UpdateDocumentPayload = z.infer<typeof UpdateDocumentSchema>;

export const EnqueueDocumentJobSchema = z.object({
  jobType: DocumentJobTypeSchema,
  documentVersionId: z.string().uuid().optional(),
});
export type EnqueueDocumentJobPayload = z.infer<typeof EnqueueDocumentJobSchema>;

export const ListDocumentsQuerySchema = z.object({
  scope: DocumentScopeSchema.optional(),
  projectId: z.string().uuid().optional(),
  docType: DocumentTypeSchema.optional(),
  status: DocumentStatusSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type ListDocumentsQuery = z.infer<typeof ListDocumentsQuerySchema>;

export interface SecretScanSummaryDto {
  redactedCount: number;
  detectedTypes: string[];
}

export interface DocumentSummaryDto {
  id: string;
  userId: string;
  projectId: string | null;
  scope: DocumentScope;
  docType: DocumentType;
  filename: string;
  mimeType: AllowedDocumentMime;
  sizeBytes: number;
  sha256: string;
  status: DocumentStatus;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentVersionDto {
  id: string;
  documentId: string;
  versionNum: number;
  mimeType: AllowedDocumentMime;
  sizeBytes: number;
  sha256: string;
  metadata: Record<string, unknown>;
  createdBy: string;
  createdAt: string;
}

export interface DocumentProcessingJobDto {
  id: string;
  documentId: string;
  documentVersionId: string;
  jobType: DocumentJobType;
  status: DocumentJobStatus;
  attempts: number;
  maxAttempts: number;
  errorMessage: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentDetailDto extends DocumentSummaryDto {
  versions: DocumentVersionDto[];
  jobs: DocumentProcessingJobDto[];
}

export interface UploadDocumentResult {
  document: DocumentDetailDto;
  secretScan: SecretScanSummaryDto;
}
