import { Pool } from 'pg';
import { getRequiredTestDatabaseUrl } from './test-db';

export default async function setup(): Promise<void> {
  const testDbUrl = getRequiredTestDatabaseUrl();
  const pool = new Pool({ connectionString: testDbUrl, connectionTimeoutMillis: 3000 });

  try {
    await pool.query('SELECT 1');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(
      `REFUSING TO RUN TESTS: Dedicated test database is missing or unreachable (${msg}). ` +
        `Create it (e.g. CREATE DATABASE contextbridge_test;) and run migrations before running tests.`,
    );
  } finally {
    await pool.end();
  }
}
