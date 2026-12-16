import { z } from 'zod';

export const ApiMetaSchema = z.object({
  requestId: z.string().min(1),
  timestamp: z.string().datetime(),
});

export type ApiMeta = z.infer<typeof ApiMetaSchema>;

export const PaginationMetaSchema = z.object({
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1).max(100),
  totalItems: z.number().int().min(0),
  totalPages: z.number().int().min(0),
});

export type PaginationMeta = z.infer<typeof PaginationMetaSchema>;

export interface ApiResponse<T> {
  data: T;
  meta: ApiMeta;
}

export interface PaginatedResponse<T> {
  data: T[];
  meta: ApiMeta & { pagination: PaginationMeta };
}

export const ApiErrorDetailSchema = z.object({
  field: z.string().optional(),
  reason: z.string().min(1),
});

export type ApiErrorDetail = z.infer<typeof ApiErrorDetailSchema>;

export const ApiErrorSchema = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
  details: z.array(ApiErrorDetailSchema).optional(),
  requestId: z.string().min(1),
});

export type ApiError = z.infer<typeof ApiErrorSchema>;

export const ApiErrorResponseSchema = z.object({
  error: ApiErrorSchema,
});

export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;

export const HealthLiveSchema = z.object({
  status: z.literal('ok'),
  service: z.literal('contextbridge-api'),
  uptimeSeconds: z.number().nonnegative(),
});

export type HealthLive = z.infer<typeof HealthLiveSchema>;

export const HealthReadySchema = z.object({
  status: z.enum(['ready', 'degraded']),
  database: z.enum(['up', 'down']),
  pgvector: z.enum(['installed', 'missing', 'unknown']),
});

export type HealthReady = z.infer<typeof HealthReadySchema>;
