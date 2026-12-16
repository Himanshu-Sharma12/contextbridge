/**
 * Minimal, dependency-free implementation of the .gitignore pattern language used by the
 * read-only project scanner. Supported: comments, negation (`!`), directory-only patterns
 * (`foo/`), anchored patterns (`/foo`, `a/b`), `*`, `?`, `[...]` classes and `**`.
 *
 * Matching is case-insensitive (git's behaviour on macOS/Windows), which errs on the side of
 * excluding more files from the scan.
 */
interface GitIgnoreRule {
  readonly regex: RegExp;
  readonly negated: boolean;
  readonly directoryOnly: boolean;
  /** Pattern without a slash: matches the entry name at any depth. */
  readonly matchBasename: boolean;
}

const REGEX_SPECIAL = /[\\^$.*+?()[\]{}|/]/g;

function escapeLiteral(char: string): string {
  return char.replace(REGEX_SPECIAL, '\\$&');
}

/** Translates the glob body of a gitignore pattern into a regular expression source. */
function globToRegexSource(glob: string): string {
  let out = '';
  let i = 0;
  while (i < glob.length) {
    const char = glob[i] as string;

    if (char === '*') {
      if (glob[i + 1] === '*') {
        const atStart = i === 0 || glob[i - 1] === '/';
        const next = glob[i + 2];
        if (atStart && next === '/') {
          out += '(?:.*/)?'; // `**/` -> zero or more directories
          i += 3;
          continue;
        }
        if (atStart && next === undefined) {
          out += '.*'; // trailing `**` -> everything below
          i += 2;
          continue;
        }
        out += '.*';
        i += 2;
        continue;
      }
      out += '[^/]*';
      i += 1;
      continue;
    }

    if (char === '?') {
      out += '[^/]';
      i += 1;
      continue;
    }

    if (char === '[') {
      const close = glob.indexOf(']', i + 2);
      if (close === -1) {
        out += '\\[';
        i += 1;
        continue;
      }
      let body = glob.slice(i + 1, close);
      if (body.startsWith('!')) body = `^${body.slice(1)}`;
      out += `[${body.replace(/\\/g, '\\\\')}]`;
      i = close + 1;
      continue;
    }

    if (char === '\\' && i + 1 < glob.length) {
      out += escapeLiteral(glob[i + 1] as string);
      i += 2;
      continue;
    }

    out += escapeLiteral(char);
    i += 1;
  }
  return out;
}

function parseLine(rawLine: string): GitIgnoreRule | null {
  let line = rawLine.replace(/\r$/, '');
  line = line.replace(/(?<!\\)\s+$/, ''); // trailing spaces are insignificant unless escaped
  if (line.length === 0 || line.startsWith('#')) return null;

  let negated = false;
  if (line.startsWith('!')) {
    negated = true;
    line = line.slice(1);
  } else if (line.startsWith('\\!') || line.startsWith('\\#')) {
    line = line.slice(1);
  }

  let directoryOnly = false;
  if (line.endsWith('/')) {
    directoryOnly = true;
    line = line.slice(0, -1);
  }
  if (line.length === 0) return null;

  const anchored = line.startsWith('/') || line.includes('/');
  if (line.startsWith('/')) line = line.slice(1);
  if (line.length === 0) return null;

  try {
    return {
      regex: new RegExp(`^${globToRegexSource(line)}$`, 'i'),
      negated,
      directoryOnly,
      matchBasename: !anchored,
    };
  } catch {
    return null; // malformed pattern: ignore it rather than failing the scan
  }
}

export class GitIgnoreMatcher {
  private constructor(private readonly rules: readonly GitIgnoreRule[]) {}

  static parse(content: string): GitIgnoreMatcher {
    const rules: GitIgnoreRule[] = [];
    for (const line of content.split('\n')) {
      const rule = parseLine(line);
      if (rule) rules.push(rule);
    }
    return new GitIgnoreMatcher(rules);
  }

  get ruleCount(): number {
    return this.rules.length;
  }

  /**
   * @param relativePath POSIX path relative to the directory that contains the .gitignore file
   * @returns `true` = ignored, `false` = explicitly re-included, `undefined` = no rule applies
   */
  test(relativePath: string, isDirectory: boolean): boolean | undefined {
    const name = relativePath.slice(relativePath.lastIndexOf('/') + 1);
    let verdict: boolean | undefined;
    for (const rule of this.rules) {
      if (rule.directoryOnly && !isDirectory) continue;
      const subject = rule.matchBasename ? name : relativePath;
      if (rule.regex.test(subject)) verdict = !rule.negated;
    }
    return verdict;
  }
}

export interface ScopedGitIgnore {
  /** Directory (relative to the scan root, POSIX, '' for the root) holding the .gitignore file. */
  readonly baseDir: string;
  readonly matcher: GitIgnoreMatcher;
}

/**
 * Evaluates a chain of .gitignore files (root first, deepest last). A deeper file takes
 * precedence over a shallower one, exactly like git.
 */
export function isGitIgnored(
  chain: readonly ScopedGitIgnore[],
  relativePathFromRoot: string,
  isDirectory: boolean,
): boolean {
  for (let i = chain.length - 1; i >= 0; i--) {
    const scoped = chain[i] as ScopedGitIgnore;
    let relative = relativePathFromRoot;
    if (scoped.baseDir) {
      if (!relativePathFromRoot.startsWith(`${scoped.baseDir}/`)) continue;
      relative = relativePathFromRoot.slice(scoped.baseDir.length + 1);
    }
    const verdict = scoped.matcher.test(relative, isDirectory);
    if (verdict !== undefined) return verdict;
  }
  return false;
}
