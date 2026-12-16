import { z } from 'zod';

export const ObservationStatusSchema = z.enum(['pending_review', 'approved', 'rejected']);
export type ObservationStatus = z.infer<typeof ObservationStatusSchema>;

export const GoalStatusSchema = z.enum(['active', 'completed', 'paused']);
export type GoalStatus = z.infer<typeof GoalStatusSchema>;

export interface PersonalIdentityProfileDto {
  id: string;
  userId: string;
  displayName: string | null;
  roleTitle: string | null;
  summary: string;
  primaryLanguages: string[];
  preferredStack: string[];
  tools: string[];
  confirmedInstructions: string[];
  updatedAt: string;
}

export interface WorkstyleProfileDto {
  id: string;
  userId: string;
  codingStyle: string;
  communicationStyle: string;
  reviewPreferences: string;
  updatedAt: string;
}

export interface WorkstyleObservationDto {
  id: string;
  userId: string;
  signalType: string;
  observation: string;
  sourceRef: string | null;
  status: ObservationStatus;
  classification: 'confirmed_preference' | 'repeated_pattern' | 'ai_assumption';
  occurrenceCount: number;
  confidence: number;
  createdAt: string;
  updatedAt: string;
}

export interface UserGoalDto {
  id: string;
  userId: string;
  projectId: string | null;
  title: string;
  description: string | null;
  status: GoalStatus;
  targetDate: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PersonalIntelligenceSnapshotDto {
  identity: PersonalIdentityProfileDto;
  workstyle: WorkstyleProfileDto;
  observations: WorkstyleObservationDto[];
  goals: UserGoalDto[];
}

export const UpsertPersonalProfileSchema = z.object({
  displayName: z.string().trim().max(120).optional(),
  roleTitle: z.string().trim().max(120).optional(),
  summary: z.string().trim().max(2000).optional(),
  primaryLanguages: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  preferredStack: z.array(z.string().trim().min(1).max(80)).max(40).optional(),
  tools: z.array(z.string().trim().min(1).max(80)).max(40).optional(),
  confirmedInstructions: z.array(z.string().trim().min(1).max(500)).max(30).optional(),
  codingStyle: z.string().trim().max(1000).optional(),
  communicationStyle: z.string().trim().max(1000).optional(),
  reviewPreferences: z.string().trim().max(1000).optional(),
});
export type UpsertPersonalProfilePayload = z.infer<typeof UpsertPersonalProfileSchema>;

export const ExtractProfileObservationsSchema = z.object({
  text: z.string().trim().min(10).max(20000),
  sourceRef: z.string().trim().max(255).optional(),
});
export type ExtractProfileObservationsPayload = z.infer<typeof ExtractProfileObservationsSchema>;

export const ReviewObservationSchema = z
  .object({
    action: z.enum(['approve', 'reject', 'edit']),
    editedObservation: z.string().trim().min(3).max(500).optional(),
    addAsInstruction: z.boolean().default(true),
  })
  .refine(
    (v) => v.action !== 'edit' || Boolean(v.editedObservation),
    'editedObservation is required when action is edit',
  );
export type ReviewObservationPayload = z.infer<typeof ReviewObservationSchema>;

export const CreateUserGoalSchema = z.object({
  projectId: z.string().uuid().optional(),
  title: z.string().trim().min(2).max(200),
  description: z.string().trim().max(1000).optional(),
  targetDate: z.string().datetime().optional(),
});
export type CreateUserGoalPayload = z.infer<typeof CreateUserGoalSchema>;

export const UpdateUserGoalSchema = z.object({
  title: z.string().trim().min(2).max(200).optional(),
  description: z.string().trim().max(1000).nullable().optional(),
  status: GoalStatusSchema.optional(),
});
export type UpdateUserGoalPayload = z.infer<typeof UpdateUserGoalSchema>;
