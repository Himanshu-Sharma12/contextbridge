import { z } from 'zod';

export const EmbeddingProviderConfigSchema = z.enum([
  'disabled',
  'openai',
  'gemini',
  'ollama',
  'test',
]);
export type EmbeddingProviderConfig = z.infer<typeof EmbeddingProviderConfigSchema>;

export const ActiveEmbeddingProviderSchema = z.enum(['openai', 'gemini', 'ollama', 'test']);
export type ActiveEmbeddingProvider = z.infer<typeof ActiveEmbeddingProviderSchema>;

export const MemoryEmbeddingStatusSchema = z.enum(['active', 'failed', 'invalidated']);
export type MemoryEmbeddingStatus = z.infer<typeof MemoryEmbeddingStatusSchema>;

export interface EmbeddingConfigDto {
  enabled: boolean;
  provider: EmbeddingProviderConfig;
  model: string | null;
  dimensions: number | null;
}

/**
 * Metadata-only representation of a memory embedding.
 * Raw embedding vectors are intentionally excluded from ordinary API responses.
 */
export interface MemoryEmbeddingMetadataDto {
  id: string;
  memoryId: string;
  provider: string;
  model: string;
  dimensions: number;
  contentHash: string;
  status: MemoryEmbeddingStatus;
  attempts: number;
  lastError: string | null;
  lastAttemptAt: string;
  invalidatedAt: string | null;
  createdAt: string;
  updatedAt: string;
  matchesActiveConfig: boolean;
}

export const ReembedMemoriesSchema = z.object({
  projectId: z.string().uuid().optional(),
  memoryIds: z.array(z.string().uuid()).max(100).optional(),
  force: z.boolean().default(false),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type ReembedMemoriesPayload = z.infer<typeof ReembedMemoriesSchema>;

export interface IncompatibleEmbeddingSummaryDto {
  provider: string;
  model: string;
  dimensions: number;
  activeCount: number;
}

export interface IncompatibleEmbeddingsReportDto {
  activeConfig: EmbeddingConfigDto;
  incompatibleGroups: IncompatibleEmbeddingSummaryDto[];
  totalIncompatibleActive: number;
}

export interface ReembedResultDto {
  activeConfig: EmbeddingConfigDto;
  processed: number;
  generated: number;
  skippedUnchanged: number;
  failed: number;
}
