import { isAbsolute, resolve } from 'node:path';
import { z } from 'zod';

/**
 * Parses PROJECT_SCAN_ROOTS: a comma-separated list of absolute directories under which the
 * read-only local project analyzer may operate. Empty/unset means local scanning is disabled.
 */
const ScanRootsSchema = z
  .string()
  .optional()
  .transform((raw, ctx): string[] => {
    const entries = (raw ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    for (const entry of entries) {
      if (entry.includes('\0') || !isAbsolute(entry) || resolve(entry) === resolve('/')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'PROJECT_SCAN_ROOTS entries must be absolute directories other than the filesystem root',
        });
        return z.NEVER;
      }
    }
    return entries.map((entry) => resolve(entry));
  });

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    DATABASE_URL: z
      .string()
      .min(1, 'DATABASE_URL is required')
      .refine(
        (val) => val.startsWith('postgres://') || val.startsWith('postgresql://'),
        'DATABASE_URL must be a valid PostgreSQL connection URI',
      ),
    AUTH_MODE: z.enum(['dev', 'supabase']).default('dev'),
    DEV_JWT_SECRET: z.string().optional(),
    CORS_ORIGIN: z.string().min(1).default('http://localhost:5173'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    DOCUMENT_STORAGE_DIR: z
      .string()
      .min(1)
      .default(resolve(process.cwd(), '.local-storage/documents')),
    EMBEDDING_PROVIDER: z
      .enum(['disabled', 'openai', 'gemini', 'ollama', 'test'])
      .default('disabled'),
    EMBEDDING_MODEL: z.string().trim().min(1).optional(),
    EMBEDDING_DIMENSIONS: z.coerce.number().int().min(1).max(16000).optional(),
    EMBEDDING_TIMEOUT_MS: z.coerce.number().int().min(500).max(60000).default(10000),
    EMBEDDING_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
    PROJECT_SCAN_ROOTS: ScanRootsSchema,
    RATE_LIMIT_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((value) => value === 'true'),
    /**
     * Allows the workflow export to write report files into `<linked repository>/contextbridge/`.
     * Off by default: repository scanning stays read-only, and writing needs this explicit opt-in
     * in addition to the user's per-file confirmation.
     */
    PROJECT_EXPORT_WRITE_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    OPENAI_API_KEY: z.string().trim().min(1).optional(),
    GEMINI_API_KEY: z.string().trim().min(1).optional(),
    OLLAMA_BASE_URL: z.string().url().default('http://127.0.0.1:11434'),
    OLLAMA_TIMEOUT_MS: z.coerce.number().int().min(500).max(120000).default(15000),
    OLLAMA_CHAT_MODEL: z.string().trim().min(1).optional(),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && env.AUTH_MODE === 'dev') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['AUTH_MODE'],
        message: 'AUTH_MODE=dev is strictly prohibited when NODE_ENV=production',
      });
    }

    if (env.AUTH_MODE === 'dev' && (!env.DEV_JWT_SECRET || env.DEV_JWT_SECRET.length < 32)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['DEV_JWT_SECRET'],
        message: 'DEV_JWT_SECRET must be at least 32 characters when AUTH_MODE=dev',
      });
    }

    if (env.EMBEDDING_PROVIDER === 'test' && env.NODE_ENV !== 'test') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['EMBEDDING_PROVIDER'],
        message: 'EMBEDDING_PROVIDER=test is strictly prohibited outside NODE_ENV=test',
      });
    }

    if (
      env.EMBEDDING_PROVIDER === 'openai' ||
      env.EMBEDDING_PROVIDER === 'gemini' ||
      env.EMBEDDING_PROVIDER === 'ollama'
    ) {
      if (!env.EMBEDDING_MODEL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['EMBEDDING_MODEL'],
          message: `EMBEDDING_MODEL is required when EMBEDDING_PROVIDER=${env.EMBEDDING_PROVIDER}`,
        });
      }
      if (!env.EMBEDDING_DIMENSIONS) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['EMBEDDING_DIMENSIONS'],
          message: `EMBEDDING_DIMENSIONS is required when EMBEDDING_PROVIDER=${env.EMBEDDING_PROVIDER}`,
        });
      }
    }

    if (env.EMBEDDING_PROVIDER === 'openai' && !env.OPENAI_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['OPENAI_API_KEY'],
        message: 'OPENAI_API_KEY is required when EMBEDDING_PROVIDER=openai',
      });
    }

    if (env.EMBEDDING_PROVIDER === 'gemini' && !env.GEMINI_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['GEMINI_API_KEY'],
        message: 'GEMINI_API_KEY is required when EMBEDDING_PROVIDER=gemini',
      });
    }
  });

export type AppEnv = z.infer<typeof EnvSchema>;

/**
 * Parses and validates runtime environment variables.
 * Throws a descriptive error (without leaking secret values) if validation fails.
 */
export function validateEnv(rawEnv: Record<string, string | undefined> = process.env): AppEnv {
  const result = EnvSchema.safeParse(rawEnv);
  if (!result.success) {
    const formatted = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }
  return result.data;
}
