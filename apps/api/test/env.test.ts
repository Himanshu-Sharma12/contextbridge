import { describe, expect, it } from 'vitest';
import { validateEnv } from '../src/config/env';
import { validateTestDatabaseUrl } from './helpers/test-db';

const VALID_DEV_ENV = {
  NODE_ENV: 'development',
  PORT: '3001',
  DATABASE_URL: 'postgresql://contextbridge:contextbridge_dev_password@127.0.0.1:5432/contextbridge_test',
  AUTH_MODE: 'dev',
  DEV_JWT_SECRET: 'dev-secret-at-least-32-characters-long',
  CORS_ORIGIN: 'http://localhost:5173',
};

describe('validateEnv', () => {
  it('accepts a valid development configuration', () => {
    const parsed = validateEnv(VALID_DEV_ENV);
    expect(parsed.NODE_ENV).toBe('development');
    expect(parsed.PORT).toBe(3001);
    expect(parsed.AUTH_MODE).toBe('dev');
  });

  it('rejects AUTH_MODE=dev when NODE_ENV=production', () => {
    expect(() =>
      validateEnv({
        ...VALID_DEV_ENV,
        NODE_ENV: 'production',
        AUTH_MODE: 'dev',
      }),
    ).toThrow(/AUTH_MODE=dev is strictly prohibited when NODE_ENV=production/);
  });

  it('accepts NODE_ENV=production with AUTH_MODE=supabase', () => {
    const parsed = validateEnv({
      NODE_ENV: 'production',
      PORT: '3001',
      DATABASE_URL: 'postgresql://user:pass@db.internal:5432/contextbridge',
      AUTH_MODE: 'supabase',
      CORS_ORIGIN: 'https://app.contextbridge.local',
    });
    expect(parsed.NODE_ENV).toBe('production');
    expect(parsed.AUTH_MODE).toBe('supabase');
  });

  it('rejects missing or invalid DATABASE_URL', () => {
    expect(() =>
      validateEnv({
        ...VALID_DEV_ENV,
        DATABASE_URL: 'mysql://localhost:3306/db',
      }),
    ).toThrow(/DATABASE_URL/);
  });

  it('rejects short DEV_JWT_SECRET in dev auth mode', () => {
    expect(() =>
      validateEnv({
        ...VALID_DEV_ENV,
        DEV_JWT_SECRET: 'too-short',
      }),
    ).toThrow(/DEV_JWT_SECRET/);
  });

  it('refuses missing or development database URLs in test runner guard', () => {
    expect(() => validateTestDatabaseUrl(undefined)).toThrow(/TEST_DATABASE_URL/);
    expect(() =>
      validateTestDatabaseUrl('postgresql://contextbridge:pass@127.0.0.1:5432/contextbridge'),
    ).toThrow(/REFUSING TO RUN TESTS/);
    expect(
      validateTestDatabaseUrl('postgresql://contextbridge:pass@127.0.0.1:5432/contextbridge_test'),
    ).toContain('contextbridge_test');
  });
});
