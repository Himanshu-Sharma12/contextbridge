import { z } from 'zod';

export const ProjectScanTypeSchema = z.enum(['uploaded_docs', 'local_readonly', 'inline_files']);
export type ProjectScanType = z.infer<typeof ProjectScanTypeSchema>;

export const ProjectDecisionStatusSchema = z.enum(['proposed', 'accepted', 'superseded']);
export type ProjectDecisionStatus = z.infer<typeof ProjectDecisionStatusSchema>;

export interface EvidenceRefDto {
  filePath: string;
  detail: string;
  confidence?: number;
}

export interface GitRepositoryInfoDto {
  isGitRepo: boolean;
  currentBranch: string | null;
  branches: string[];
  remotes: Array<{ name: string; url: string }>;
  recentCommits: Array<{ hash: string; author: string; date: string; subject: string }>;
}

export interface DiscoveredApiRouteDto {
  method: string;
  path: string;
  filePath: string;
  framework: string;
  confidence: number;
}

export interface DiscoveredDatabaseInfoDto {
  engines: string[];
  orms: string[];
  tablesOrModels: string[];
  migrationFilesCount: number;
  evidenceRefs: EvidenceRefDto[];
}

export interface DiscoveredToolingAndCiDto {
  testFiles: string[];
  scripts: string[];
  buildTools: string[];
  ciWorkflows: Array<{ filePath: string; name: string }>;
}

export interface SecurityFindingDto {
  category: 'good_practice' | 'potential_issue';
  severity: 'info' | 'low' | 'medium' | 'high';
  title: string;
  detail: string;
  filePath: string;
}

export interface ProjectClassificationDto {
  primaryType:
    | 'full-stack'
    | 'backend'
    | 'frontend'
    | 'ai_ml'
    | 'agentic_ai'
    | 'saas'
    | 'library_cli'
    | 'unknown';
  tags: string[];
  confidence: number;
  reasons: string[];
}

export interface ArchitectureLayersDto {
  frontendModules: string[];
  backendModules: string[];
  sharedModules: string[];
}

export interface RepositoryIntelligenceDto {
  id: string;
  projectId: string;
  scanId: string;
  gitInfo: GitRepositoryInfoDto;
  classification: ProjectClassificationDto;
  architectureLayers: ArchitectureLayersDto;
  apiRoutes: DiscoveredApiRouteDto[];
  databaseInfo: DiscoveredDatabaseInfoDto;
  toolingAndCi: DiscoveredToolingAndCiDto;
  securityFindings: SecurityFindingDto[];
  incrementalStats: {
    totalFiles: number;
    reusedUnchangedFiles: number;
    newlyAnalyzedFiles: number;
  };
  evidenceRefs: EvidenceRefDto[];
  updatedAt: string;
}

export interface ProjectScanDto {
  id: string;
  projectId: string;
  scanType: ProjectScanType;
  sourceLabel: string;
  status: 'completed' | 'failed';
  filesScanned: number;
  errorMessage: string | null;
  createdAt: string;
}

export interface ProjectTechnologyProfileDto {
  id: string;
  projectId: string;
  scanId: string;
  languages: string[];
  frameworks: string[];
  databases: string[];
  dependencies: string[];
  evidenceRefs: EvidenceRefDto[];
  updatedAt: string;
}

export interface ProjectArchitectureDto {
  id: string;
  projectId: string;
  scanId: string;
  summary: string;
  components: string[];
  conventions: string[];
  evidenceRefs: EvidenceRefDto[];
  updatedAt: string;
}

export interface ProjectDecisionDto {
  id: string;
  projectId: string;
  title: string;
  context: string;
  decision: string;
  consequences: string | null;
  status: ProjectDecisionStatus;
  verificationStatus: 'verified' | 'inferred';
  sourceRefs: EvidenceRefDto[];
  createdAt: string;
  updatedAt: string;
}

export interface ProjectDnaSnapshotDto {
  projectId: string;
  latestScan: ProjectScanDto | null;
  technologyProfile: ProjectTechnologyProfileDto | null;
  architecture: ProjectArchitectureDto | null;
  repositoryIntelligence: RepositoryIntelligenceDto | null;
  decisions: ProjectDecisionDto[];
  scans: ProjectScanDto[];
}

export const AnalyzeProjectDnaSchema = z
  .object({
    mode: ProjectScanTypeSchema,
    localPath: z.string().trim().min(1).max(500).optional(),
    files: z
      .array(
        z.object({
          path: z.string().trim().min(1).max(255),
          content: z.string().max(250000),
        }),
      )
      .max(25)
      .optional(),
  })
  .superRefine((val, ctx) => {
    if (val.mode === 'local_readonly' && !val.localPath) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['localPath'],
        message: 'localPath is required for local_readonly scan',
      });
    }
    if (val.mode === 'inline_files' && (!val.files || val.files.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['files'],
        message: 'At least one file is required for inline_files scan',
      });
    }
  });
export type AnalyzeProjectDnaPayload = z.infer<typeof AnalyzeProjectDnaSchema>;

export const CreateProjectDecisionSchema = z.object({
  title: z.string().trim().min(3).max(200),
  context: z.string().trim().min(3).max(2000),
  decision: z.string().trim().min(3).max(2000),
  consequences: z.string().trim().max(2000).optional(),
  status: ProjectDecisionStatusSchema.default('accepted'),
  sourceRefs: z
    .array(
      z.object({
        filePath: z.string().trim().min(1).max(255),
        detail: z.string().trim().min(1).max(300),
      }),
    )
    .max(20)
    .default([]),
});
export type CreateProjectDecisionPayload = z.infer<typeof CreateProjectDecisionSchema>;

export const UpdateProjectDecisionSchema = z.object({
  status: ProjectDecisionStatusSchema.optional(),
  verificationStatus: z.enum(['verified', 'inferred']).optional(),
  decision: z.string().trim().min(3).max(2000).optional(),
});
export type UpdateProjectDecisionPayload = z.infer<typeof UpdateProjectDecisionSchema>;
