import { z } from 'zod';

export const ProjectStatusSchema = z.enum(['active', 'archived']);
export type ProjectStatus = z.infer<typeof ProjectStatusSchema>;

export const ProjectRoleSchema = z.enum(['owner', 'editor', 'viewer']);
export type ProjectRole = z.infer<typeof ProjectRoleSchema>;

export const AssignableProjectRoleSchema = z.enum(['editor', 'viewer']);
export type AssignableProjectRole = z.infer<typeof AssignableProjectRoleSchema>;

export const ProjectSlugSchema = z
  .string()
  .trim()
  .min(2)
  .max(140)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must contain lowercase letters, numbers, and hyphens');

export const CreateProjectSchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug: ProjectSlugSchema.optional(),
  description: z.string().trim().max(2000).optional(),
});
export type CreateProjectPayload = z.infer<typeof CreateProjectSchema>;

export const UpdateProjectSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    status: ProjectStatusSchema.optional(),
  })
  .refine(
    (val) =>
      val.name !== undefined || val.description !== undefined || val.status !== undefined,
    'At least one field must be provided for update',
  );
export type UpdateProjectPayload = z.infer<typeof UpdateProjectSchema>;

export const AddProjectMemberSchema = z
  .object({
    userId: z.string().uuid().optional(),
    email: z.string().trim().email().max(255).optional(),
    role: AssignableProjectRoleSchema,
  })
  .refine(
    (val) => Boolean(val.userId) !== Boolean(val.email),
    'Provide exactly one of userId or email',
  );
export type AddProjectMemberPayload = z.infer<typeof AddProjectMemberSchema>;

export const UpdateProjectMemberSchema = z.object({
  role: AssignableProjectRoleSchema,
});
export type UpdateProjectMemberPayload = z.infer<typeof UpdateProjectMemberSchema>;

export const TransferProjectOwnershipSchema = z.object({
  newOwnerUserId: z.string().uuid(),
});
export type TransferProjectOwnershipPayload = z.infer<typeof TransferProjectOwnershipSchema>;

export const ProjectSummarySchema = z.object({
  id: z.string().uuid(),
  ownerUserId: z.string().uuid(),
  name: z.string(),
  slug: z.string(),
  description: z.string().nullable(),
  status: ProjectStatusSchema,
  myRole: ProjectRoleSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type ProjectSummary = z.infer<typeof ProjectSummarySchema>;

export const ProjectMemberDtoSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  userId: z.string().uuid(),
  email: z.string().email(),
  displayName: z.string().nullable(),
  role: ProjectRoleSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type ProjectMemberDto = z.infer<typeof ProjectMemberDtoSchema>;
