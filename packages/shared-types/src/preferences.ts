import { z } from 'zod';

export const ExplanationDepthSchema = z.enum(['beginner', 'intermediate', 'advanced']);
export type ExplanationDepth = z.infer<typeof ExplanationDepthSchema>;

export const ThemePreferenceSchema = z.enum(['system', 'light', 'dark']);
export type ThemePreference = z.infer<typeof ThemePreferenceSchema>;

export const PrivacySettingsSchema = z.object({
  allowWorkstyleObservation: z.boolean().default(true),
  requireApprovalForMemoryPromotion: z.boolean().default(true),
  redactDetectedSecretsOnImport: z.boolean().default(true),
});

export type PrivacySettings = z.infer<typeof PrivacySettingsSchema>;

export const UserPreferencesSchema = z.object({
  defaultExplanationDepth: ExplanationDepthSchema,
  theme: ThemePreferenceSchema,
  privacySettings: PrivacySettingsSchema,
});

export type UserPreferences = z.infer<typeof UserPreferencesSchema>;

export const UpdateUserPreferencesSchema = z.object({
  defaultExplanationDepth: ExplanationDepthSchema.optional(),
  theme: ThemePreferenceSchema.optional(),
  privacySettings: PrivacySettingsSchema.partial().optional(),
});

export type UpdateUserPreferences = z.infer<typeof UpdateUserPreferencesSchema>;
