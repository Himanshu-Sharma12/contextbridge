import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadEnvFiles } from '../src/config/load-env';

const KEYS = ['CB_TEST_ONLY_ROOT', 'CB_TEST_BOTH', 'CB_TEST_SHELL'] as const;

describe('loadEnvFiles (shared .env loading for dev, start and db:migrate)', () => {
  let apiDir = '';
  let rootDir = '';

  beforeEach(() => {
    for (const key of KEYS) delete process.env[key];
    apiDir = mkdtempSync(join(tmpdir(), 'cb-env-api-'));
    rootDir = mkdtempSync(join(tmpdir(), 'cb-env-root-'));
  });

  afterEach(() => {
    for (const key of KEYS) delete process.env[key];
    rmSync(apiDir, { recursive: true, force: true });
    rmSync(rootDir, { recursive: true, force: true });
  });

  it('loads the repo-root .env when the API directory has none', () => {
    writeFileSync(join(rootDir, '.env'), 'CB_TEST_ONLY_ROOT=from-root\n');
    loadEnvFiles([apiDir, rootDir]);
    expect(process.env.CB_TEST_ONLY_ROOT).toBe('from-root');
  });

  it('lets apps/api/.env override the root .env, while root fills the gaps', () => {
    writeFileSync(join(rootDir, '.env'), 'CB_TEST_BOTH=root\nCB_TEST_ONLY_ROOT=from-root\n');
    writeFileSync(join(apiDir, '.env'), 'CB_TEST_BOTH=api\n');
    loadEnvFiles([apiDir, rootDir]);
    expect(process.env.CB_TEST_BOTH).toBe('api');
    expect(process.env.CB_TEST_ONLY_ROOT).toBe('from-root');
  });

  it('never overrides variables already set in the process environment', () => {
    process.env.CB_TEST_SHELL = 'from-shell';
    writeFileSync(join(rootDir, '.env'), 'CB_TEST_SHELL=from-root\n');
    writeFileSync(join(apiDir, '.env'), 'CB_TEST_SHELL=from-api\n');
    loadEnvFiles([apiDir, rootDir]);
    expect(process.env.CB_TEST_SHELL).toBe('from-shell');
  });

  it('does not throw when no .env files exist', () => {
    expect(() => loadEnvFiles([apiDir, rootDir])).not.toThrow();
  });
});
