import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Injectable } from '@nestjs/common';
import type {
  ArchitectureLayersDto,
  DiscoveredApiRouteDto,
  DiscoveredDatabaseInfoDto,
  DiscoveredToolingAndCiDto,
  EvidenceRefDto,
  GitRepositoryInfoDto,
  ProjectClassificationDto,
  SecurityFindingDto,
} from '@contextbridge/shared-types';
import type { AnalyzedFileInput } from './project-dna-analyzer.service';

const execFileAsync = promisify(execFile);

export interface RepositoryAnalysisOutput {
  gitInfo: GitRepositoryInfoDto;
  classification: ProjectClassificationDto;
  architectureLayers: ArchitectureLayersDto;
  apiRoutes: DiscoveredApiRouteDto[];
  databaseInfo: DiscoveredDatabaseInfoDto;
  toolingAndCi: DiscoveredToolingAndCiDto;
  securityFindings: SecurityFindingDto[];
  fileHashes: Record<string, string>;
  incrementalStats: {
    totalFiles: number;
    reusedUnchangedFiles: number;
    newlyAnalyzedFiles: number;
  };
  evidenceRefs: EvidenceRefDto[];
}

export interface PreviousRepoSnapshot {
  fileHashes: Record<string, string>;
  gitInfo: GitRepositoryInfoDto;
  classification: ProjectClassificationDto;
  architectureLayers: ArchitectureLayersDto;
  apiRoutes: DiscoveredApiRouteDto[];
  databaseInfo: DiscoveredDatabaseInfoDto;
  toolingAndCi: DiscoveredToolingAndCiDto;
  securityFindings: SecurityFindingDto[];
  evidenceRefs: EvidenceRefDto[];
}

@Injectable()
export class RepositoryIntelligenceService {
  async inspectGitRepository(canonicalPath: string): Promise<GitRepositoryInfoDto> {
    const empty: GitRepositoryInfoDto = {
      isGitRepo: false,
      currentBranch: null,
      branches: [],
      remotes: [],
      recentCommits: [],
    };

    if (!existsSync(join(canonicalPath, '.git'))) {
      return empty;
    }

    const runGit = async (args: string[]): Promise<string | null> => {
      try {
        const { stdout } = await execFileAsync('git', args, {
          cwd: canonicalPath,
          timeout: 3000,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        });
        return stdout.trim();
      } catch {
        return null;
      }
    };

    const isTree = await runGit(['rev-parse', '--is-inside-work-tree']);
    if (isTree !== 'true') {
      return empty;
    }

    const [currentBranch, branchesRaw, remotesRaw, logRaw] = await Promise.all([
      runGit(['rev-parse', '--abbrev-ref', 'HEAD']),
      runGit(['branch', '--list', '--format=%(refname:short)']),
      runGit(['remote', '-v']),
      runGit(['log', '-n', '10', '--format=%h%x1f%an%x1f%aI%x1f%s']),
    ]);

    const branches = (branchesRaw ?? '')
      .split(/\r?\n/)
      .map((b) => b.trim())
      .filter(Boolean)
      .slice(0, 20);

    const remoteMap = new Map<string, string>();
    for (const line of (remotesRaw ?? '').split(/\r?\n/)) {
      const match = line.match(/^(\S+)\s+(\S+)\s+\((fetch|push)\)$/);
      if (!match) continue;
      const [, name, rawUrl] = match;
      if (name && rawUrl && !remoteMap.has(name)) {
        // Strip embedded credentials from remote URLs
        const safeUrl = rawUrl.replace(/^(https?:\/\/)[^@/]+@/i, '$1[REDACTED]@');
        remoteMap.set(name, safeUrl);
      }
    }

    const recentCommits = (logRaw ?? '')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [hash = '', author = '', date = '', subject = ''] = line.split('\x1f');
        return { hash, author, date, subject };
      })
      .filter((c) => c.hash.length > 0);

    return {
      isGitRepo: true,
      currentBranch: currentBranch ?? null,
      branches,
      remotes: Array.from(remoteMap.entries()).map(([name, url]) => ({ name, url })),
      recentCommits,
    };
  }

  analyzeRepository(params: {
    files: AnalyzedFileInput[];
    allKnownPaths?: string[];
    languages: string[];
    frameworks: string[];
    databases: string[];
    dependencies: string[];
    gitInfo: GitRepositoryInfoDto;
    previous?: PreviousRepoSnapshot | null;
  }): RepositoryAnalysisOutput {
    const fileHashes: Record<string, string> = {};
    let reusedUnchangedFiles = 0;
    let newlyAnalyzedFiles = 0;

    for (const file of params.files) {
      const hash = createHash('sha256').update(file.content, 'utf8').digest('hex');
      fileHashes[file.path] = hash;
      if (params.previous?.fileHashes[file.path] === hash) {
        reusedUnchangedFiles++;
      } else {
        newlyAnalyzedFiles++;
      }
    }

    const totalFiles = params.files.length;
    const sameHead =
      params.previous?.gitInfo.recentCommits[0]?.hash ===
      params.gitInfo.recentCommits[0]?.hash;

    if (
      params.previous &&
      totalFiles > 0 &&
      reusedUnchangedFiles === totalFiles &&
      Object.keys(params.previous.fileHashes).length === totalFiles &&
      sameHead
    ) {
      return {
        gitInfo: params.gitInfo,
        classification: params.previous.classification,
        architectureLayers: params.previous.architectureLayers,
        apiRoutes: params.previous.apiRoutes,
        databaseInfo: params.previous.databaseInfo,
        toolingAndCi: params.previous.toolingAndCi,
        securityFindings: params.previous.securityFindings,
        fileHashes,
        incrementalStats: { totalFiles, reusedUnchangedFiles, newlyAnalyzedFiles: 0 },
        evidenceRefs: params.previous.evidenceRefs,
      };
    }

    const allPaths = params.allKnownPaths ?? params.files.map((f) => f.path);
    const apiRoutes = this.discoverApiRoutes(params.files);
    const databaseInfo = this.discoverDatabaseInfo(params.files, allPaths, params.databases);
    const toolingAndCi = this.discoverToolingAndCi(params.files, allPaths);
    const securityFindings = this.analyzeSecurity(params.files);
    const architectureLayers = this.identifyArchitectureLayers(allPaths);
    const classification = this.classifyProject({
      languages: params.languages,
      frameworks: params.frameworks,
      databases: params.databases,
      dependencies: params.dependencies,
      apiRoutes,
      architectureLayers,
      databaseInfo,
    });

    const evidenceRefs: EvidenceRefDto[] = [];
    if (params.gitInfo.isGitRepo) {
      evidenceRefs.push({
        filePath: '.git',
        detail: `Git repo on branch "${params.gitInfo.currentBranch ?? 'unknown'}" (${params.gitInfo.recentCommits.length} recent commits)`,
        confidence: 1,
      });
    }
    if (apiRoutes.length > 0) {
      evidenceRefs.push({
        filePath: apiRoutes[0]!.filePath,
        detail: `Discovered ${apiRoutes.length} API route(s)`,
        confidence: 0.9,
      });
    }
    if (databaseInfo.tablesOrModels.length > 0 || databaseInfo.migrationFilesCount > 0) {
      evidenceRefs.push({
        filePath: databaseInfo.evidenceRefs[0]?.filePath ?? 'database',
        detail: `Discovered ${databaseInfo.tablesOrModels.length} table(s)/model(s) and ${databaseInfo.migrationFilesCount} migration file(s)`,
        confidence: 0.9,
      });
    }

    return {
      gitInfo: params.gitInfo,
      classification,
      architectureLayers,
      apiRoutes: apiRoutes.slice(0, 80),
      databaseInfo,
      toolingAndCi,
      securityFindings: securityFindings.slice(0, 40),
      fileHashes,
      incrementalStats: { totalFiles, reusedUnchangedFiles, newlyAnalyzedFiles },
      evidenceRefs: evidenceRefs.slice(0, 25),
    };
  }

  private discoverApiRoutes(files: AnalyzedFileInput[]): DiscoveredApiRouteDto[] {
    const routes: DiscoveredApiRouteDto[] = [];
    const seen = new Set<string>();

    const addRoute = (route: DiscoveredApiRouteDto) => {
      const key = `${route.method} ${route.path} ${route.filePath}`;
      if (seen.has(key)) return;
      seen.add(key);
      routes.push(route);
    };

    for (const file of files) {
      const lower = file.path.toLowerCase();
      if (!/\.(ts|tsx|js|jsx|py|go)$/.test(lower)) continue;

      // Next.js App Router route.ts
      if (/(^|\/)app\/.*\/route\.(ts|js)$/.test(lower)) {
        const routePath =
          '/' +
          file.path
            .replace(/^.*app\//, '')
            .replace(/\/route\.(ts|js)$/, '');
        for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
          if (new RegExp(`export\\s+(async\\s+)?function\\s+${method}\\b`).test(file.content)) {
            addRoute({
              method,
              path: routePath,
              filePath: file.path,
              framework: 'Next.js App Router',
              confidence: 0.95,
            });
          }
        }
      }

      // NestJS controller
      const ctrlMatch = file.content.match(/@Controller\(\s*['"`]([^'"`]*)['"`]\s*\)/);
      if (ctrlMatch) {
        const prefix = ctrlMatch[1] ? `/${ctrlMatch[1].replace(/^\/+/, '')}` : '';
        const methodRegex = /@(Get|Post|Put|Patch|Delete)\(\s*(?:['"`]([^'"`]*)['"`])?\s*\)/g;
        let m: RegExpExecArray | null;
        while ((m = methodRegex.exec(file.content)) !== null) {
          const httpMethod = m[1]!.toUpperCase();
          const subPath = m[2] ? `/${m[2].replace(/^\/+/, '')}` : '';
          addRoute({
            method: httpMethod,
            path: `${prefix}${subPath}` || '/',
            filePath: file.path,
            framework: 'NestJS',
            confidence: 0.95,
          });
        }
      }

      // Express / Fastify
      const expressRegex = /\b(?:app|router)\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]/g;
      let em: RegExpExecArray | null;
      while ((em = expressRegex.exec(file.content)) !== null) {
        addRoute({
          method: em[1]!.toUpperCase(),
          path: em[2]!,
          filePath: file.path,
          framework: 'Express/Fastify',
          confidence: 0.85,
        });
      }

      // FastAPI / Flask
      if (lower.endsWith('.py')) {
        const pyRegex = /@(?:app|router)\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/g;
        let pm: RegExpExecArray | null;
        while ((pm = pyRegex.exec(file.content)) !== null) {
          addRoute({
            method: pm[1]!.toUpperCase(),
            path: pm[2]!,
            filePath: file.path,
            framework: 'FastAPI/Flask',
            confidence: 0.9,
          });
        }
      }
    }

    return routes;
  }

  private discoverDatabaseInfo(
    files: AnalyzedFileInput[],
    allPaths: string[],
    detectedDatabases: string[],
  ): DiscoveredDatabaseInfoDto {
    const orms = new Set<string>();
    const tablesOrModels = new Set<string>();
    const evidenceRefs: EvidenceRefDto[] = [];

    const migrationFilesCount = allPaths.filter(
      (p) =>
        /(^|\/)(migrations|alembic\/versions|prisma\/migrations)\/.*\.(sql|py|ts|js)$/i.test(p),
    ).length;

    for (const file of files) {
      const lower = file.path.toLowerCase();

      // Drizzle pgTable
      const drizzleRegex = /pgTable\(\s*['"`]([a-zA-Z0-9_]+)['"`]/g;
      let dm: RegExpExecArray | null;
      let foundDrizzle = false;
      while ((dm = drizzleRegex.exec(file.content)) !== null) {
        orms.add('Drizzle ORM');
        tablesOrModels.add(dm[1]!);
        foundDrizzle = true;
      }
      if (foundDrizzle) {
        evidenceRefs.push({
          filePath: file.path,
          detail: 'Drizzle pgTable schema definitions',
          confidence: 0.95,
        });
      }

      // Prisma schema
      if (lower.endsWith('schema.prisma')) {
        orms.add('Prisma');
        const prismaRegex = /^\s*model\s+([A-Za-z0-9_]+)\s*\{/gm;
        let pm: RegExpExecArray | null;
        while ((pm = prismaRegex.exec(file.content)) !== null) {
          tablesOrModels.add(pm[1]!);
        }
        evidenceRefs.push({
          filePath: file.path,
          detail: 'Prisma schema models',
          confidence: 0.95,
        });
      }

      // TypeORM @Entity
      if (/@Entity\(/.test(file.content)) {
        orms.add('TypeORM');
        const entityMatch = file.content.match(/@Entity\(\s*['"`]([a-zA-Z0-9_]+)['"`]/);
        if (entityMatch?.[1]) tablesOrModels.add(entityMatch[1]);
      }

      // SQLAlchemy __tablename__
      if (lower.endsWith('.py')) {
        const saRegex = /__tablename__\s*=\s*['"]([a-zA-Z0-9_]+)['"]/g;
        let sm: RegExpExecArray | null;
        while ((sm = saRegex.exec(file.content)) !== null) {
          orms.add('SQLAlchemy');
          tablesOrModels.add(sm[1]!);
        }
      }
    }

    return {
      engines: detectedDatabases,
      orms: Array.from(orms),
      tablesOrModels: Array.from(tablesOrModels).slice(0, 60),
      migrationFilesCount,
      evidenceRefs: evidenceRefs.slice(0, 15),
    };
  }

  private discoverToolingAndCi(
    files: AnalyzedFileInput[],
    allPaths: string[],
  ): DiscoveredToolingAndCiDto {
    const testFiles = allPaths
      .filter((p) => /\.(test|spec)\.(ts|tsx|js|jsx)$|(^|\/)test_[^/]+\.py$/i.test(p))
      .slice(0, 40);
    const scripts = new Set<string>();
    const buildTools = new Set<string>();
    const ciWorkflows: Array<{ filePath: string; name: string }> = [];

    for (const file of files) {
      const lower = file.path.toLowerCase();
      if (lower === 'package.json' || lower.endsWith('/package.json')) {
        try {
          const pkg = JSON.parse(file.content) as { scripts?: Record<string, string> };
          for (const key of Object.keys(pkg.scripts ?? {})) {
            scripts.add(key);
          }
        } catch {
          // Ignore invalid JSON
        }
      }

      if (/vite\.config\./.test(lower)) buildTools.add('Vite');
      if (/tsconfig(\.[^.]+)?\.json$/.test(lower)) buildTools.add('TypeScript (tsc)');
      if (/turbo\.json$/.test(lower)) buildTools.add('Turborepo');
      if (/dockerfile|docker-compose/.test(lower)) buildTools.add('Docker');
      if (/vitest\.config\./.test(lower)) buildTools.add('Vitest');
      if (/jest\.config\./.test(lower)) buildTools.add('Jest');

      if (/^\.github\/workflows\/[^/]+\.(yml|yaml)$/i.test(file.path)) {
        const nameMatch = file.content.match(/^\s*name:\s*['"]?([^\r\n'"]+)/m);
        ciWorkflows.push({
          filePath: file.path,
          name: nameMatch?.[1]?.trim() ?? file.path,
        });
      }
      if (lower === '.gitlab-ci.yml') {
        ciWorkflows.push({ filePath: file.path, name: 'GitLab CI' });
      }
    }

    return {
      testFiles,
      scripts: Array.from(scripts).slice(0, 30),
      buildTools: Array.from(buildTools),
      ciWorkflows,
    };
  }

  private analyzeSecurity(files: AnalyzedFileInput[]): SecurityFindingDto[] {
    const findings: SecurityFindingDto[] = [];
    const seen = new Set<string>();
    const pushFinding = (f: SecurityFindingDto) => {
      const key = `${f.title}::${f.filePath}`;
      if (seen.has(key)) return;
      seen.add(key);
      findings.push(f);
    };

    for (const file of files) {
      const lower = file.path.toLowerCase();
      if (!/\.(ts|tsx|js|jsx|py|yml|yaml|json)$/.test(lower)) continue;

      if (/\bhelmet\b/.test(file.content)) {
        pushFinding({
          category: 'good_practice',
          severity: 'info',
          title: 'HTTP security headers (Helmet)',
          detail: 'Helmet middleware detected.',
          filePath: file.path,
        });
      }
      if (/zod|class-validator|ValidationPipe/i.test(file.content)) {
        pushFinding({
          category: 'good_practice',
          severity: 'info',
          title: 'Request schema validation',
          detail: 'Schema/DTO validation detected.',
          filePath: file.path,
        });
      }
      if (/RateLimiter|throttler|express-rate-limit/i.test(file.content)) {
        pushFinding({
          category: 'good_practice',
          severity: 'info',
          title: 'Rate limiting configured',
          detail: 'Rate-limiting guard/middleware detected.',
          filePath: file.path,
        });
      }

      if (/cors\(\s*\{\s*origin:\s*['"]\*['"]/.test(file.content)) {
        pushFinding({
          category: 'potential_issue',
          severity: 'medium',
          title: 'Permissive wildcard CORS origin',
          detail: 'CORS origin "*" detected; restrict origins in production.',
          filePath: file.path,
        });
      }
      if (/dangerouslySetInnerHTML/.test(file.content)) {
        pushFinding({
          category: 'potential_issue',
          severity: 'medium',
          title: 'Raw HTML injection surface (dangerouslySetInnerHTML)',
          detail: 'Ensure HTML is sanitized before rendering.',
          filePath: file.path,
        });
      }
      if (/\beval\s*\(/.test(file.content)) {
        pushFinding({
          category: 'potential_issue',
          severity: 'high',
          title: 'Dynamic code execution (eval)',
          detail: 'Avoid eval() on untrusted input.',
          filePath: file.path,
        });
      }
    }

    return findings;
  }

  private identifyArchitectureLayers(paths: string[]): ArchitectureLayersDto {
    const frontend = new Set<string>();
    const backend = new Set<string>();
    const shared = new Set<string>();

    for (const p of paths) {
      const segs = p.split('/').filter(Boolean);
      if (segs.length < 2) continue;
      const top = segs.slice(0, 2).join('/');
      const lower = p.toLowerCase();

      if (/^(apps\/web|frontend|client)\b/.test(lower) || /\/features\//.test(lower)) {
        frontend.add(top);
      } else if (/^(apps\/api|backend|server)\b/.test(lower) || /\/modules\//.test(lower)) {
        backend.add(top);
      } else if (/^(packages\/|shared\/|libs\/)/.test(lower)) {
        shared.add(top);
      }
    }

    return {
      frontendModules: Array.from(frontend).slice(0, 20),
      backendModules: Array.from(backend).slice(0, 20),
      sharedModules: Array.from(shared).slice(0, 20),
    };
  }

  private classifyProject(params: {
    languages: string[];
    frameworks: string[];
    databases: string[];
    dependencies: string[];
    apiRoutes: DiscoveredApiRouteDto[];
    architectureLayers: ArchitectureLayersDto;
    databaseInfo: DiscoveredDatabaseInfoDto;
  }): ProjectClassificationDto {
    const tags = new Set<string>();
    const reasons: string[] = [];

    const hasFrontend =
      params.frameworks.some((f) => ['React', 'Vue', 'Next.js', 'Vite', 'Tailwind CSS'].includes(f)) ||
      params.architectureLayers.frontendModules.length > 0;
    const hasBackend =
      params.frameworks.some((f) => ['NestJS', 'Express', 'Fastify', 'FastAPI', 'Django', 'Flask'].includes(f)) ||
      params.apiRoutes.length > 0 ||
      params.architectureLayers.backendModules.length > 0;
    const hasAi = params.dependencies.some((d) =>
      /openai|anthropic|langchain|llama|ollama|pgvector|transformers|torch|tensorflow|mcp/i.test(d),
    );
    const hasAgentic =
      params.dependencies.some((d) => /modelcontextprotocol|langchain|langgraph|autogen|crewai/i.test(d)) ||
      params.apiRoutes.some((r) => /handoff|context-studio|agent/i.test(r.path));
    const hasSaasSignals =
      params.databaseInfo.tablesOrModels.some((t) => /users|projects|audit_logs|subscriptions/i.test(t));

    if (hasFrontend) tags.add('frontend');
    if (hasBackend) tags.add('backend');
    if (hasFrontend && hasBackend) tags.add('full-stack');
    if (hasAi) tags.add('ai_ml');
    if (hasAgentic) tags.add('agentic_ai');
    if (hasSaasSignals) tags.add('saas');

    let primaryType: ProjectClassificationDto['primaryType'] = 'unknown';
    let confidence = 0.5;

    if (hasFrontend && hasBackend) {
      primaryType = 'full-stack';
      confidence = 0.9;
      reasons.push('Detected both frontend and backend frameworks/modules.');
    } else if (hasAgentic) {
      primaryType = 'agentic_ai';
      confidence = 0.85;
      reasons.push('Detected agentic/MCP tooling or orchestration dependencies.');
    } else if (hasAi) {
      primaryType = 'ai_ml';
      confidence = 0.85;
      reasons.push('Detected AI/ML dependencies.');
    } else if (hasBackend) {
      primaryType = 'backend';
      confidence = 0.88;
      reasons.push('Detected backend framework and/or API routes.');
    } else if (hasFrontend) {
      primaryType = 'frontend';
      confidence = 0.88;
      reasons.push('Detected frontend framework/UI modules.');
    } else if (params.languages.length > 0) {
      primaryType = 'library_cli';
      confidence = 0.65;
      reasons.push('Detected source/manifest files without web server or UI layers.');
    }

    if (hasSaasSignals) {
      reasons.push('Detected multi-user/SaaS database entities (users/projects/audit).');
    }

    return {
      primaryType,
      tags: Array.from(tags),
      confidence,
      reasons,
    };
  }
}
