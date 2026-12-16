import { SetMetadata } from '@nestjs/common';

export type RateLimitScope = 'ip' | 'user' | 'ip_email';

export interface RateLimitPolicy {
  name: string;
  limit: number;
  windowMs: number;
  scope: RateLimitScope;
}

export const RATE_LIMIT_POLICIES_KEY = 'contextbridge:rate-limit-policies';

/** Applies one or more route-specific limits on top of the global per-user / per-IP limit. */
export const RateLimit = (...policies: RateLimitPolicy[]) =>
  SetMetadata(RATE_LIMIT_POLICIES_KEY, policies);

const MINUTE = 60_000;

/** Global safety net applied to every request that reaches the guard. */
export const GLOBAL_USER_LIMIT = { name: 'global_user', limit: 600, windowMs: MINUTE } as const;
export const GLOBAL_IP_LIMIT = { name: 'global_ip', limit: 300, windowMs: MINUTE } as const;

export const RATE_LIMITS = {
  register: { name: 'auth_register', limit: 20, windowMs: 60 * MINUTE, scope: 'ip' },
  loginPerAccount: { name: 'auth_login_account', limit: 10, windowMs: 15 * MINUTE, scope: 'ip_email' },
  loginPerIp: { name: 'auth_login_ip', limit: 50, windowMs: 15 * MINUTE, scope: 'ip' },
  handoffCreate: { name: 'handoff_create', limit: 30, windowMs: MINUTE, scope: 'user' },
  embeddingsReembed: { name: 'embeddings_reembed', limit: 5, windowMs: MINUTE, scope: 'user' },
  projectDnaAnalyze: { name: 'project_dna_analyze', limit: 10, windowMs: MINUTE, scope: 'user' },
  documentUpload: { name: 'document_upload', limit: 60, windowMs: MINUTE, scope: 'user' },
  documentExtract: { name: 'document_extract', limit: 20, windowMs: MINUTE, scope: 'user' },
  sessionImport: { name: 'session_import', limit: 20, windowMs: MINUTE, scope: 'user' },
  learningAnalyze: { name: 'learning_analyze', limit: 10, windowMs: MINUTE, scope: 'user' },
  handoffPrepare: { name: 'handoff_prepare', limit: 20, windowMs: MINUTE, scope: 'user' },
  workingStateIngest: { name: 'working_state_ingest', limit: 120, windowMs: MINUTE, scope: 'user' },
  repositoryRefresh: { name: 'repository_refresh', limit: 20, windowMs: MINUTE, scope: 'user' },
  workflowPreview: { name: 'workflow_preview', limit: 10, windowMs: MINUTE, scope: 'user' },
  workflowExport: { name: 'workflow_export', limit: 15, windowMs: MINUTE, scope: 'user' },
  usageRecord: { name: 'usage_record', limit: 240, windowMs: MINUTE, scope: 'user' },
  usageImport: { name: 'usage_import', limit: 20, windowMs: MINUTE, scope: 'user' },
  usageAnalytics: { name: 'usage_analytics', limit: 60, windowMs: MINUTE, scope: 'user' },
} as const satisfies Record<string, RateLimitPolicy>;

/** Stricter budget for calls that spend a server-side provider API key (OpenAI / Gemini). */
export const EXTERNAL_DISPATCH_LIMIT = { name: 'ai_dispatch', limit: 10, windowMs: 10 * MINUTE } as const;
