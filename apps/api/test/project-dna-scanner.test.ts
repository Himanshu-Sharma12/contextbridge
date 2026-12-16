import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type AppEnv, validateEnv } from '../src/config/env';
import { SecretScannerService } from '../src/modules/documents/security/secret-scanner.service';
import { GitIgnoreMatcher, isGitIgnored } from '../src/modules/project-dna/gitignore-matcher';
import { ProjectDnaAnalyzerService } from '../src/modules/project-dna/project-dna-analyzer.service';
import { hasSensitiveSegment, isSensitiveFileName } from '../src/modules/project-dna/sensitive-paths';

const BASE_ENV = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/unused',
  AUTH_MODE: 'dev',
  DEV_JWT_SECRET: 'scanner-test-secret-at-least-32-characters',
};

function envWithRoots(roots: string[]): AppEnv {
  return validateEnv({ ...BASE_ENV, PROJECT_SCAN_ROOTS: roots.join(',') });
}

function write(root: string, relativePath: string, content: string): void {
  const full = join(root, relativePath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

async function captureError(fn: () => unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  try {
    await fn();
  } catch (err) {
    const e = err as { getStatus?: () => number; getResponse?: () => Record<string, unknown> };
    return { status: e.getStatus?.() ?? 0, body: e.getResponse?.() ?? {} };
  }
  throw new Error('expected the call to throw');
}

describe('GitIgnoreMatcher (dependency-free .gitignore semantics)', () => {
  const ignored = (rules: string, path: string, isDir = false) =>
    isGitIgnored([{ baseDir: '', matcher: GitIgnoreMatcher.parse(rules) }], path, isDir);

  it('handles comments, blank lines, wildcards and basename patterns at any depth', () => {
    const rules = '# comment\n\n*.log\nnode_modules\n';
    expect(ignored(rules, 'debug.log')).toBe(true);
    expect(ignored(rules, 'a/b/debug.log')).toBe(true);
    expect(ignored(rules, 'a/node_modules', true)).toBe(true);
    expect(ignored(rules, 'src/index.ts')).toBe(false);
  });

  it('treats a trailing slash as directory-only', () => {
    expect(ignored('build/', 'build', true)).toBe(true);
    expect(ignored('build/', 'build', false)).toBe(false);
  });

  it('anchors patterns that contain a slash to the .gitignore directory', () => {
    expect(ignored('/dist', 'dist', true)).toBe(true);
    expect(ignored('/dist', 'src/dist', true)).toBe(false);
    expect(ignored('docs/*.md', 'docs/a.md')).toBe(true);
    expect(ignored('docs/*.md', 'docs/sub/a.md')).toBe(false);
  });

  it('supports ** in leading, middle and trailing positions', () => {
    expect(ignored('**/cache', 'a/b/cache', true)).toBe(true);
    expect(ignored('a/**/z.txt', 'a/z.txt')).toBe(true);
    expect(ignored('a/**/z.txt', 'a/b/c/z.txt')).toBe(true);
    expect(ignored('out/**', 'out/x/y.js')).toBe(true);
  });

  it('lets later negations re-include and the last matching rule win', () => {
    const rules = '*.env\n!public.env\n';
    expect(ignored(rules, 'secret.env')).toBe(true);
    expect(ignored(rules, 'public.env')).toBe(false);
  });

  it('applies the deepest nested .gitignore first, like git', () => {
    const chain = [
      { baseDir: '', matcher: GitIgnoreMatcher.parse('*.gen.ts\n') },
      { baseDir: 'pkg', matcher: GitIgnoreMatcher.parse('!keep.gen.ts\n') },
    ];
    expect(isGitIgnored(chain, 'a.gen.ts', false)).toBe(true);
    expect(isGitIgnored(chain, 'pkg/keep.gen.ts', false)).toBe(false);
    expect(isGitIgnored(chain, 'pkg/other.gen.ts', false)).toBe(true);
  });

  it('ignores malformed patterns instead of throwing', () => {
    expect(() => GitIgnoreMatcher.parse('[unterminated\n\\\n')).not.toThrow();
  });
});

describe('sensitive path rules', () => {
  it('never allows environment files, private keys or credential stores', () => {
    for (const name of ['.env', '.env.local', '.env.production', 'server.pem', 'id_rsa', 'cert.p12', '.npmrc', 'credentials.json', 'secrets.yaml', 'terraform.tfstate']) {
      expect(isSensitiveFileName(name), name).toBe(true);
    }
    for (const name of ['package.json', 'secret-scanner.service.ts', 'README.md', 'environment.ts']) {
      expect(isSensitiveFileName(name), name).toBe(false);
    }
    expect(hasSensitiveSegment('apps/api/.ssh/config')).toBe(true);
    expect(hasSensitiveSegment('apps/api/src')).toBe(false);
  });
});

describe('ProjectDnaAnalyzerService: authorized scan roots (directory-read vulnerability)', () => {
  let sandbox = '';
  let allowedRoot = '';
  let outsideDir = '';
  let analyzer: ProjectDnaAnalyzerService;

  beforeAll(() => {
    sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'cb-scan-auth-')));
    allowedRoot = join(sandbox, 'workspace');
    outsideDir = join(sandbox, 'outside');
    write(allowedRoot, 'shop/package.json', JSON.stringify({ name: 'shop', dependencies: { express: '^4' } }));
    write(allowedRoot, 'shop/secrets/keys.json', '{"apiKey":"AIzaSyA-1234567890abcdefghijklmnopqrstuv"}');
    write(allowedRoot, 'shop/notes.txt', 'plain file');
    write(outsideDir, 'package.json', JSON.stringify({ name: 'outside', dependencies: { react: '^18' } }));
    symlinkSync(outsideDir, join(allowedRoot, 'shop', 'link-to-outside'));
    analyzer = new ProjectDnaAnalyzerService(new SecretScannerService(), envWithRoots([allowedRoot]));
  });

  afterAll(() => rmSync(sandbox, { recursive: true, force: true }));

  it('is disabled by default: no configured roots means no local scanning at all', async () => {
    const disabled = new ProjectDnaAnalyzerService(new SecretScannerService(), envWithRoots([]));
    const err = await captureError(() => disabled.readLocalDirectoryReadOnly(allowedRoot));
    expect(err.status).toBe(403);
    expect(err.body.code).toBe('LOCAL_SCAN_DISABLED');
  });

  it('scans the authorized root itself and its subdirectories', async () => {
    const root = await analyzer.readLocalDirectoryReadOnly(allowedRoot);
    expect(root.canonicalPath).toBe(allowedRoot);
    const sub = await analyzer.readLocalDirectoryReadOnly(join(allowedRoot, 'shop'));
    expect(sub.label).toBe('workspace/shop');
    expect(sub.files.map((f) => f.path)).toContain('package.json');
  });

  it.each([
    ['a directory outside every root', () => outsideDir],
    ['the filesystem root', () => '/'],
    ['a system directory', () => '/etc'],
    ['a macOS system library', () => '/Library'],
    ['a parent traversal that escapes the root', () => `${allowedRoot}/../outside`],
    ['a relative path', () => 'workspace/shop'],
    ['a path containing a NUL byte', () => `${allowedRoot}/shop\0`],
    ['a regular file inside the root', () => join(allowedRoot, 'shop', 'notes.txt')],
    ['a sensitive directory inside the root', () => join(allowedRoot, 'shop', 'secrets')],
    ['a symlink inside the root pointing outside it', () => join(allowedRoot, 'shop', 'link-to-outside')],
  ])('refuses %s with the generic not-authorized error', async (_label, target) => {
    const err = await captureError(() => analyzer.readLocalDirectoryReadOnly(target()));
    expect(err.status).toBe(403);
    expect(err.body.code).toBe('LOCAL_PATH_NOT_AUTHORIZED');
  });

  it('does not reveal whether a path exists: missing and forbidden paths are indistinguishable', async () => {
    const missing = await captureError(() => analyzer.readLocalDirectoryReadOnly('/definitely/not/here'));
    const existingOutside = await captureError(() => analyzer.readLocalDirectoryReadOnly(outsideDir));
    expect(missing).toEqual(existingOutside);
  });

  it('never follows symlinks while walking an authorized directory', async () => {
    const result = await analyzer.readLocalDirectoryReadOnly(join(allowedRoot, 'shop'));
    expect(result.allPaths.some((p) => p.startsWith('link-to-outside'))).toBe(false);
    expect(result.files.some((f) => f.content.includes('"outside"'))).toBe(false);
  });

  it('rejects invalid PROJECT_SCAN_ROOTS configuration at startup', () => {
    expect(() => validateEnv({ ...BASE_ENV, PROJECT_SCAN_ROOTS: 'relative/path' })).toThrow(/PROJECT_SCAN_ROOTS/);
    expect(() => validateEnv({ ...BASE_ENV, PROJECT_SCAN_ROOTS: '/' })).toThrow(/PROJECT_SCAN_ROOTS/);
    expect(validateEnv({ ...BASE_ENV, PROJECT_SCAN_ROOTS: '/a, /b ' }).PROJECT_SCAN_ROOTS).toEqual(['/a', '/b']);
    expect(validateEnv(BASE_ENV).PROJECT_SCAN_ROOTS).toEqual([]);
  });
});

describe('ProjectDnaAnalyzerService: .gitignore handling, secrets and false positives', () => {
  let sandbox = '';
  let repo = '';
  let analyzer: ProjectDnaAnalyzerService;

  beforeAll(() => {
    sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'cb-scan-repo-')));
    repo = join(sandbox, 'sample-shop');

    write(repo, 'package.json', JSON.stringify({
      name: 'sample-shop',
      scripts: { build: 'tsc -b', test: 'vitest run', lint: 'eslint .' },
      dependencies: { express: '^4.19.0', pg: '^8.11.0', zod: '^3.23.0' },
      devDependencies: { vitest: '^2.0.0', typescript: '^5.6.0' },
    }));
    write(repo, 'tsconfig.json', '{"compilerOptions":{"strict":true}}');
    write(repo, '.gitignore', 'node_modules\ndist\n.env\n*.log\nsecrets/\ngenerated/*\n!generated/keep.ts\ntrapped/\n!trapped/x.ts\nlocal-notes.md\n');
    write(repo, '.env', 'DATABASE_URL=postgres://shop:hunter2@localhost/shop\nSTRIPE_KEY=sk_live_abcdefghijklmnopqrstuvwx\n');
    write(repo, 'README.md', '# Sample Shop\nExpress API with Postgres. The frontend is Vue (not React, not NestJS).\n## Auth\nJWT cookies.\n');
    write(repo, 'local-notes.md', '# Private notes\nsk-proj-ABCDEFGHIJKLMNOPQRSTUV12345\n');
    write(repo, 'node_modules/leftpad/index.ts', 'export const x = 1;');
    write(repo, 'dist/out.ts', 'export const built = 1;');
    write(repo, 'secrets/keys.json', '{"apiKey":"AIzaSyA-1234567890abcdefghijklmnopqrstuv"}');
    write(repo, 'certs/server.pem', '-----BEGIN PRIVATE KEY-----\nMIIBVgIBADANBgkq\n-----END PRIVATE KEY-----');
    write(repo, 'apps/api/src/routes/products.ts', 'export const products = [];');
    write(repo, 'apps/api/src/routes/orders/create.ts', 'export const create = 1;');
    write(repo, 'apps/web/src/components/Cart.tsx', 'export const Cart = () => null;');
    write(repo, 'apps/web/package.json', JSON.stringify({ dependencies: { vue: '^3.4.0' } }));
    write(repo, 'tests/products.test.ts', 'it("works", () => {});');
    write(repo, 'generated/skip.ts', 'export const g = 1;');
    write(repo, 'generated/keep.ts', 'export const k = 1;');
    write(repo, 'trapped/x.ts', 'export const x = 1;');
    write(repo, 'docker-compose.yml', 'services:\n  db:\n    image: postgres:16\n');
    write(repo, 'packages/shared/.gitignore', '*.tmp.ts\n');
    write(repo, 'packages/shared/src/util.ts', 'export const u = 1;');
    write(repo, 'packages/shared/src/scratch.tmp.ts', 'export const t = 1;');

    analyzer = new ProjectDnaAnalyzerService(new SecretScannerService(), envWithRoots([sandbox]));
  });

  afterAll(() => rmSync(sandbox, { recursive: true, force: true }));

  it('respects .gitignore (root, negation and nested files) and reports what it skipped', async () => {
    const scan = await analyzer.readLocalDirectoryReadOnly(repo);
    const paths = scan.allPaths;
    expect(paths).not.toContain('local-notes.md');
    expect(paths).not.toContain('generated/skip.ts');
    expect(paths).toContain('generated/keep.ts'); // re-included by a negation rule
    expect(paths).not.toContain('trapped/x.ts'); // git cannot re-include a file under an ignored directory
    expect(paths).not.toContain('packages/shared/src/scratch.tmp.ts'); // nested .gitignore
    expect(paths).toContain('packages/shared/src/util.ts');
    expect(scan.stats.gitignoreFilesApplied).toBe(2);
    expect(scan.stats.skippedGitignored).toBeGreaterThan(0);
  });

  it('never reads secrets, environment files, private keys or dependency/build folders', async () => {
    const scan = await analyzer.readLocalDirectoryReadOnly(repo);
    const everything = scan.files.map((f) => `${f.path}\n${f.content}`).join('\n') + scan.allPaths.join('\n');
    expect(everything).not.toContain('hunter2');
    expect(everything).not.toContain('sk_live_');
    expect(everything).not.toContain('AIzaSyA');
    expect(everything).not.toContain('sk-proj-');
    expect(everything).not.toContain('BEGIN PRIVATE KEY');
    expect(scan.allPaths.some((p) => /(^|\/)(\.env|secrets|node_modules|dist)(\/|$)/.test(p))).toBe(false);
    expect(scan.allPaths.some((p) => p.endsWith('.pem'))).toBe(false);
  });

  it('reaches deeply nested source files and derives real components (not "secrets, tests")', async () => {
    const scan = await analyzer.readLocalDirectoryReadOnly(repo);
    expect(scan.allPaths).toContain('apps/api/src/routes/orders/create.ts'); // depth 5; old limit was 3
    const analysis = analyzer.analyzeFiles(scan.files, { allPaths: scan.allPaths, stats: scan.stats });
    expect(analysis.components).toEqual(expect.arrayContaining(['apps/api', 'apps/web', 'packages/shared']));
    expect(analysis.components).not.toContain('secrets');
    expect(analysis.components).not.toContain('tests');
  });

  it('does not infer frameworks from README prose (Vue project mentioning React/NestJS)', async () => {
    const scan = await analyzer.readLocalDirectoryReadOnly(repo);
    const analysis = analyzer.analyzeFiles(scan.files, { allPaths: scan.allPaths, stats: scan.stats });
    expect(analysis.frameworks).toContain('Express');
    expect(analysis.frameworks).toContain('Vue'); // from apps/web/package.json
    expect(analysis.frameworks).not.toContain('React');
    expect(analysis.frameworks).not.toContain('NestJS');
    expect(analysis.databases).toContain('PostgreSQL');
    expect(analysis.databases).not.toContain('PostgreSQL + pgvector'); // plain postgres image
    expect(analysis.techEvidenceRefs.some((r) => r.detail.includes('from dependency "express"'))).toBe(true);
  });

  it('detects conventions and languages from the examined paths', async () => {
    const scan = await analyzer.readLocalDirectoryReadOnly(repo);
    const analysis = analyzer.analyzeFiles(scan.files, { allPaths: scan.allPaths, stats: scan.stats });
    expect(analysis.languages[0]).toBe('TypeScript');
    expect(analysis.conventions).toEqual(
      expect.arrayContaining([
        'Has automated test script',
        'Has automated test files',
        'Has lint script',
        'Tests run with Vitest',
        'TypeScript strict mode enabled',
      ]),
    );
    expect(analysis.summary).toMatch(/Respected 2 \.gitignore file/);
  });

  it('does not infer anything from documentation alone and says so', () => {
    const analysis = analyzer.analyzeFiles([
      { path: 'README.md', content: '# Notes\nWe use React, NestJS and PostgreSQL with pgvector.' },
    ]);
    expect(analysis.frameworks).toEqual([]);
    expect(analysis.databases).toEqual([]);
    expect(analysis.summary).toMatch(/No dependency manifests were found/);
  });

  it('detects stacks from non-JavaScript manifests', () => {
    const analysis = analyzer.analyzeFiles([
      { path: 'requirements.txt', content: 'fastapi==0.110\npsycopg2-binary>=2.9\n# redis\n' },
      { path: 'go.mod', content: 'module x\nrequire github.com/gin-gonic/gin v1.9.0\n' },
      { path: 'Cargo.toml', content: '[package]\nname="x"\n[dependencies]\naxum = "0.7"\n' },
      { path: 'docker-compose.yml', content: 'services:\n  v:\n    image: pgvector/pgvector:pg16\n' },
    ]);
    expect(analysis.frameworks).toEqual(expect.arrayContaining(['FastAPI', 'Gin', 'Axum']));
    expect(analysis.databases).toContain('PostgreSQL + pgvector');
    expect(analysis.databases).not.toContain('Redis'); // commented-out line is not a dependency
    expect(analysis.languages).toEqual(expect.arrayContaining(['Python', 'Go', 'Rust']));
  });

  it('keeps the scan strictly read-only', async () => {
    const before = readFileSync(join(repo, 'package.json'), 'utf8');
    const mtime = statSync(join(repo, 'package.json')).mtimeMs;
    await analyzer.readLocalDirectoryReadOnly(repo);
    expect(readFileSync(join(repo, 'package.json'), 'utf8')).toBe(before);
    expect(statSync(join(repo, 'package.json')).mtimeMs).toBe(mtime);
  });

  it('skips unreadable directories instead of failing the whole scan', async () => {
    const locked = join(repo, 'locked-dir');
    write(repo, 'locked-dir/a.ts', 'export const a = 1;');
    chmodSync(locked, 0o000);
    try {
      const scan = await analyzer.readLocalDirectoryReadOnly(repo);
      expect(scan.allPaths).toContain('package.json');
    } finally {
      chmodSync(locked, 0o755);
    }
  });
});
