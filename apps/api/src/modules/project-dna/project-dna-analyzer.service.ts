import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { lstatSync, realpathSync } from 'node:fs';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import type { EvidenceRefDto } from '@contextbridge/shared-types';
import { APP_ENV, type AppEnv } from '../../config/tokens';
import { SecretScannerService } from '../documents/security/secret-scanner.service';
import { GitIgnoreMatcher, type ScopedGitIgnore, isGitIgnored } from './gitignore-matcher';
import {
  hasSensitiveSegment,
  isSensitiveDirectoryName,
  isSensitiveFileName,
} from './sensitive-paths';

export interface AnalyzedFileInput {
  path: string;
  content: string;
}

export interface LocalScanStats {
  directoriesVisited: number;
  pathsConsidered: number;
  filesRead: number;
  gitignoreFilesApplied: number;
  skippedGitignored: number;
  skippedSensitive: number;
  skippedGenerated: number;
  /** True when a safety limit (directories, files, bytes or time) stopped the walk early. */
  truncated: boolean;
}

export interface LocalScanResult {
  canonicalPath: string;
  /** Path label safe to show to project members: authorized-root name + relative path. */
  label: string;
  files: AnalyzedFileInput[];
  allPaths: string[];
  stats: LocalScanStats;
}

export interface AnalysisContext {
  /** Every interesting relative path examined (including files whose content was not read). */
  allPaths?: string[];
  stats?: LocalScanStats;
}

export interface ProjectAnalysisOutput {
  filesScanned: number;
  languages: string[];
  frameworks: string[];
  databases: string[];
  dependencies: string[];
  summary: string;
  components: string[];
  conventions: string[];
  techEvidenceRefs: EvidenceRefDto[];
  archEvidenceRefs: EvidenceRefDto[];
}

// ---------------------------------------------------------------------------------------------
// Scan limits and exclusion rules
// ---------------------------------------------------------------------------------------------

const MAX_DEPTH = 8;
const MAX_DIRECTORIES = 2000;
const MAX_PATHS_CONSIDERED = 5000;
const MAX_FILES_READ = 200;
const MAX_FILE_BYTES = 128 * 1024;
const MAX_TOTAL_BYTES = 1_500_000;
const MAX_GITIGNORE_BYTES = 64 * 1024;
const MAX_SCAN_MILLISECONDS = 10_000;

/** Dependency, build-output and tooling directories that are never scanned. */
const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  'target',
  'vendor',
  'coverage',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  '.cache',
  '.parcel-cache',
  '.gradle',
  '.idea',
  '.local-storage',
  '__pycache__',
  '.venv',
  'venv',
]);

/** Defence in depth: even inside an authorized root these locations are refused. */
const FORBIDDEN_ROOT_PREFIXES = [
  '/etc',
  '/usr',
  '/bin',
  '/sbin',
  '/System',
  '/Library',
  '/private/etc',
];

const CODE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.vue',
  '.svelte',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.rb',
  '.php',
  '.cs',
  '.swift',
  '.sql',
  '.sh',
]);
const DOC_AND_CONFIG_EXTENSIONS = new Set(['.md', '.json', '.yml', '.yaml', '.toml']);
const NAMED_FILES = new Set(['dockerfile', 'makefile', '.nvmrc']);

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  '.ts': 'TypeScript',
  '.tsx': 'TypeScript',
  '.js': 'JavaScript',
  '.jsx': 'JavaScript',
  '.mjs': 'JavaScript',
  '.cjs': 'JavaScript',
  '.py': 'Python',
  '.go': 'Go',
  '.rs': 'Rust',
  '.java': 'Java',
  '.kt': 'Kotlin',
  '.rb': 'Ruby',
  '.php': 'PHP',
  '.cs': 'C#',
  '.swift': 'Swift',
  '.sql': 'SQL',
  '.sh': 'Shell',
};

/** Files whose content is read (everything else is examined by path only). */
function isReadableManifest(lowerName: string): boolean {
  return (
    lowerName === 'package.json' ||
    /^tsconfig(\.[\w-]+)?\.json$/.test(lowerName) ||
    lowerName === 'pyproject.toml' ||
    /^requirements([\w.-]*)\.txt$/.test(lowerName) ||
    lowerName === 'go.mod' ||
    lowerName === 'cargo.toml' ||
    /^(docker-)?compose([\w.-]*)\.ya?ml$/.test(lowerName) ||
    lowerName === 'dockerfile' ||
    lowerName === '.nvmrc'
  );
}

function isMarkdown(lowerName: string): boolean {
  return lowerName.endsWith('.md');
}

function isGeneratedFile(lowerName: string): boolean {
  return (
    lowerName === 'package-lock.json' ||
    lowerName === 'pnpm-lock.yaml' ||
    lowerName === 'yarn.lock' ||
    lowerName.endsWith('.lock') ||
    lowerName.endsWith('.min.js') ||
    lowerName.endsWith('.d.ts') ||
    lowerName.endsWith('.map') ||
    lowerName.endsWith('.snap') ||
    /\.generated\./.test(lowerName)
  );
}

function extensionOf(lowerName: string): string {
  const dot = lowerName.lastIndexOf('.');
  return dot <= 0 ? '' : lowerName.slice(dot);
}

function isInteresting(lowerName: string): boolean {
  const ext = extensionOf(lowerName);
  return (
    CODE_EXTENSIONS.has(ext) ||
    DOC_AND_CONFIG_EXTENSIONS.has(ext) ||
    NAMED_FILES.has(lowerName) ||
    isReadableManifest(lowerName)
  );
}

/** Lower score = read first. */
function readPriority(lowerName: string, relativePath: string, depth: number): number {
  if (isReadableManifest(lowerName)) return depth;
  if (lowerName.startsWith('readme')) return 20 + depth;
  const lowerPath = relativePath.toLowerCase();
  if (
    lowerPath.includes('controller') ||
    lowerPath.includes('route') ||
    lowerPath.includes('router') ||
    lowerPath.includes('schema') ||
    lowerPath.includes('migration') ||
    lowerPath.includes('.github/workflows') ||
    lowerName.endsWith('.sql') ||
    lowerName.endsWith('.prisma') ||
    lowerName.endsWith('.yml') ||
    lowerName.endsWith('.yaml') ||
    lowerName.startsWith('.env.') ||
    lowerName === 'main.ts' ||
    lowerName === 'main.py' ||
    lowerName === 'app.ts' ||
    lowerName === 'app.py' ||
    lowerName === 'server.ts' ||
    lowerName === 'server.js'
  ) {
    return 30 + depth;
  }
  return 40 + depth;
}

// ---------------------------------------------------------------------------------------------
// Technology detection tables (dependency manifests only — never prose)
// ---------------------------------------------------------------------------------------------

const NPM_FRAMEWORKS: Record<string, string> = {
  '@nestjs/core': 'NestJS',
  react: 'React',
  next: 'Next.js',
  vue: 'Vue',
  nuxt: 'Nuxt',
  svelte: 'Svelte',
  '@sveltejs/kit': 'SvelteKit',
  '@angular/core': 'Angular',
  'solid-js': 'SolidJS',
  astro: 'Astro',
  '@remix-run/react': 'Remix',
  express: 'Express',
  fastify: 'Fastify',
  koa: 'Koa',
  hono: 'Hono',
  vite: 'Vite',
  webpack: 'Webpack',
  tailwindcss: 'Tailwind CSS',
  'drizzle-orm': 'Drizzle ORM',
  prisma: 'Prisma',
  '@prisma/client': 'Prisma',
  typeorm: 'TypeORM',
  sequelize: 'Sequelize',
  mongoose: 'Mongoose',
  knex: 'Knex',
  electron: 'Electron',
  '@tanstack/react-query': 'TanStack Query',
  '@xyflow/react': 'React Flow',
  reactflow: 'React Flow',
};

const NPM_DATABASES: Record<string, string> = {
  pg: 'PostgreSQL',
  postgres: 'PostgreSQL',
  '@neondatabase/serverless': 'PostgreSQL',
  pgvector: 'PostgreSQL + pgvector',
  mysql2: 'MySQL',
  mysql: 'MySQL',
  mongodb: 'MongoDB',
  mongoose: 'MongoDB',
  redis: 'Redis',
  ioredis: 'Redis',
  'better-sqlite3': 'SQLite',
  sqlite3: 'SQLite',
};

const NPM_TEST_RUNNERS: Record<string, string> = {
  vitest: 'Vitest',
  jest: 'Jest',
  mocha: 'Mocha',
  '@playwright/test': 'Playwright',
  playwright: 'Playwright',
  cypress: 'Cypress',
};

const PYTHON_FRAMEWORKS: Record<string, string> = {
  django: 'Django',
  flask: 'Flask',
  fastapi: 'FastAPI',
  sqlalchemy: 'SQLAlchemy',
};
const PYTHON_DATABASES: Record<string, string> = {
  psycopg: 'PostgreSQL',
  psycopg2: 'PostgreSQL',
  'psycopg2-binary': 'PostgreSQL',
  asyncpg: 'PostgreSQL',
  pymongo: 'MongoDB',
  redis: 'Redis',
};

const GO_MODULES: Array<{ match: string; framework?: string; database?: string }> = [
  { match: 'github.com/gin-gonic/gin', framework: 'Gin' },
  { match: 'github.com/labstack/echo', framework: 'Echo' },
  { match: 'github.com/gofiber/fiber', framework: 'Fiber' },
  { match: 'gorm.io/gorm', framework: 'GORM' },
  { match: 'github.com/jackc/pgx', database: 'PostgreSQL' },
  { match: 'github.com/lib/pq', database: 'PostgreSQL' },
  { match: 'go.mongodb.org/mongo-driver', database: 'MongoDB' },
  { match: 'github.com/redis/go-redis', database: 'Redis' },
];

const RUST_FRAMEWORKS: Record<string, string> = {
  'actix-web': 'Actix Web',
  axum: 'Axum',
  rocket: 'Rocket',
  diesel: 'Diesel',
};
const RUST_DATABASES: Record<string, string> = {
  'tokio-postgres': 'PostgreSQL',
  redis: 'Redis',
  mongodb: 'MongoDB',
};

const CONTAINER_IMAGE_DATABASES: Array<{ pattern: RegExp; database: string }> = [
  { pattern: /(?:^|[\s"'/:])pgvector(?:\/pgvector)?\b/i, database: 'PostgreSQL + pgvector' },
  { pattern: /(?:^|[\s"'/:])postgres(?:ql)?\b/i, database: 'PostgreSQL' },
  { pattern: /(?:^|[\s"'/:])(?:mysql|mariadb)\b/i, database: 'MySQL' },
  { pattern: /(?:^|[\s"'/:])mongo(?:db)?\b/i, database: 'MongoDB' },
  { pattern: /(?:^|[\s"'/:])redis\b/i, database: 'Redis' },
];

const NON_COMPONENT_DIRECTORIES = new Set([
  'test',
  'tests',
  '__tests__',
  'spec',
  'e2e',
  'docs',
  'doc',
  'fixtures',
  'mocks',
  '.github',
  '.husky',
  '.vscode',
]);
const WORKSPACE_PARENT_DIRECTORIES = new Set([
  'apps',
  'packages',
  'services',
  'libs',
  'modules',
  'plugins',
]);

const TEST_PATH_PATTERN = /(^|\/)(__tests__|tests?|spec|e2e)\/|\.(test|spec)\.[a-z0-9]+$/i;

interface WalkCandidate {
  absolute: string;
  relativePath: string;
  lowerName: string;
  depth: number;
}

@Injectable()
export class ProjectDnaAnalyzerService {
  constructor(
    @Inject(SecretScannerService) private readonly secretScanner: SecretScannerService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  // -------------------------------------------------------------------------------------------
  // Authorization of the scan target
  // -------------------------------------------------------------------------------------------

  /**
   * Resolves `rawPath` to a canonical directory that lies inside one of the operator-configured
   * PROJECT_SCAN_ROOTS. Every denial (outside the roots, missing, not a directory, symlink escape)
   * produces the same error so the endpoint cannot be used to probe the filesystem.
   */
  resolveAuthorizedDirectory(rawPath: string): { canonicalPath: string; label: string } {
    const roots = this.env.PROJECT_SCAN_ROOTS;
    if (roots.length === 0) {
      throw new ForbiddenException({
        code: 'LOCAL_SCAN_DISABLED',
        message:
          'Local folder scanning is disabled. Set PROJECT_SCAN_ROOTS on the server to the ' +
          'directories ContextBridge may read (comma-separated absolute paths).',
      });
    }

    if (typeof rawPath !== 'string' || rawPath.includes('\0') || !isAbsolute(rawPath)) {
      throw this.notAuthorized();
    }

    let canonicalPath: string;
    try {
      canonicalPath = realpathSync(rawPath);
    } catch {
      throw this.notAuthorized();
    }

    let matchedRoot: string | null = null;
    for (const root of roots) {
      let realRoot: string;
      try {
        realRoot = realpathSync(root);
      } catch {
        continue; // configured root does not exist on this machine
      }
      if (this.isWithin(canonicalPath, realRoot)) {
        matchedRoot = realRoot;
        break;
      }
    }
    if (!matchedRoot) throw this.notAuthorized();

    if (
      canonicalPath === '/' ||
      FORBIDDEN_ROOT_PREFIXES.some(
        (prefix) => canonicalPath === prefix || canonicalPath.startsWith(`${prefix}/`),
      )
    ) {
      throw this.notAuthorized();
    }

    const relativeToRoot = relative(matchedRoot, canonicalPath).split(sep).join('/');
    if (hasSensitiveSegment(relativeToRoot) || isSensitiveDirectoryName(basename(canonicalPath))) {
      throw this.notAuthorized();
    }

    try {
      if (!lstatSync(canonicalPath).isDirectory()) throw this.notAuthorized();
    } catch {
      throw this.notAuthorized();
    }

    const label = [basename(matchedRoot), relativeToRoot].filter(Boolean).join('/');
    return { canonicalPath, label };
  }

  private notAuthorized(): ForbiddenException {
    return new ForbiddenException({
      code: 'LOCAL_PATH_NOT_AUTHORIZED',
      message:
        'The requested path is not an authorized scan directory. It must be inside one of the ' +
        'server-configured PROJECT_SCAN_ROOTS.',
    });
  }

  private isWithin(child: string, parent: string): boolean {
    const rel = relative(parent, child);
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
  }

  // -------------------------------------------------------------------------------------------
  // Read-only directory walk
  // -------------------------------------------------------------------------------------------

  async readLocalDirectoryReadOnly(rawPath: string): Promise<LocalScanResult> {
    const { canonicalPath, label } = this.resolveAuthorizedDirectory(rawPath);

    const stats: LocalScanStats = {
      directoriesVisited: 0,
      pathsConsidered: 0,
      filesRead: 0,
      gitignoreFilesApplied: 0,
      skippedGitignored: 0,
      skippedSensitive: 0,
      skippedGenerated: 0,
      truncated: false,
    };

    const candidates: WalkCandidate[] = [];
    const startedAt = Date.now();
    const queue: Array<{ absolute: string; relativePath: string; depth: number; ignores: ScopedGitIgnore[] }> =
      [{ absolute: canonicalPath, relativePath: '', depth: 0, ignores: [] }];

    while (queue.length > 0) {
      if (
        stats.directoriesVisited >= MAX_DIRECTORIES ||
        candidates.length >= MAX_PATHS_CONSIDERED ||
        Date.now() - startedAt > MAX_SCAN_MILLISECONDS
      ) {
        stats.truncated = true;
        break;
      }

      const dir = queue.shift();
      if (!dir) break;

      let entries;
      try {
        entries = await readdir(dir.absolute, { withFileTypes: true });
      } catch {
        continue; // unreadable directory: skip it, never fail the whole scan
      }
      stats.directoriesVisited += 1;
      entries.sort((a, b) => a.name.localeCompare(b.name));

      let ignores = dir.ignores;
      const gitignoreEntry = entries.find((e) => e.name === '.gitignore' && e.isFile());
      if (gitignoreEntry) {
        const loaded = await this.loadGitIgnore(join(dir.absolute, '.gitignore'));
        if (loaded) {
          ignores = [...ignores, { baseDir: dir.relativePath, matcher: loaded }];
          stats.gitignoreFilesApplied += 1;
        }
      }

      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue; // never follow links out of the authorized root
        const lowerName = entry.name.toLowerCase();
        const relativePath = dir.relativePath ? `${dir.relativePath}/${entry.name}` : entry.name;

        if (entry.isDirectory()) {
          if (IGNORED_DIRS.has(lowerName)) {
            stats.skippedGenerated += 1;
            continue;
          }
          if (isSensitiveDirectoryName(entry.name)) {
            stats.skippedSensitive += 1;
            continue;
          }
          if (isGitIgnored(ignores, relativePath, true)) {
            stats.skippedGitignored += 1;
            continue;
          }
          if (dir.depth + 1 <= MAX_DEPTH) {
            queue.push({
              absolute: join(dir.absolute, entry.name),
              relativePath,
              depth: dir.depth + 1,
              ignores,
            });
          } else {
            stats.truncated = true;
          }
          continue;
        }

        if (!entry.isFile()) continue;

        if (isSensitiveFileName(entry.name)) {
          stats.skippedSensitive += 1;
          continue;
        }
        if (isGitIgnored(ignores, relativePath, false)) {
          stats.skippedGitignored += 1;
          continue;
        }
        if (isGeneratedFile(lowerName)) {
          stats.skippedGenerated += 1;
          continue;
        }
        if (!isInteresting(lowerName)) continue;
        if (candidates.length >= MAX_PATHS_CONSIDERED) {
          stats.truncated = true;
          break;
        }

        candidates.push({
          absolute: join(dir.absolute, entry.name),
          relativePath,
          lowerName,
          depth: dir.depth,
        });
      }
    }

    stats.pathsConsidered = candidates.length;

    // Manifests and READMEs are read first, followed by high-signal source, schema, route, and CI files.
    const toRead = [...candidates].sort(
      (a, b) =>
        readPriority(a.lowerName, a.relativePath, a.depth) -
          readPriority(b.lowerName, b.relativePath, b.depth) ||
        a.relativePath.localeCompare(b.relativePath),
    );

    const files: AnalyzedFileInput[] = [];
    let totalBytes = 0;
    for (const candidate of toRead) {
      if (files.length >= MAX_FILES_READ || totalBytes >= MAX_TOTAL_BYTES) {
        stats.truncated = true;
        break;
      }
      try {
        const info = await lstat(candidate.absolute);
        if (!info.isFile() || info.size > MAX_FILE_BYTES) continue;
        const raw = await readFile(candidate.absolute, 'utf8');
        if (raw.includes('\u0000')) continue;
        totalBytes += info.size;
        files.push({
          path: candidate.relativePath,
          content: this.secretScanner.scanAndRedact(raw).sanitizedText,
        });
      } catch {
        // file vanished or became unreadable between listing and reading: skip it
      }
    }
    stats.filesRead = files.length;

    return {
      canonicalPath,
      label,
      files,
      allPaths: candidates.map((c) => c.relativePath),
      stats,
    };
  }

  private async loadGitIgnore(absolutePath: string): Promise<GitIgnoreMatcher | null> {
    try {
      const info = await lstat(absolutePath);
      if (!info.isFile() || info.size > MAX_GITIGNORE_BYTES) return null;
      const matcher = GitIgnoreMatcher.parse(await readFile(absolutePath, 'utf8'));
      return matcher.ruleCount > 0 ? matcher : null;
    } catch {
      return null;
    }
  }

  // -------------------------------------------------------------------------------------------
  // Analysis (deterministic, evidence-based; technologies come from manifests, never from prose)
  // -------------------------------------------------------------------------------------------

  analyzeFiles(files: AnalyzedFileInput[], context: AnalysisContext = {}): ProjectAnalysisOutput {
    const languageCounts = new Map<string, number>();
    const frameworks = new Set<string>();
    const databases = new Set<string>();
    const dependencies = new Set<string>();
    const conventions = new Set<string>();
    const techEvidenceRefs: EvidenceRefDto[] = [];
    const archEvidenceRefs: EvidenceRefDto[] = [];
    const documentedTopics: string[] = [];
    let manifestCount = 0;

    const allPaths = context.allPaths ?? files.map((f) => f.path);

    // Languages and test presence come from every examined path, not only the files read.
    let testFileCount = 0;
    for (const path of allPaths) {
      const lowerName = basename(path).toLowerCase();
      const language = LANGUAGE_BY_EXTENSION[extensionOf(lowerName)];
      if (language) languageCounts.set(language, (languageCounts.get(language) ?? 0) + 1);
      if (TEST_PATH_PATTERN.test(path)) testFileCount += 1;
      if (lowerName === 'pnpm-workspace.yaml' || lowerName === 'lerna.json') {
        conventions.add('Monorepo workspace layout');
      }
    }
    if (testFileCount > 0) conventions.add('Has automated test files');

    for (const file of files) {
      const content = this.secretScanner.scanAndRedact(file.content).sanitizedText;
      const lowerName = basename(file.path).toLowerCase();

      if (lowerName === 'package.json') {
        manifestCount += 1;
        this.analyzePackageJson(file.path, content, {
          languageCounts,
          frameworks,
          databases,
          dependencies,
          conventions,
          techEvidenceRefs,
        });
      } else if (/^tsconfig(\.[\w-]+)?\.json$/.test(lowerName)) {
        languageCounts.set('TypeScript', languageCounts.get('TypeScript') ?? 1);
        if (/"strict"\s*:\s*true/.test(content)) {
          conventions.add('TypeScript strict mode enabled');
          archEvidenceRefs.push({
            filePath: file.path,
            detail: 'strict: true configured in tsconfig',
          });
        }
      } else if (lowerName === 'pyproject.toml' || /^requirements([\w.-]*)\.txt$/.test(lowerName)) {
        manifestCount += 1;
        languageCounts.set('Python', languageCounts.get('Python') ?? 1);
        this.analyzePythonManifest(file.path, lowerName, content, {
          frameworks,
          databases,
          dependencies,
          techEvidenceRefs,
        });
      } else if (lowerName === 'go.mod') {
        manifestCount += 1;
        languageCounts.set('Go', languageCounts.get('Go') ?? 1);
        for (const mod of GO_MODULES) {
          if (!content.includes(mod.match)) continue;
          if (mod.framework) frameworks.add(mod.framework);
          if (mod.database) databases.add(mod.database);
          techEvidenceRefs.push({
            filePath: file.path,
            detail: `Detected ${mod.framework ?? mod.database} from Go module "${mod.match}"`,
          });
        }
      } else if (lowerName === 'cargo.toml') {
        manifestCount += 1;
        languageCounts.set('Rust', languageCounts.get('Rust') ?? 1);
        this.analyzeCargoToml(file.path, content, { frameworks, databases, techEvidenceRefs });
      } else if (/^(docker-)?compose([\w.-]*)\.ya?ml$/.test(lowerName) || lowerName === 'dockerfile') {
        this.analyzeContainerConfig(file.path, lowerName, content, databases, techEvidenceRefs);
      } else if (isMarkdown(lowerName)) {
        const headings = content
          .split(/\r?\n/)
          .filter((line) => /^#{1,3}\s+/.test(line))
          .map((line) => line.replace(/^#+\s+/, '').trim())
          .filter(Boolean)
          .slice(0, 5);
        if (headings.length > 0) {
          documentedTopics.push(...headings);
          archEvidenceRefs.push({
            filePath: file.path,
            detail: `Documented sections: ${headings.join(', ')}`,
          });
        }
      }
    }

    if (databases.has('PostgreSQL + pgvector')) databases.delete('PostgreSQL');

    const languages = Array.from(languageCounts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([name]) => name);
    const frameworkList = Array.from(frameworks);
    const databaseList = Array.from(databases);
    const components = this.deriveComponents(allPaths);

    const stats = context.stats;
    const summaryParts: Array<string | null> = [
      stats
        ? `Examined ${allPaths.length} file path(s) and read ${files.length} manifest/documentation file(s) in read-only mode.`
        : `Analyzed ${files.length} file(s) in read-only mode.`,
      languages.length > 0 ? `Languages: ${languages.join(', ')}.` : null,
      frameworkList.length > 0 ? `Frameworks: ${frameworkList.join(', ')}.` : null,
      databaseList.length > 0 ? `Data stores: ${databaseList.join(', ')}.` : null,
      documentedTopics.length > 0
        ? `Key documented topics: ${Array.from(new Set(documentedTopics)).slice(0, 5).join(', ')}.`
        : null,
      manifestCount === 0
        ? 'No dependency manifests were found, so no frameworks or data stores were inferred (documentation text is never used to infer technologies).'
        : null,
      stats && stats.gitignoreFilesApplied > 0
        ? `Respected ${stats.gitignoreFilesApplied} .gitignore file(s) (${stats.skippedGitignored} path(s) skipped).`
        : null,
      stats && (stats.skippedSensitive > 0 || stats.skippedGenerated > 0)
        ? `Excluded ${stats.skippedSensitive} sensitive and ${stats.skippedGenerated} generated/dependency path(s).`
        : null,
      stats?.truncated ? 'The scan reached a safety limit, so results may be incomplete.' : null,
    ];

    return {
      filesScanned: allPaths.length,
      languages,
      frameworks: frameworkList,
      databases: databaseList,
      dependencies: Array.from(dependencies).slice(0, 40),
      summary: summaryParts.filter((part): part is string => Boolean(part)).join(' '),
      components,
      conventions: Array.from(conventions),
      techEvidenceRefs: techEvidenceRefs.slice(0, 30),
      archEvidenceRefs: archEvidenceRefs.slice(0, 20),
    };
  }

  private analyzePackageJson(
    filePath: string,
    content: string,
    sinks: {
      languageCounts: Map<string, number>;
      frameworks: Set<string>;
      databases: Set<string>;
      dependencies: Set<string>;
      conventions: Set<string>;
      techEvidenceRefs: EvidenceRefDto[];
    },
  ): void {
    let pkg: {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      scripts?: Record<string, string>;
      workspaces?: unknown;
    };
    try {
      pkg = JSON.parse(content) as typeof pkg;
    } catch {
      return; // malformed package.json: ignore
    }

    const allDeps = { ...(pkg.devDependencies ?? {}), ...(pkg.dependencies ?? {}) };
    const names = Object.keys(allDeps);
    for (const name of names.slice(0, 40)) sinks.dependencies.add(name);

    for (const [dep, framework] of Object.entries(NPM_FRAMEWORKS)) {
      if (allDeps[dep] === undefined) continue;
      sinks.frameworks.add(framework);
      sinks.techEvidenceRefs.push({
        filePath,
        detail: `Detected ${framework} from dependency "${dep}"`,
      });
    }
    for (const [dep, database] of Object.entries(NPM_DATABASES)) {
      if (allDeps[dep] === undefined) continue;
      sinks.databases.add(database);
      sinks.techEvidenceRefs.push({
        filePath,
        detail: `Detected ${database} from dependency "${dep}"`,
      });
    }
    for (const [dep, runner] of Object.entries(NPM_TEST_RUNNERS)) {
      if (allDeps[dep] !== undefined) sinks.conventions.add(`Tests run with ${runner}`);
    }
    if (allDeps['typescript'] !== undefined) {
      sinks.languageCounts.set('TypeScript', sinks.languageCounts.get('TypeScript') ?? 1);
    }

    if (pkg.scripts?.typecheck) sinks.conventions.add('Has dedicated typecheck script');
    if (pkg.scripts?.test) sinks.conventions.add('Has automated test script');
    if (pkg.scripts?.lint) sinks.conventions.add('Has lint script');
    if (pkg.workspaces !== undefined) sinks.conventions.add('Monorepo workspace layout');

    sinks.techEvidenceRefs.push({
      filePath,
      detail: `Parsed ${names.length} package dependencies`,
    });
  }

  private analyzePythonManifest(
    filePath: string,
    lowerName: string,
    content: string,
    sinks: {
      frameworks: Set<string>;
      databases: Set<string>;
      dependencies: Set<string>;
      techEvidenceRefs: EvidenceRefDto[];
    },
  ): void {
    const names = new Set<string>();
    if (lowerName === 'pyproject.toml') {
      for (const match of content.matchAll(/["']([A-Za-z0-9_.-]+)\s*(?:[<>=!~[;(]|["'])/g)) {
        names.add((match[1] as string).toLowerCase());
      }
      for (const match of content.matchAll(/^\s*([A-Za-z0-9_.-]+)\s*=\s*["{]/gm)) {
        names.add((match[1] as string).toLowerCase());
      }
    } else {
      for (const line of content.split(/\r?\n/)) {
        const match = /^\s*([A-Za-z0-9_.-]+)/.exec(line);
        if (match && !line.trim().startsWith('#') && !line.trim().startsWith('-')) {
          names.add((match[1] as string).toLowerCase());
        }
      }
    }

    for (const name of names) {
      const framework = PYTHON_FRAMEWORKS[name];
      const database = PYTHON_DATABASES[name];
      if (framework) {
        sinks.frameworks.add(framework);
        sinks.techEvidenceRefs.push({ filePath, detail: `Detected ${framework} from dependency "${name}"` });
      }
      if (database) {
        sinks.databases.add(database);
        sinks.techEvidenceRefs.push({ filePath, detail: `Detected ${database} from dependency "${name}"` });
      }
      if (framework || database) sinks.dependencies.add(name);
    }
  }

  private analyzeCargoToml(
    filePath: string,
    content: string,
    sinks: { frameworks: Set<string>; databases: Set<string>; techEvidenceRefs: EvidenceRefDto[] },
  ): void {
    let inDependencies = false;
    for (const line of content.split(/\r?\n/)) {
      const section = /^\s*\[([^\]]+)\]/.exec(line);
      if (section) {
        inDependencies = /dependencies$/i.test((section[1] as string).trim());
        continue;
      }
      if (!inDependencies) continue;
      const dep = /^\s*([A-Za-z0-9_-]+)\s*=/.exec(line);
      if (!dep) continue;
      const name = (dep[1] as string).toLowerCase();
      const framework = RUST_FRAMEWORKS[name];
      const database = RUST_DATABASES[name];
      if (framework) sinks.frameworks.add(framework);
      if (database) sinks.databases.add(database);
      if (framework || database) {
        sinks.techEvidenceRefs.push({
          filePath,
          detail: `Detected ${framework ?? database} from crate "${name}"`,
        });
      }
    }
  }

  private analyzeContainerConfig(
    filePath: string,
    lowerName: string,
    content: string,
    databases: Set<string>,
    techEvidenceRefs: EvidenceRefDto[],
  ): void {
    const imageLines =
      lowerName === 'dockerfile'
        ? content.split(/\r?\n/).filter((line) => /^\s*FROM\s+/i.test(line))
        : content.split(/\r?\n/).filter((line) => /^\s*image\s*:/i.test(line));
    for (const line of imageLines) {
      for (const candidate of CONTAINER_IMAGE_DATABASES) {
        if (!candidate.pattern.test(line)) continue;
        databases.add(candidate.database);
        techEvidenceRefs.push({
          filePath,
          detail: `Detected ${candidate.database} container image`,
        });
        break;
      }
    }
  }

  /** Components are real source/workspace directories, never test, docs or tooling folders. */
  private deriveComponents(paths: string[]): string[] {
    const counts = new Map<string, number>();
    for (const path of paths) {
      const segments = path.split('/').filter(Boolean);
      if (segments.length < 2) continue;

      const lowerName = (segments[segments.length - 1] as string).toLowerCase();
      const isSource = CODE_EXTENSIONS.has(extensionOf(lowerName)) && extensionOf(lowerName) !== '.sh';
      const isManifest = isReadableManifest(lowerName);
      if (!isSource && !isManifest) continue;

      const first = segments[0] as string;
      if (NON_COMPONENT_DIRECTORIES.has(first.toLowerCase())) continue;
      const second = segments[1] as string;
      const component =
        WORKSPACE_PARENT_DIRECTORIES.has(first.toLowerCase()) && segments.length >= 3
          ? `${first}/${second}`
          : first;
      counts.set(component, (counts.get(component) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 20)
      .map(([name]) => name);
  }
}
