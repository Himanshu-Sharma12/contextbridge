import { config as loadDotenv } from 'dotenv';
import { resolve } from 'node:path';

/**
 * Loads `.env` files so every API entry point (`pnpm dev`, `pnpm start`, `pnpm db:migrate`,
 * `pnpm db:generate`) sees the same configuration regardless of its working directory.
 *
 * Precedence, highest first:
 *   1. variables already present in the process environment (shell, CI, Docker)
 *   2. apps/api/.env   (optional, API-specific overrides)
 *   3. <repo root>/.env (the file documented in .env.example)
 *
 * dotenv never overwrites existing variables, so loading the most specific file first
 * yields exactly this order. Missing files are ignored.
 */
export function loadEnvFiles(directories: readonly string[]): void {
  for (const directory of directories) {
    loadDotenv({ path: resolve(directory, '.env') });
  }
}

export function loadEnv(): void {
  // Works from both src/config (tsx, drizzle-kit) and dist/config (compiled): two levels up.
  const apiRoot = resolve(__dirname, '../..');
  const repoRoot = resolve(apiRoot, '../..');
  loadEnvFiles([apiRoot, repoRoot]);
}
