// API development runner.
//
// Why this exists
// ---------------
// NestJS (and @nestjs/swagger) rely on `emitDecoratorMetadata` (`design:paramtypes`). tsx/esbuild
// does not emit that metadata, so `tsx watch src/main.ts` crashes during Swagger initialisation.
// The TypeScript compiler does emit it, so we:
//   1. watch-compile @contextbridge/shared-types (the API loads it from its dist/ at runtime),
//   2. watch-compile the API with tsc into dist/,
//   3. run dist/main.js, restarting it whenever tsc reports a clean recompile.
//
// Why not `node --watch`
// ----------------------
// `node --watch` restarts on *any* filesystem event for the files it loaded. On macOS, system
// agents (provenance / Spotlight / sync clients) touch the metadata of freshly generated files
// under folders such as ~/Desktop without changing their content, which made the server restart
// repeatedly with no source change. tsc compares real file changes, so we let its "Found 0
// errors" report be the single trigger for restarts.
//
// Environment variables are loaded by the API itself (src/config/dotenv-bootstrap.ts), the same
// way `pnpm start` and `pnpm db:migrate` do, so every command shares one configuration.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNodeVersion } from '../../../scripts/assert-node-version.mjs';

assertNodeVersion();

const apiRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(apiRoot, '../..');
const tscBin = createRequire(resolve(apiRoot, 'package.json')).resolve('typescript/bin/tsc');

const RESTART_DEBOUNCE_MS = 400;
const STOP_TIMEOUT_MS = 5000;
const REPORT = /Found (\d+) errors?\. Watching for file changes\./;

const children = [];
let server = null;
let shuttingDown = false;
let restartTimer = null;
let restarting = false;
let restartQueued = false;

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  clearTimeout(restartTimer);
  for (const child of [...children, server]) child?.kill('SIGTERM');
  setTimeout(() => process.exit(code), 100);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

/** Starts `tsc --watch`; resolves after the first clean compile, then calls onRecompiled on each later clean one. */
function watchCompile(label, project, onRecompiled) {
  return new Promise((resolveReady, rejectReady) => {
    const child = spawn(
      process.execPath,
      [tscBin, '-p', project, '--watch', '--preserveWatchOutput', '--noEmitOnError', '--pretty', 'false'],
      { cwd: apiRoot, stdio: ['ignore', 'pipe', 'inherit'] },
    );
    children.push(child);

    let ready = false;
    let pending = '';
    child.stdout.on('data', (chunk) => {
      process.stdout.write(`[${label}] ${chunk}`);
      pending += chunk.toString();
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        const match = REPORT.exec(line);
        if (!match) continue;
        if (match[1] !== '0') {
          // Type errors: keep the last good build running until the developer fixes them.
          continue;
        }
        if (!ready) {
          ready = true;
          resolveReady();
        } else {
          onRecompiled(label);
        }
      }
    });
    child.on('exit', (code) => {
      if (!shuttingDown) rejectReady(new Error(`[${label}] tsc exited unexpectedly (code ${code})`));
    });
  });
}

function startServer() {
  server = spawn(process.execPath, ['--enable-source-maps', 'dist/main.js'], {
    cwd: apiRoot,
    stdio: 'inherit',
    env: process.env,
  });
  const started = server;
  started.on('exit', (code, signal) => {
    if (shuttingDown || server !== started) return; // intentional stop during a restart
    if (code === 0 || signal === 'SIGTERM') return;
    console.error(`[dev] API exited (code ${code}). Waiting for the next successful compile to restart.`);
  });
}

function stopServer() {
  return new Promise((resolveStopped) => {
    const current = server;
    if (!current || current.exitCode !== null || current.signalCode !== null) {
      resolveStopped();
      return;
    }
    const force = setTimeout(() => current.kill('SIGKILL'), STOP_TIMEOUT_MS);
    current.once('exit', () => {
      clearTimeout(force);
      resolveStopped();
    });
    current.kill('SIGTERM');
  });
}

async function restartServer() {
  if (restarting) {
    restartQueued = true;
    return;
  }
  restarting = true;
  console.log('[dev] source change compiled — restarting API');
  await stopServer();
  if (!shuttingDown) startServer();
  restarting = false;
  if (restartQueued && !shuttingDown) {
    restartQueued = false;
    void restartServer();
  }
}

function scheduleRestart() {
  clearTimeout(restartTimer);
  restartTimer = setTimeout(() => void restartServer(), RESTART_DEBOUNCE_MS);
}

try {
  await Promise.all([
    watchCompile('shared-types', resolve(repoRoot, 'packages/shared-types/tsconfig.json'), scheduleRestart),
    watchCompile('api', resolve(apiRoot, 'tsconfig.build.json'), scheduleRestart),
  ]);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  shutdown(1);
}

console.log('[dev] initial compile finished — starting API');
startServer();
