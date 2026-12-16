import { z } from 'zod';

export const CODING_DNA_CATEGORIES = [
  'language_framework',
  'naming_formatting',
  'project_structure',
  'code_organization',
  'api_database',
  'error_handling_logging',
  'testing_debugging',
  'architecture_design',
  'refactoring_workflow',
] as const;

export const CodingDnaCategorySchema = z.enum(CODING_DNA_CATEGORIES);
export type CodingDnaCategory = z.infer<typeof CodingDnaCategorySchema>;

export const CodingDnaScopeSchema = z.enum(['project', 'global']);
export type CodingDnaScope = z.infer<typeof CodingDnaScopeSchema>;

export const CodingDnaStatusSchema = z.enum([
  'inferred',
  'awaiting_review',
  'confirmed',
  'rejected',
]);
export type CodingDnaStatus = z.infer<typeof CodingDnaStatusSchema>;

export const CodingDnaAuthorshipSchema = z.enum([
  'user_authored',
  'ai_generated',
  'mixed',
  'unknown',
]);
export type CodingDnaAuthorship = z.infer<typeof CodingDnaAuthorshipSchema>;

export interface CodingPatternEvidenceDto {
  projectId: string;
  projectName: string;
  filePath: string | null;
  excerpt: string;
  signal: string;
  authorship: CodingDnaAuthorship;
  observedAt: string;
}

export interface PersonalCodingPatternDto {
  id: string;
  userId: string;
  projectId: string | null;
  projectName: string | null;
  fingerprint: string;
  category: CodingDnaCategory;
  title: string;
  description: string;
  scope: CodingDnaScope;
  status: CodingDnaStatus;
  authorship: CodingDnaAuthorship;
  confidence: number;
  observationCount: number;
  sourceProjectIds: string[];
  filePaths: string[];
  evidence: CodingPatternEvidenceDto[];
  contradictsPatternIds: string[];
  enabledForContext: boolean;
  firstObservedAt: string;
  lastObservedAt: string;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CodingPatternHistoryDto {
  id: string;
  patternId: string;
  action:
    | 'discovered'
    | 'observed'
    | 'approved'
    | 'rejected'
    | 'edited'
    | 'scope_changed'
    | 'context_toggled';
  previousState: Record<string, unknown>;
  newState: Record<string, unknown>;
  note: string;
  createdAt: string;
}

export interface CodingDnaOverviewDto {
  totalPatterns: number;
  confirmedCount: number;
  awaitingReviewCount: number;
  inferredCount: number;
  rejectedCount: number;
  globalCount: number;
  projectSpecificCount: number;
  contradictionsCount: number;
  enabledForContextCount: number;
  languages: string[];
  frameworks: string[];
  authorshipBreakdown: Record<CodingDnaAuthorship, number>;
  lastAnalyzedAt: string | null;
}

export interface PersonalCodingDnaSnapshotDto {
  overview: CodingDnaOverviewDto;
  patterns: PersonalCodingPatternDto[];
  recentlyDiscovered: PersonalCodingPatternDto[];
  projects: Array<{ id: string; name: string }>;
}

export interface AnalyzeCodingDnaResultDto {
  projectsScanned: number;
  created: number;
  updated: number;
  skippedDuplicates: number;
  contradictionsDetected: number;
}

export const AnalyzeCodingDnaSchema = z.object({
  projectId: z.string().uuid().optional(),
});
export type AnalyzeCodingDnaPayload = z.infer<typeof AnalyzeCodingDnaSchema>;

export const ReviewCodingPatternSchema = z
  .object({
    action: z.enum(['approve', 'reject', 'edit', 'set_scope', 'toggle_context']),
    title: z.string().trim().min(2).max(200).optional(),
    description: z.string().trim().min(3).max(2000).optional(),
    category: CodingDnaCategorySchema.optional(),
    scope: CodingDnaScopeSchema.optional(),
    projectId: z.string().uuid().nullable().optional(),
    enabledForContext: z.boolean().optional(),
    saveToMemory: z.boolean().optional(),
    note: z.string().trim().max(400).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.action === 'edit' && !v.title && !v.description && !v.category) {
      ctx.addIssue({
        code: 'custom',
        path: ['description'],
        message: 'Provide title, description, or category when editing a pattern',
      });
    }
    if (v.action === 'set_scope' && !v.scope) {
      ctx.addIssue({
        code: 'custom',
        path: ['scope'],
        message: 'scope is required for set_scope action',
      });
    }
    if (v.action === 'set_scope' && v.scope === 'project' && !v.projectId) {
      ctx.addIssue({
        code: 'custom',
        path: ['projectId'],
        message: 'projectId is required when setting scope to project',
      });
    }
  });
export type ReviewCodingPatternPayload = z.infer<typeof ReviewCodingPatternSchema>;
