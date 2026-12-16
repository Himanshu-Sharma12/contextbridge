import { z } from 'zod';

export const TargetPlatformSchema = z.enum([
  'claude_md',
  'agents_md',
  'cursor_rules',
  'copilot_instructions',
  'generic_prompt',
]);
export type TargetPlatform = z.infer<typeof TargetPlatformSchema>;

export const ContextItemTypeSchema = z.enum([
  'personal_profile',
  'personal_instruction',
  'coding_dna',
  'project_dna',
  'project_decision',
  'memory',
]);
export type ContextItemType = z.infer<typeof ContextItemTypeSchema>;

export interface ContextQualityBreakdownDto {
  completeness: number;
  relevance: number;
  freshness: number;
  deduplication: number;
  constraintsCoverage: number;
  reasoning: string[];
}

export interface ContextPackageItemDto {
  id: string;
  itemType: ContextItemType;
  referenceId: string | null;
  title: string;
  content: string;
  sourceLabel: string;
  relevanceScore: number;
  included: boolean;
  inclusionReason: string;
}

export interface ContextPackageDto {
  id: string;
  userId: string;
  projectId: string;
  taskTitle: string;
  queryText: string;
  targetPlatform: TargetPlatform;
  tokenBudget: number;
  estimatedTokens: number;
  qualityScore: number;
  qualityBreakdown: ContextQualityBreakdownDto;
  compiledContext: string;
  compiledInstructions: string;
  items: ContextPackageItemDto[];
  createdAt: string;
  updatedAt: string;
}

export const GenerateContextPackageSchema = z.object({
  projectId: z.string().uuid(),
  taskTitle: z.string().trim().min(3).max(200),
  queryText: z.string().trim().min(5).max(4000),
  targetPlatform: TargetPlatformSchema.default('generic_prompt'),
  tokenBudget: z.coerce.number().int().min(400).max(16000).default(3000),
  skillSlugs: z.array(z.string().trim().min(1).max(100)).max(10).optional(),
});
export type GenerateContextPackagePayload = z.infer<typeof GenerateContextPackageSchema>;

export const UpdateContextPackageSchema = z
  .object({
    compiledContext: z.string().trim().min(10).max(60000).optional(),
    compiledInstructions: z.string().trim().min(10).max(30000).optional(),
  })
  .refine(
    (v) => v.compiledContext !== undefined || v.compiledInstructions !== undefined,
    'Provide compiledContext or compiledInstructions to update',
  );
export type UpdateContextPackagePayload = z.infer<typeof UpdateContextPackageSchema>;
