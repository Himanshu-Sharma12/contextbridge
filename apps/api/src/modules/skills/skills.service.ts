import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { readdir, readFile, lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { eq } from 'drizzle-orm';
import type {
  RunSkillCheckPayload,
  SkillDetailDto,
  SkillDiagnosticFindingDto,
  SkillDiagnosticResultDto,
  SkillRecommendationDto,
  SkillReferenceDto,
  SkillSource,
  SkillSummaryDto,
} from '@contextbridge/shared-types';
import { DrizzleService } from '../../database/drizzle.service';
import { projectWorkingStates } from '../../database/schema';
import { ProjectDnaAnalyzerService } from '../project-dna/project-dna-analyzer.service';
import { ProjectDnaService } from '../project-dna/project-dna.service';
import { ProjectAccessService } from '../projects/project-access.service';

const execFileAsync = promisify(execFile);

const SLUG_RE = /^[a-zA-Z0-9_-]{1,100}$/;
const EXECUTABLE_SKILLS = new Set(['react-doctor', 'improve-codebase-architecture']);

const SKILL_KEYWORD_HINTS: Record<string, string[]> = {
  'react-doctor': ['react', 'tsx', 'jsx', 'frontend', 'component', 'hook', 'bundle', 'a11y', 'accessibility', 'lint', 'ui', 'web'],
  'gentle-ui-design': ['ui', 'ux', 'design', 'layout', 'responsive', 'mobile', 'dashboard', 'page', 'form', 'accessibility', 'sidebar'],
  unslop: ['ui', 'polish', 'redesign', 'visual', 'css', 'tailwind', 'spacing', 'gradient', 'dashboard', 'landing', 'clean'],
  'judgment-day': ['review', 'audit', 'security', 'auth', 'pr', 'diff', 'adversarial', 'bug', 'critical', 'verify'],
  'work-unit-commits': ['commit', 'pr', 'git', 'branch', 'slice', 'stacked', 'diff'],
  'cognitive-doc-design': ['doc', 'readme', 'rfc', 'guide', 'onboarding', 'architecture', 'markdown', 'explain'],
  'stop-slop': ['prose', 'copy', 'writing', 'text', 'readme', 'doc', 'blog', 'draft', 'message'],
  'codebase-design': ['module', 'interface', 'seam', 'refactor', 'architecture', 'testable', 'deep', 'abstraction'],
  'improve-codebase-architecture': ['refactor', 'architecture', 'hotspot', 'cleanup', 'debt', 'module', 'split', 'deepen'],
  'domain-modeling': ['domain', 'glossary', 'adr', 'terminology', 'context.md', 'schema', 'model', 'entity'],
  'agent-product-design': ['agent', 'workflow', 'handoff', 'mcp', 'permission', 'human', 'gate', 'prototype', 'ai'],
  'agent-reach': ['github', 'youtube', 'reddit', 'twitter', 'x.com', 'url', 'link', 'research', 'transcript'],
};

interface SkillRoot {
  source: SkillSource;
  dir: string;
}

interface ParsedSkill {
  summary: SkillSummaryDto;
  content: string;
  body: string;
  skillDir: string;
}

@Injectable()
export class SkillsService {
  constructor(
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
    @Inject(ProjectAccessService) private readonly projectAccess: ProjectAccessService,
    @Inject(ProjectDnaService) private readonly projectDnaService: ProjectDnaService,
    @Inject(ProjectDnaAnalyzerService) private readonly analyzer: ProjectDnaAnalyzerService,
  ) {}

  async listSkills(userId: string, projectId?: string): Promise<SkillSummaryDto[]> {
    const roots = await this.resolveSkillRoots(userId, projectId);
    const seen = new Map<string, SkillSummaryDto>();

    for (const root of roots) {
      const parsedList = await this.scanRoot(root);
      for (const parsed of parsedList) {
        if (!seen.has(parsed.summary.slug)) {
          seen.set(parsed.summary.slug, parsed.summary);
        }
      }
    }

    return Array.from(seen.values()).sort((a, b) => a.name.localeCompare(b.name));
  }

  async getSkill(userId: string, slug: string, projectId?: string): Promise<SkillDetailDto> {
    if (!SLUG_RE.test(slug)) {
      throw new BadRequestException('Invalid skill slug.');
    }
    const roots = await this.resolveSkillRoots(userId, projectId);
    for (const root of roots) {
      const candidateDir = this.resolveContainedPath(root.dir, slug);
      if (!candidateDir) continue;
      const skillFile = this.resolveContainedPath(candidateDir, 'SKILL.md');
      if (!skillFile || !existsSync(skillFile)) continue;
      const parsed = await this.parseSkillFile(slug, root.source, candidateDir, skillFile);
      const references = await this.readReferences(candidateDir, parsed.summary.referenceFiles);
      return {
        ...parsed.summary,
        content: parsed.content,
        body: parsed.body,
        references,
      };
    }
    throw new NotFoundException(`Skill "${slug}" was not found.`);
  }

  async recommendSkills(
    userId: string,
    query: string,
    projectId?: string,
    limit = 5,
  ): Promise<SkillRecommendationDto[]> {
    const skills = await this.listSkills(userId, projectId);
    let stackTokens: string[] = [];

    if (projectId) {
      try {
        const dna = await this.projectDnaService.getSnapshot(projectId, userId);
        stackTokens = [
          ...(dna.technologyProfile?.languages ?? []),
          ...(dna.technologyProfile?.frameworks ?? []),
          dna.architecture?.summary ?? '',
        ]
          .join(' ')
          .toLowerCase()
          .split(/[^a-z0-9.+-]+/)
          .filter((t) => t.length >= 2);
      } catch {
        // Ignore if project DNA is not yet populated
      }
    }

    const queryTokens = query
      .toLowerCase()
      .split(/[^a-z0-9.+-]+/)
      .filter((t) => t.length >= 2);
    const allTokens = new Set([...queryTokens, ...stackTokens]);

    const scored: SkillRecommendationDto[] = skills.map((skill) => {
      const haystack = `${skill.slug} ${skill.name} ${skill.description}`.toLowerCase();
      const hints = SKILL_KEYWORD_HINTS[skill.slug] ?? [];
      let score = 0;
      const matched: string[] = [];

      for (const token of queryTokens) {
        if (skill.slug.includes(token) || skill.name.toLowerCase().includes(token)) {
          score += 3;
          matched.push(token);
        } else if (haystack.includes(token)) {
          score += 2;
          matched.push(token);
        }
      }

      for (const hint of hints) {
        if (allTokens.has(hint)) {
          score += queryTokens.includes(hint) ? 3 : 1;
          if (!matched.includes(hint)) matched.push(hint);
        }
      }

      const uniqueMatches = Array.from(new Set(matched)).slice(0, 5);
      return {
        slug: skill.slug,
        name: skill.name,
        description: skill.description,
        score,
        matchReason:
          uniqueMatches.length > 0
            ? `Matched keywords/stack: ${uniqueMatches.join(', ')}`
            : 'General engineering skill',
        source: skill.source,
        executable: skill.executable,
      };
    });

    return scored
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
      .slice(0, limit);
  }

  async runSkillCheck(
    userId: string,
    slug: string,
    input: RunSkillCheckPayload,
  ): Promise<SkillDiagnosticResultDto> {
    if (!SLUG_RE.test(slug)) {
      throw new BadRequestException('Invalid skill slug.');
    }
    if (!EXECUTABLE_SKILLS.has(slug)) {
      throw new BadRequestException(
        `Skill "${slug}" is an instruction playbook, not a runnable diagnostic. Attach it in Context Studio or fetch it via MCP.`,
      );
    }

    // Require editor role before running subprocesses or scanning project files.
    await this.projectAccess.assertAccess(input.projectId, userId, 'editor');

    const [ws] = await this.drizzleService.db
      .select()
      .from(projectWorkingStates)
      .where(eq(projectWorkingStates.projectId, input.projectId))
      .limit(1);

    if (!ws?.repositoryPath) {
      throw new BadRequestException(
        'This project has no linked local repository folder. Link a repository in Project DNA or Working State first.',
      );
    }

    const { canonicalPath, label } = this.analyzer.resolveAuthorizedDirectory(ws.repositoryPath);

    if (slug === 'react-doctor') {
      return this.runReactDoctor(input.projectId, canonicalPath, label, input.scope);
    }
    return this.runArchitectureScan(input.projectId, canonicalPath, label);
  }

  async buildContextItemsForSlugs(
    userId: string,
    projectId: string,
    skillSlugs: string[],
  ): Promise<Array<{ slug: string; title: string; content: string; sourceLabel: string }>> {
    const items: Array<{ slug: string; title: string; content: string; sourceLabel: string }> = [];
    for (const slug of skillSlugs) {
      if (!SLUG_RE.test(slug)) continue;
      try {
        const detail = await this.getSkill(userId, slug, projectId);
        const trimmedBody =
          detail.body.length > 3500
            ? `${detail.body.slice(0, 3500)}\n\n[Truncated — full skill available via MCP get_skill("${detail.slug}")]`
            : detail.body;
        items.push({
          slug: detail.slug,
          title: `Skill: ${detail.name}`,
          content: `${detail.description}\n\n${trimmedBody}`,
          sourceLabel: `Agent Skill (${detail.source})`,
        });
      } catch {
        // Skip unknown or missing skill slugs gracefully
      }
    }
    return items;
  }

  private async runReactDoctor(
    projectId: string,
    canonicalPath: string,
    label: string,
    scope: 'changed' | 'full',
  ): Promise<SkillDiagnosticResultDto> {
    const webPkg = this.resolveContainedPath(canonicalPath, join('apps', 'web', 'package.json'));
    const targetPath = webPkg && existsSync(webPkg) ? join(canonicalPath, 'apps', 'web') : canonicalPath;
    const displayTarget = webPkg && existsSync(webPkg) ? `${label}/apps/web` : label;

    const args = ['--yes', 'react-doctor', '--verbose', '--score'];
    if (scope === 'changed') {
      args.push('--scope', 'changed');
    }

    // Minimal sanitized env so API secrets (DATABASE_URL, JWT secrets, etc.) never leak to child tools.
    const safeEnv: NodeJS.ProcessEnv = {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      TMPDIR: process.env.TMPDIR ?? '',
      CI: 'true',
    };

    let rawOutput = '';
    let exitOk = true;
    try {
      const { stdout, stderr } = await execFileAsync('npx', args, {
        cwd: targetPath,
        timeout: 45000,
        maxBuffer: 1024 * 1024,
        env: safeEnv,
      });
      rawOutput = `${stdout}\n${stderr}`.trim();
    } catch (err: unknown) {
      exitOk = false;
      const e = err as { stdout?: string; stderr?: string; message?: string };
      rawOutput = `${e.stdout ?? ''}\n${e.stderr ?? ''}\n${e.message ?? ''}`.trim();
    }

    const cleanOutput = stripAnsi(rawOutput);
    const scoreMatch = cleanOutput.match(/(?:score|health)[:\s]+(\d{1,3})\s*(?:\/\s*100)?/i);
    const score = scoreMatch ? Math.min(100, Number(scoreMatch[1])) : null;
    const findings: SkillDiagnosticFindingDto[] = [];

    for (const line of cleanOutput.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (/\berror\b/i.test(trimmed) || trimmed.startsWith('✖') || trimmed.startsWith('✗')) {
        findings.push({ severity: 'error', message: trimmed });
      } else if (/\bwarn(?:ing)?\b/i.test(trimmed) || trimmed.startsWith('⚠')) {
        findings.push({ severity: 'warning', message: trimmed });
      }
      if (findings.length >= 40) break;
    }

    return {
      skillSlug: 'react-doctor',
      projectId,
      targetPath: displayTarget,
      ok: exitOk && findings.every((f) => f.severity !== 'error'),
      summary:
        score !== null
          ? `React Doctor health score: ${score}/100 (${findings.length} finding(s)).`
          : exitOk
            ? `React Doctor scan completed (${findings.length} finding(s)).`
            : `React Doctor scan failed or exited non-zero (${findings.length} finding(s)).`,
      score,
      findings,
      rawOutput: cleanOutput.slice(0, 12000),
      ranAt: new Date().toISOString(),
    };
  }

  private async runArchitectureScan(
    projectId: string,
    canonicalPath: string,
    label: string,
  ): Promise<SkillDiagnosticResultDto> {
    const findings: SkillDiagnosticFindingDto[] = [];
    const hotspotCounts = new Map<string, number>();

    try {
      const { stdout } = await execFileAsync(
        'git',
        ['log', '-n', '40', '--name-only', '--pretty=format:'],
        { cwd: canonicalPath, timeout: 10000, maxBuffer: 512 * 1024 },
      );
      for (const line of stdout.split('\n')) {
        const f = line.trim();
        if (!f) continue;
        hotspotCounts.set(f, (hotspotCounts.get(f) ?? 0) + 1);
      }
    } catch {
      // Not a git repo or git unavailable — continue with static file scan
    }

    const topHotspots = Array.from(hotspotCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8);

    for (const [file, count] of topHotspots) {
      findings.push({
        severity: 'info',
        file,
        message: `Churn hotspot: modified ${count} times in the last 40 commits (candidate for deepening review).`,
      });
    }

    const largeFiles: Array<{ file: string; lines: number }> = [];
    await this.walkCodeFiles(canonicalPath, canonicalPath, async (relPath, fullPath) => {
      try {
        const text = await readFile(fullPath, 'utf8');
        const lineCount = text.split('\n').length;
        if (lineCount > 450) {
          largeFiles.push({ file: relPath, lines: lineCount });
        }
      } catch {
        // skip unreadable
      }
    });

    largeFiles.sort((a, b) => b.lines - a.lines);
    for (const item of largeFiles.slice(0, 12)) {
      findings.push({
        severity: item.lines > 750 ? 'warning' : 'info',
        file: item.file,
        message: `Large module (${item.lines} lines) — check for shallow helpers or seam splitting opportunities.`,
      });
    }

    return {
      skillSlug: 'improve-codebase-architecture',
      projectId,
      targetPath: label,
      ok: true,
      summary: `Scanned repository hotspots (${topHotspots.length} churn hotspots, ${largeFiles.length} modules >450 lines).`,
      score: null,
      findings,
      rawOutput: findings.map((f) => `[${f.severity.toUpperCase()}] ${f.file ?? ''}: ${f.message}`).join('\n'),
      ranAt: new Date().toISOString(),
    };
  }

  private async walkCodeFiles(
    rootDir: string,
    currentDir: string,
    visitor: (relPath: string, fullPath: string) => Promise<void>,
    depth = 0,
  ): Promise<void> {
    if (depth > 6) return;
    let entries: string[];
    try {
      entries = await readdir(currentDir);
    } catch {
      return;
    }

    for (const entry of entries) {
      if (
        entry === 'node_modules' ||
        entry === 'dist' ||
        entry === 'build' ||
        entry === '.git' ||
        entry === '.next' ||
        entry === 'coverage'
      ) {
        continue;
      }
      const contained = this.resolveContainedPath(rootDir, relative(rootDir, join(currentDir, entry)));
      if (!contained) continue;

      let st;
      try {
        st = await lstat(contained);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        await this.walkCodeFiles(rootDir, contained, visitor, depth + 1);
      } else if (/\.(ts|tsx|js|jsx|py|go)$/.test(entry) && st.size < 512 * 1024) {
        await visitor(relative(rootDir, contained), contained);
      }
    }
  }

  private async resolveSkillRoots(userId: string, projectId?: string): Promise<SkillRoot[]> {
    const roots: SkillRoot[] = [];

    if (projectId) {
      await this.projectAccess.assertAccess(projectId, userId, 'viewer');
      const [ws] = await this.drizzleService.db
        .select()
        .from(projectWorkingStates)
        .where(eq(projectWorkingStates.projectId, projectId))
        .limit(1);
      if (ws?.repositoryPath) {
        try {
          const { canonicalPath } = this.analyzer.resolveAuthorizedDirectory(ws.repositoryPath);
          const projSkills = this.resolveContainedPath(canonicalPath, join('.agents', 'skills'));
          if (projSkills && existsSync(projSkills)) {
            roots.push({ source: 'project', dir: projSkills });
          }
        } catch {
          // Ignore unauthorized or missing repo path
        }
      }
    }

    const cwdSkills = resolve(process.cwd(), '.agents', 'skills');
    if (existsSync(cwdSkills)) {
      roots.push({ source: 'workspace', dir: cwdSkills });
    }

    const home = homedir();
    const geminiGlobal = join(home, '.gemini', 'config', 'skills');
    if (existsSync(geminiGlobal)) {
      roots.push({ source: 'gemini_global', dir: geminiGlobal });
    }

    const agentsGlobal = join(home, '.agents', 'skills');
    if (existsSync(agentsGlobal)) {
      roots.push({ source: 'agents_global', dir: agentsGlobal });
    }

    return roots;
  }

  private async scanRoot(root: SkillRoot): Promise<ParsedSkill[]> {
    let entries: string[];
    try {
      entries = await readdir(root.dir);
    } catch {
      return [];
    }

    const results: ParsedSkill[] = [];
    for (const entry of entries) {
      if (!SLUG_RE.test(entry)) continue;
      const skillDir = this.resolveContainedPath(root.dir, entry);
      if (!skillDir) continue;
      const skillFile = this.resolveContainedPath(skillDir, 'SKILL.md');
      if (!skillFile || !existsSync(skillFile)) continue;
      try {
        results.push(await this.parseSkillFile(entry, root.source, skillDir, skillFile));
      } catch {
        // Skip unreadable skill files
      }
    }
    return results;
  }

  private async parseSkillFile(
    slug: string,
    source: SkillSource,
    skillDir: string,
    skillFile: string,
  ): Promise<ParsedSkill> {
    const rawContent = await readFile(skillFile, 'utf8');
    const content = rawContent.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
    const lines = content.split('\n');

    let name = slug;
    let description = '';
    let license: string | null = null;
    let body = content;

    // Linear-time frontmatter parser (ReDoS-safe)
    if (lines[0]?.trim() === '---') {
      const endLineIdx = lines.findIndex((line, i) => i > 0 && line.trim() === '---');
      if (endLineIdx !== -1) {
        const fmLines = lines.slice(1, endLineIdx);
        body = lines.slice(endLineIdx + 1).join('\n').trim();
        const parsedFm = parseFrontmatterLines(fmLines);
        if (parsedFm.name) name = parsedFm.name;
        if (parsedFm.description) description = parsedFm.description;
        if (parsedFm.license) license = parsedFm.license;
      }
    }

    if (!description) {
      description =
        lines.find((l) => l.trim() && !l.trim().startsWith('#') && l.trim() !== '---')?.trim() ?? '';
    }

    const referenceFiles = await this.listReferenceFiles(skillDir);
    const tags = SKILL_KEYWORD_HINTS[slug]?.slice(0, 4) ?? [];

    return {
      summary: {
        slug,
        name,
        description,
        license,
        source,
        path: `${source}/${slug}/SKILL.md`,
        hasReferences: referenceFiles.length > 0,
        referenceFiles,
        tags,
        executable: EXECUTABLE_SKILLS.has(slug),
        lineCount: lines.length,
      },
      content,
      body,
      skillDir,
    };
  }

  private async listReferenceFiles(skillDir: string): Promise<string[]> {
    const refsDir = this.resolveContainedPath(skillDir, 'references');
    if (!refsDir || !existsSync(refsDir)) return [];
    const found: string[] = [];

    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > 2 || found.length >= 12) return;
      let entries: string[];
      try {
        entries = await readdir(dir);
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = this.resolveContainedPath(skillDir, relative(skillDir, join(dir, entry)));
        if (!full) continue;
        try {
          const st = await lstat(full);
          if (st.isSymbolicLink()) continue;
          if (st.isDirectory()) {
            await walk(full, depth + 1);
          } else if (entry.endsWith('.md')) {
            found.push(relative(skillDir, full));
          }
        } catch {
          // ignore
        }
      }
    };

    await walk(refsDir, 0);
    return found.sort();
  }

  private async readReferences(skillDir: string, referenceFiles: string[]): Promise<SkillReferenceDto[]> {
    const out: SkillReferenceDto[] = [];
    for (const relPath of referenceFiles.slice(0, 10)) {
      const full = this.resolveContainedPath(skillDir, relPath);
      if (!full) {
        out.push({ name: relPath, content: '' });
        continue;
      }
      try {
        const st = await lstat(full);
        if (st.isSymbolicLink() || st.size > 256 * 1024) {
          out.push({ name: relPath, content: '' });
          continue;
        }
        out.push({ name: relPath, content: await readFile(full, 'utf8') });
      } catch {
        out.push({ name: relPath, content: '' });
      }
    }
    return out;
  }

  private resolveContainedPath(parentDir: string, childRelPath: string): string | null {
    try {
      const realParent = realpathSync(parentDir);
      const candidate = resolve(realParent, childRelPath);
      const realCandidate = existsSync(candidate) ? realpathSync(candidate) : candidate;
      const rel = relative(realParent, realCandidate);
      if (rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))) {
        return realCandidate;
      }
      return null;
    } catch {
      return null;
    }
  }
}

function parseFrontmatterLines(fmLines: string[]): {
  name?: string;
  description?: string;
  license?: string;
} {
  const result: { name?: string; description?: string; license?: string } = {};
  let i = 0;

  while (i < fmLines.length) {
    const line = fmLines[i] ?? '';
    const match = line.match(/^(name|description|license):\s*(.*)$/);
    if (!match) {
      i++;
      continue;
    }
    const key = match[1] as 'name' | 'description' | 'license';
    const rawVal = (match[2] ?? '').trim();

    if (key === 'description' && (rawVal === '>' || rawVal === '|-' || rawVal === '|+' || rawVal === '|' || rawVal === '>-')) {
      const collected: string[] = [];
      i++;
      while (i < fmLines.length) {
        const nextLine = fmLines[i] ?? '';
        if (nextLine.trim() !== '' && !/^[ \t]/.test(nextLine)) {
          break;
        }
        if (nextLine.trim()) collected.push(nextLine.trim());
        i++;
      }
      result.description = collected.join(' ');
      continue;
    }

    result[key] = stripMatchingQuotes(rawVal);
    i++;
  }

  return result;
}

function stripMatchingQuotes(val: string): string {
  if (val.length >= 2) {
    const first = val[0];
    const last = val[val.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return val.slice(1, -1);
    }
  }
  return val;
}

function stripAnsi(input: string): string {
  // eslint-disable-next-line no-control-regex
  return input.replace(/\u001b\[[0-9;]*m/g, '');
}
