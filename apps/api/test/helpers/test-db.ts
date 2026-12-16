/**
 * Resolves and validates the dedicated test PostgreSQL URL.
 * Refuses to return a URL that is missing or points to the development database (`contextbridge`).
 */
export function validateTestDatabaseUrl(rawUrl: string | undefined): string {
  if (!rawUrl || rawUrl.trim().length === 0) {
    throw new Error(
      'TEST_DATABASE_URL (or explicit test DATABASE_URL) is required. Refusing to run tests without an explicit test database URL.',
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid test database URL: "${rawUrl}"`);
  }

  const dbName = parsed.pathname.replace(/^\//, '').trim();
  if (!dbName) {
    throw new Error('Test database URL must include a database name (e.g. contextbridge_test).');
  }

  if (dbName === 'contextbridge' || !dbName.toLowerCase().includes('test')) {
    throw new Error(
      `REFUSING TO RUN TESTS: Database "${dbName}" is not an isolated test database. Point TEST_DATABASE_URL to a dedicated test database (e.g. "contextbridge_test").`,
    );
  }

  return rawUrl;
}

export function getRequiredTestDatabaseUrl(): string {
  return validateTestDatabaseUrl(process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL);
}
