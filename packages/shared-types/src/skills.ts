import { z } from 'zod';

export type SkillSource = 'project' | 'workspace' | 'gemini_global' | 'agents_global';

export interface SkillReferenceDto {
  name: string;
  content: string;
}

export interface SkillSummaryDto {
  slug: string;
  name: string;
  description: string;
  license: string | null;
  source: SkillSource;
  path: string;
  hasReferences: boolean;
  referenceFiles: string[];
  tags: string[];
  executable: boolean;
  lineCount: number;
}

export interface SkillDetailDto extends SkillSummaryDto {
  content: string;
  body: string;
  references: SkillReferenceDto[];
}

export interface SkillRecommendationDto {
  slug: string;
  name: string;
  description: string;
  score: number;
  matchReason: string;
  source: SkillSource;
  executable: boolean;
}

export interface SkillDiagnosticFindingDto {
  severity: 'error' | 'warning' | 'info';
  message: string;
  file?: string;
  line?: number;
}

export interface SkillDiagnosticResultDto {
  skillSlug: string;
  projectId: string;
  targetPath: string;
  ok: boolean;
  summary: string;
  score: number | null;
  findings: SkillDiagnosticFindingDto[];
  rawOutput: string;
  ranAt: string;
}

export const RecommendSkillsSchema = z.object({
  query: z.string().trim().min(2).max(2000),
  projectId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(20).default(5),
});
export type RecommendSkillsPayload = z.infer<typeof RecommendSkillsSchema>;

export const RunSkillCheckSchema = z.object({
  projectId: z.string().uuid(),
  scope: z.enum(['changed', 'full']).default('changed'),
});
export type RunSkillCheckPayload = z.infer<typeof RunSkillCheckSchema>;
