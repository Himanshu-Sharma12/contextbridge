import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getRequiredTestDatabaseUrl } from './helpers/test-db';

/**
 * Regression test for the `pnpm dev` crash.
 *
 * NestJS + @nestjs/swagger need `emitDecoratorMetadata`. tsx/esbuild does not emit it, which made
 * the API crash on boot with "Cannot read properties of undefined (reading '0')" whenever Swagger
 * was enabled (NODE_ENV=development). The other suites run with NODE_ENV=test, where Swagger is
 * disabled, so they could not catch it.
 *
 * This test compiles the API with the real TypeScript compiler (the same way `pnpm dev` and
 * `pnpm build` do), boots the compiled entrypoint exactly like production bootstrap does with
 * NODE_ENV=development, and verifies the server is up and the OpenAPI document was generated.
 */
const apiRoot = resolve(__dirname, '..');
const repoRoot = resolve(apiRoot, '../..');
const requireFromApi = createRequire(resolve(apiRoot, 'package.json'));
const tscBin = requireFromApi.resolve('typescript/bin/tsc');

const DATABASE_URL = getRequiredTestDatabaseUrl();

function getFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

function compile(project: string, outDir?: string): void {
  const args = [tscBin, '-p', project, ...(outDir ? ['--outDir', outDir] : [])];
  const result = spawnSync(process.execPath, args, { cwd: apiRoot, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`tsc failed for ${project}:\n${result.stdout}\n${result.stderr}`);
  }
}

describe('Dev startup with Swagger enabled (compiled, decorator metadata preserved)', () => {
  let outDir = '';
  let server: ChildProcess | undefined;
  let output = '';
  let baseUrl = '';

  beforeAll(async () => {
    // The API loads @contextbridge/shared-types from its dist/ at runtime.
    if (!existsSync(resolve(repoRoot, 'packages/shared-types/dist/index.js'))) {
      compile(resolve(repoRoot, 'packages/shared-types/tsconfig.json'));
    }

    outDir = mkdtempSync(join(tmpdir(), 'contextbridge-api-startup-'));
    compile('tsconfig.build.json', outDir);

    const port = await getFreePort();
    baseUrl = `http://127.0.0.1:${port}`;

    server = spawn(process.execPath, [join(outDir, 'main.js')], {
      cwd: apiRoot,
      env: {
        ...process.env,
        NODE_ENV: 'development', // the only mode in which Swagger is initialised
        PORT: String(port),
        DATABASE_URL,
        AUTH_MODE: 'dev',
        DEV_JWT_SECRET: 'startup-test-secret-at-least-32-characters-long',
        CORS_ORIGIN: 'http://localhost:5173',
        LOG_LEVEL: 'info',
        // outDir lives outside the repo, so point module resolution at the API's dependencies.
        NODE_PATH: resolve(apiRoot, 'node_modules'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const collect = (chunk: Buffer) => {
      output += chunk.toString();
    };
    server.stdout?.on('data', collect);
    server.stderr?.on('data', collect);

    await new Promise<void>((resolveReady, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`API did not start within 45s. Output:\n${output}`)),
        45_000,
      );
      const poll = setInterval(() => {
        if (output.includes('ContextBridge API listening')) {
          clearTimeout(timer);
          clearInterval(poll);
          resolveReady();
        }
      }, 100);
      server?.once('exit', (code) => {
        clearTimeout(timer);
        clearInterval(poll);
        reject(new Error(`API exited during startup (code ${code}). Output:\n${output}`));
      });
    });
  }, 120_000);

  afterAll(() => {
    server?.kill('SIGTERM');
    if (outDir) {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it('boots without Swagger metadata errors and serves liveness', async () => {
    expect(output).not.toContain('Cannot read properties of undefined');
    const res = await fetch(`${baseUrl}/api/v1/health/live`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { status: string } };
    expect(body.data.status).toBe('ok');
  });

  it('generates the OpenAPI document for all routes', async () => {
    const res = await fetch(`${baseUrl}/api/docs-json`);
    expect(res.status).toBe(200);
    const doc = (await res.json()) as { paths: Record<string, unknown> };
    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining([
        '/api/v1/auth/login',
        '/api/v1/auth/register',
        '/api/v1/users/me/preferences',
      ]),
    );
  });
});
