import { z } from 'zod';

export const AuthModeSchema = z.enum(['dev', 'supabase']);
export type AuthMode = z.infer<typeof AuthModeSchema>;

export const RegisterPayloadSchema = z.object({
  email: z.string().trim().email().max(255),
  password: z.string().min(8).max(128),
  displayName: z.string().trim().min(1).max(120).optional(),
});

export type RegisterPayload = z.infer<typeof RegisterPayloadSchema>;

export const LoginPayloadSchema = z.object({
  email: z.string().trim().email().max(255),
  password: z.string().min(1).max(128),
});

export type LoginPayload = z.infer<typeof LoginPayloadSchema>;

export const AuthUserSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  displayName: z.string().nullable(),
  status: z.enum(['active', 'suspended', 'deleted']),
  roles: z.array(z.string()),
});

export type AuthUser = z.infer<typeof AuthUserSchema>;

export const AuthSessionSchema = z.object({
  accessToken: z.string().min(1),
  tokenType: z.literal('Bearer'),
  expiresInSeconds: z.number().int().positive(),
  user: AuthUserSchema,
});

export type AuthSession = z.infer<typeof AuthSessionSchema>;
