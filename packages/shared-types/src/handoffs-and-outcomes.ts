import { z } from 'zod';

export const AiHandoffProviderSchema = z.enum(['manual_copy', 'openai', 'gemini', 'ollama']);
export type AiHandoffProvider = z.infer<typeof AiHandoffProviderSchema>;

export const HandoffDeliveryStatusSchema = z.enum([
  'prepared_for_copy',
  'dispatched_confirmed',
  'dispatch_failed',
]);
export type HandoffDeliveryStatus = z.infer<typeof HandoffDeliveryStatusSchema>;

export const TaskStatusSchema = z.enum(['open', 'in_progress', 'blocked', 'completed', 'failed']);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const TaskOutcomeTypeSchema = z.enum(['success', 'partial', 'failure']);
export type TaskOutcomeType = z.infer<typeof TaskOutcomeTypeSchema>;

export interface TaskDto {
  id: string;
  userId: string;
  projectId: string;
  title: string;
  objective: string;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
}

export interface TaskHandoffDto {
  id: string;
  taskId: string;
  userId: string;
  projectId: string;
  contextPackageId: string | null;
  provider: AiHandoffProvider;
  model: string | null;
  deliveryStatus: HandoffDeliveryStatus;
  deliveryNote: string;
  externalResponseSummary: string | null;
  renderedPrompt: string;
  createdAt: string;
}

export interface TaskOutcomeDto {
  id: string;
  taskId: string;
  handoffId: string | null;
  userId: string;
  projectId: string;
  outcome: TaskOutcomeType;
  summary: string;
  failedApproach: string | null;
  errorMessage: string | null;
  workingSolution: string | null;
  lessonsLearned: string | null;
  suggestedMemoryIds: string[];
  createdAt: string;
}

export interface FailureRecordDto {
  id: string;
  userId: string;
  projectId: string;
  taskId: string;
  failedApproach: string;
  errorMessage: string;
  workingSolution: string | null;
  solutionStatus: 'unverified' | 'confirmed';
  createdAt: string;
}

export interface HandoffProviderAvailabilityDto {
  provider: AiHandoffProvider;
  configured: boolean;
  note: string;
}

export interface OverviewDashboardDto {
  profileConfigured: boolean;
  projectsCount: number;
  memoriesCount: number;
  pendingReviewMemoriesCount: number;
  handoffsCount: number;
  outcomesCount: number;
  recentActivity: Array<{
    id: string;
    action: string;
    resourceType: string;
    outcome: string;
    createdAt: string;
  }>;
}

export const CreateHandoffSchema = z.object({
  projectId: z.string().uuid(),
  contextPackageId: z.string().uuid().optional(),
  taskId: z.string().uuid().optional(),
  taskTitle: z.string().trim().min(3).max(200),
  objective: z.string().trim().min(3).max(4000),
  provider: AiHandoffProviderSchema,
  renderedPrompt: z.string().trim().min(10).max(80000),
});
export type CreateHandoffPayload = z.infer<typeof CreateHandoffSchema>;

export const RecordTaskOutcomeSchema = z.object({
  taskId: z.string().uuid(),
  handoffId: z.string().uuid().optional(),
  outcome: TaskOutcomeTypeSchema,
  summary: z.string().trim().min(5).max(3000),
  failedApproach: z.string().trim().max(2000).optional(),
  errorMessage: z.string().trim().max(2000).optional(),
  workingSolution: z.string().trim().max(2000).optional(),
  lessonsLearned: z.string().trim().max(2000).optional(),
  suggestMemories: z.boolean().default(true),
});
export type RecordTaskOutcomePayload = z.infer<typeof RecordTaskOutcomeSchema>;
