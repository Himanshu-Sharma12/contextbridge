import { z } from 'zod';

export const TaskTypeSchema = z.enum([
  'planning',
  'coding',
  'debugging',
  'research',
  'simple',
  'general',
]);
export type TaskType = z.infer<typeof TaskTypeSchema>;

export const CompressionLevelSchema = z.enum(['compact', 'balanced', 'detailed']);
export type CompressionLevel = z.infer<typeof CompressionLevelSchema>;

export const ObservationClassificationSchema = z.enum([
  'confirmed_preference',
  'repeated_pattern',
  'ai_assumption',
]);
export type ObservationClassification = z.infer<typeof ObservationClassificationSchema>;

export const TokenMeasurementSourceSchema = z.enum([
  'provider_reported',
  'imported_metadata',
  'tokenizer_estimate',
  'subscription_unmetered',
]);
export type TokenMeasurementSource = z.infer<typeof TokenMeasurementSourceSchema>;

export const CrossProjectPatternTypeSchema = z.enum([
  'architecture',
  'library',
  'convention',
  'workflow',
  'mistake_to_avoid',
]);
export type CrossProjectPatternType = z.infer<typeof CrossProjectPatternTypeSchema>;

export interface AiPlatformCapabilitiesDto {
  platformId: string;
  displayName: string;
  authMethod: 'api_key_env' | 'local_authorized_file' | 'manual_import_only' | 'none_local';
  canFetchRemoteHistory: boolean;
  canImportExportArchive: boolean;
  tokenTelemetry: TokenMeasurementSource;
  supportsDirectDispatch: boolean;
  supportsMcp: boolean;
  limitations: string[];
}

export interface AiSessionDto {
  id: string;
  userId: string;
  projectId: string | null;
  platformId: string;
  externalSessionRef: string | null;
  taskType: TaskType;
  title: string;
  summary: string;
  modelUsed: string | null;
  providerUsed: string | null;
  status: 'active' | 'completed' | 'abandoned';
  unresolvedIssues: string[];
  activeFiles: string[];
  startedAt: string;
  endedAt: string | null;
  createdAt: string;
}

export interface AiSessionDetailDto extends AiSessionDto {
  turns: Array<{
    id: string;
    turnIndex: number;
    role: 'user' | 'assistant' | 'system';
    content: string;
    acceptedOrRejected: 'accepted' | 'modified' | 'rejected' | 'unknown';
    createdAt: string;
  }>;
  signals: Array<{
    id: string;
    signalType: string;
    excerpt: string;
    confidence: number;
    createdAt: string;
  }>;
}

export interface CrossProjectPatternDto {
  id: string;
  userId: string;
  patternType: CrossProjectPatternType;
  title: string;
  description: string;
  technologies: string[];
  supportingProjectIds: string[];
  occurrenceCount: number;
  confidence: number;
  status: 'pending_review' | 'approved' | 'rejected';
  createdAt: string;
  updatedAt: string;
}

export interface AiUsageEventDto {
  id: string;
  userId: string;
  projectId: string | null;
  sessionId: string | null;
  handoffId: string | null;
  provider: string;
  model: string;
  measurementSource: TokenMeasurementSource;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens: number | null;
  reasoningTokens: number | null;
  contextWindowMax: number | null;
  contextUtilizationPct: number | null;
  estimatedCostUsd: number | null;
  currency: string;
  confidence: number;
  createdAt: string;
}

export interface UsageSummaryDto {
  totalEvents: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalEstimatedCostUsd: number;
  byMeasurementSource: Record<TokenMeasurementSource, number>;
  byProvider: Array<{ provider: string; model: string; events: number; totalTokens: number }>;
  recentEvents: AiUsageEventDto[];
}

export interface ModelPreferenceDto {
  id: string;
  userId: string;
  taskType: TaskType;
  preferredProvider: string;
  preferredModel: string;
  updatedAt: string;
}

export interface ModelRecommendationDto {
  taskType: TaskType;
  recommendedProvider: string;
  recommendedModel: string;
  reason: string;
  confidence: number;
  evidenceCount: number;
  isUserConfigured: boolean;
  suggestedContextBudget: number;
}

export interface LearningSettingsDto {
  learningPaused: boolean;
  defaultContextBudget: number;
  compressionLevel: CompressionLevel;
}

export interface WorkspaceRecommendationDto {
  detectedTechnologies: string[];
  similarProjects: Array<{ id: string; name: string; matchedTechnologies: string[] }>;
  reusablePatterns: CrossProjectPatternDto[];
  personalPreferences: string[];
  mistakesToAvoid: string[];
  recommendedInstructions: string[];
  modelRecommendation: ModelRecommendationDto;
  suggestedContextBudget: number;
}

export interface NewSessionContextPacketDto {
  projectId: string | null;
  targetPlatform: string;
  taskType: TaskType;
  compressionLevel: CompressionLevel;
  tokenBudget: number;
  estimatedTokens: number;
  renderedContext: string;
  includedSections: string[];
  modelRecommendation: ModelRecommendationDto;
}

export const ImportAiSessionSchema = z.object({
  projectId: z.string().uuid().optional(),
  platformId: z.string().trim().min(1).max(64),
  title: z.string().trim().min(2).max(200),
  taskType: TaskTypeSchema.default('general'),
  modelUsed: z.string().trim().max(128).optional(),
  providerUsed: z.string().trim().max(64).optional(),
  rawContent: z.string().min(5).max(500000),
  unresolvedIssues: z.array(z.string().trim().min(1).max(500)).max(20).optional(),
  activeFiles: z.array(z.string().trim().min(1).max(300)).max(30).optional(),
});
export type ImportAiSessionPayload = z.infer<typeof ImportAiSessionSchema>;

export const WorkspaceRecommendationsSchema = z.object({
  languages: z.array(z.string().trim().min(1)).max(30).default([]),
  frameworks: z.array(z.string().trim().min(1)).max(30).default([]),
  databases: z.array(z.string().trim().min(1)).max(20).default([]),
  taskType: TaskTypeSchema.default('coding'),
});
export type WorkspaceRecommendationsPayload = z.infer<typeof WorkspaceRecommendationsSchema>;

export const PrepareNewSessionContextSchema = z.object({
  projectId: z.string().uuid().optional(),
  targetPlatform: z.string().trim().min(1).max(64).default('generic'),
  taskType: TaskTypeSchema.default('coding'),
  taskObjective: z.string().trim().min(3).max(2000),
  tokenBudget: z.coerce.number().int().min(400).max(32000).optional(),
  compressionLevel: CompressionLevelSchema.optional(),
});
export type PrepareNewSessionContextPayload = z.infer<typeof PrepareNewSessionContextSchema>;

export const RecordAiUsageEventSchema = z.object({
  projectId: z.string().uuid().optional(),
  sessionId: z.string().uuid().optional(),
  handoffId: z.string().uuid().optional(),
  provider: z.string().trim().min(1).max(64),
  model: z.string().trim().min(1).max(128),
  measurementSource: TokenMeasurementSourceSchema,
  inputTokens: z.coerce.number().int().min(0).nullable().optional(),
  outputTokens: z.coerce.number().int().min(0).nullable().optional(),
  cachedTokens: z.coerce.number().int().min(0).nullable().optional(),
  reasoningTokens: z.coerce.number().int().min(0).nullable().optional(),
  contextWindowMax: z.coerce.number().int().min(1).nullable().optional(),
  estimatedCostUsd: z.coerce.number().min(0).nullable().optional(),
});
export type RecordAiUsageEventPayload = z.infer<typeof RecordAiUsageEventSchema>;

export const UpsertModelPreferenceSchema = z.object({
  taskType: TaskTypeSchema,
  preferredProvider: z.string().trim().min(1).max(64),
  preferredModel: z.string().trim().min(1).max(128),
});
export type UpsertModelPreferencePayload = z.infer<typeof UpsertModelPreferenceSchema>;

export const UpdateLearningSettingsSchema = z.object({
  learningPaused: z.boolean().optional(),
  defaultContextBudget: z.coerce.number().int().min(400).max(32000).optional(),
  compressionLevel: CompressionLevelSchema.optional(),
});
export type UpdateLearningSettingsPayload = z.infer<typeof UpdateLearningSettingsSchema>;

export const ReviewCrossProjectPatternSchema = z.object({
  action: z.enum(['approve', 'reject']),
});
export type ReviewCrossProjectPatternPayload = z.infer<typeof ReviewCrossProjectPatternSchema>;
