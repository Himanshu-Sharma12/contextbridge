import type {
  CaptureOrigin,
  HandoffPlatformDto,
  HandoffSnapshotDto,
  TaggedItemDto,
} from '@contextbridge/shared-types';
import { redact } from './working-state.helpers';

const MAX_MARKDOWN_CHARS = 60_000;
const MAX_DETAIL_CHARS = 300;
const MAX_MEMORY_CHARS = 400;

const TAG: Record<CaptureOrigin | 'unknown', string> = {
  automatic: '[auto]',
  manual: '[manual]',
  inferred: '[inferred]',
  unknown: '[unknown]',
};

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

function actorText(actor: { provider: string | null; model: string | null }): string {
  const parts = [actor.provider, actor.model].filter(Boolean);
  return parts.length > 0 ? ` (${parts.join(' / ')})` : '';
}

function itemLine(item: TaggedItemDto): string {
  const detail = item.detail ? ` — ${clip(oneLine(item.detail), MAX_DETAIL_CHARS)}` : '';
  return `- ${TAG[item.origin]} ${oneLine(item.title)}${detail}${actorText(item.actor)}`;
}

function section(title: string, lines: string[], empty?: string): string[] {
  if (lines.length === 0) return empty ? [`## ${title}`, '', empty, ''] : [];
  return [`## ${title}`, '', ...lines, ''];
}

export interface RenderContext {
  version: number;
  platform: HandoffPlatformDto;
}

function howToUse(platform: HandoffPlatformDto): string[] {
  const methods = platform.deliveryMethods;
  const lines = [
    `1. Open a **new ${platform.displayName} session** in the project.`,
    '2. Paste this whole document as your first message, or save it as a file and ask the assistant to read it.',
  ];
  const file = methods.find((m) => m.method === 'workspace_file');
  if (file) lines.push(`3. ${file.note}`);
  lines.push(
    `${file ? '4' : '3'}. Ask the assistant to confirm the **Recommended next action** with you before it changes any file.`,
    '',
    `> ContextBridge did not inject this into ${platform.displayName}: automatic injection is not supported. You are in control of what the tool receives.`,
  );
  for (const limitation of platform.limitations) lines.push(`> ${limitation}`);
  return lines;
}

/** Deterministic rendering of a handoff snapshot for one destination platform. */
export function renderHandoffMarkdown(snapshot: HandoffSnapshotDto, ctx: RenderContext): string {
  const out: string[] = [];
  out.push(
    `# Project handoff: ${snapshot.projectName}`,
    '',
    `_Handoff v${ctx.version} · prepared ${snapshot.generatedAt} · for ${ctx.platform.displayName}_`,
    '',
    '> Prepared by ContextBridge. Every item is tagged: **[auto]** captured by a tool or read from the repository, **[manual]** entered by a person, **[inferred]** derived by ContextBridge heuristics (verify before relying on it).',
    '',
    '## Ground rules for the next AI',
    '',
    '- Treat **[inferred]** items as hypotheses and check them against the repository.',
    '- Test results below were **reported**; ContextBridge did not run them. Re-run the checks before claiming the work is verified.',
    '- Do **not** overwrite files listed under conflicts without asking the user first.',
    '- Do not assume anything not written here: ask the user when information is missing.',
    '',
  );

  if (snapshot.warnings.length > 0) {
    out.push(
      ...section(
        'Read this first (warnings)',
        snapshot.warnings.map((w) => `- **${w.severity.toUpperCase()}** — ${w.message}`),
      ),
    );
  }

  const taskLines = snapshot.task
    ? [`**${snapshot.task.title}** (status: ${snapshot.task.status})`, '', clip(snapshot.task.objective, 1500)]
    : ['_No active task is set._'];
  out.push(...section('Current task', taskLines));

  const stateLines: string[] = [];
  stateLines.push(
    `- Phase: ${snapshot.phase.value ? `${TAG[snapshot.phase.origin]} ${snapshot.phase.value}` : '_not recorded_'}`,
  );
  stateLines.push(
    `- Previous AI: ${[snapshot.source.provider, snapshot.source.model].filter(Boolean).join(' / ') || '_unknown_'} ${TAG[snapshot.source.origin]} — ${snapshot.source.basis}`,
  );
  if (snapshot.summary.value) stateLines.push('', `${TAG[snapshot.summary.origin]} ${clip(snapshot.summary.value, 2000)}`);
  if (snapshot.userNote) stateLines.push('', `**Message from the user** [manual]: ${clip(snapshot.userNote, 2000)}`);
  out.push(...section('Where things stand', stateLines));

  out.push(
    ...section('Completed', snapshot.progress.completed.map(itemLine)),
    ...section('In progress', snapshot.progress.inProgress.map(itemLine)),
    ...section('Pending', snapshot.progress.pending.map(itemLine)),
  );
  const blockerLines = [...snapshot.progress.blocked, ...snapshot.blockers].map(itemLine);
  out.push(...section('Blockers', blockerLines));
  out.push(...section('Unresolved issues', snapshot.unresolvedIssues.map(itemLine)));

  out.push(
    ...section(
      'Files changed',
      snapshot.filesChanged.map(
        (f) => `- ${TAG[f.origin]} \`${f.path}\` (${f.changeType})${actorText(f.actor)} — ${f.occurredAt}`,
      ),
      '_No file changes are recorded. If work was done, the repository state below is the source of truth._',
    ),
  );

  out.push(
    ...section(
      'Tests and verification (as reported)',
      snapshot.tests.map((t) => {
        const counts =
          t.passed !== null || t.failed !== null || t.total !== null
            ? ` — ${t.passed ?? '?'} passed, ${t.failed ?? '?'} failed${t.total !== null ? ` of ${t.total}` : ''}`
            : '';
        const stale = t.possiblyStale ? ' ⚠ possibly stale (files changed or the commit moved after this run)' : '';
        const summary = t.summary ? ` — ${clip(oneLine(t.summary), MAX_DETAIL_CHARS)}` : '';
        return `- ${TAG[t.origin]} \`${t.command}\`: **${t.outcome}**${counts}${summary}${stale} (${t.recordedAt})`;
      }),
      '_No test or verification results are recorded._',
    ),
  );

  out.push(
    ...section('Decisions and implementation notes', [
      ...snapshot.decisions.map(
        (d) => `- ${TAG[d.origin]} **Decision:** ${oneLine(d.title)}${d.detail ? ` — ${clip(oneLine(d.detail), MAX_DETAIL_CHARS)}` : ''} _(${d.basis})_`,
      ),
      ...snapshot.notes.map(itemLine),
    ]),
  );

  out.push(
    ...section(
      'Errors and fixes',
      snapshot.errorsAndFixes.map(
        (e) =>
          `- Failed approach: ${clip(oneLine(e.failedApproach), 200)}; error: ${clip(oneLine(e.errorMessage), 200)}; fix: ${e.workingSolution ? clip(oneLine(e.workingSolution), 200) : 'none recorded'} (${e.solutionStatus})`,
      ),
    ),
  );

  out.push(
    ...section(
      'Conflicts needing human review',
      snapshot.conflicts.map((c) => `- **${c.severity}** \`${c.filePath}\` (${c.kind}, ${c.status}): ${c.summary}`),
    ),
  );

  out.push(...section('Project instructions', snapshot.instructions.map((i) => `- ${clip(oneLine(i), 300)}`)));
  out.push(
    ...section(
      'Relevant memories (verified only)',
      snapshot.memories.map(
        (m) => `- **${oneLine(m.title)}** (${m.memoryType}, ${m.verificationStatus}): ${clip(oneLine(m.content), MAX_MEMORY_CHARS)}`,
      ),
    ),
  );

  if (snapshot.projectContext) {
    const c = snapshot.projectContext;
    const ctxLines = [
      c.languages.length ? `- Languages: ${c.languages.join(', ')}` : '',
      c.frameworks.length ? `- Frameworks: ${c.frameworks.join(', ')}` : '',
      c.databases.length ? `- Data stores: ${c.databases.join(', ')}` : '',
      c.conventions.length ? `- Conventions: ${c.conventions.join('; ')}` : '',
    ].filter(Boolean);
    out.push(...section('Project context (from Project DNA)', ctxLines));
  }

  const repo = snapshot.repository;
  out.push(
    ...section('Repository state', [
      `- Refresh: ${repo.status}${repo.refreshedAt ? ` at ${repo.refreshedAt}` : ''}`,
      `- Branch: ${repo.branch ?? 'unknown'} · commit: ${repo.head ? repo.head.slice(0, 12) : 'unknown'} · uncommitted changes: ${repo.dirty === null ? 'unknown' : repo.dirty ? 'yes' : 'no'}`,
      ...(repo.note ? [`- Note: ${repo.note}`] : []),
    ]),
  );

  out.push(
    ...section('Recommended next action', [
      `${TAG[snapshot.nextAction.origin]} ${snapshot.nextAction.text}`,
      '',
      `_Basis: ${snapshot.nextAction.reason}_`,
    ]),
    ...section('How to use this handoff', howToUse(ctx.platform)),
  );

  const text = redact(out.join('\n')).trimEnd() + '\n';
  if (text.length <= MAX_MARKDOWN_CHARS) return text;
  const notice = '\n\n_…handoff truncated to fit the size limit; the full snapshot is stored in ContextBridge._\n';
  return `${text.slice(0, MAX_MARKDOWN_CHARS - notice.length)}${notice}`;
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
