import { type FormEvent, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  LearningSettingsDto,
  PersonalIntelligenceSnapshotDto,
  WorkstyleObservationDto,
} from '@contextbridge/shared-types';
import { ErrorAlert } from '../../components/ErrorAlert';
import { apiRequest } from '../../lib/api-client';
import { CodingDnaPanel } from './CodingDnaPanel';

function parseCsv(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function PersonalIntelligencePage() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab = searchParams.get('tab');
  const [tab, setTab] = useState<'profile' | 'coding-dna' | 'learning'>(
    initialTab === 'coding-dna' || initialTab === 'learning' ? initialTab : 'profile',
  );
  const selectTab = (next: 'profile' | 'coding-dna' | 'learning') => {
    setTab(next);
    setSearchParams(next === 'profile' ? {} : { tab: next }, { replace: true });
  };
  const snapshotQuery = useQuery({
    queryKey: ['personal-intelligence'],
    queryFn: () => apiRequest<PersonalIntelligenceSnapshotDto>('/personal-intelligence'),
  });

  const [roleTitle, setRoleTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [languages, setLanguages] = useState('');
  const [stack, setStack] = useState('');
  const [tools, setTools] = useState('');
  const [codingStyle, setCodingStyle] = useState('');
  const [communicationStyle, setCommunicationStyle] = useState('');
  const [instructionsText, setInstructionsText] = useState('');
  const [importNotes, setImportNotes] = useState('');
  const [goalTitle, setGoalTitle] = useState('');
  const [sessionPlatform, setSessionPlatform] = useState('chatgpt_export');
  const [sessionTitle, setSessionTitle] = useState('');
  const [sessionRaw, setSessionRaw] = useState('');
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);

  const learningSettingsQuery = useQuery({
    queryKey: ['learning-settings'],
    queryFn: () => apiRequest<LearningSettingsDto>('/learning/settings'),
  });

  const togglePauseMutation = useMutation({
    mutationFn: (learningPaused: boolean) =>
      apiRequest<LearningSettingsDto>('/learning/settings', {
        method: 'PATCH',
        body: { learningPaused },
      }),
    onSuccess: (updated) => {
      queryClient.setQueryData(['learning-settings'], updated);
      setFeedbackMsg(updated.learningPaused ? 'Learning paused.' : 'Learning resumed.');
    },
  });

  const analyzeLearningMutation = useMutation({
    mutationFn: () =>
      apiRequest<{ paused: boolean; observationsCreatedOrUpdated: number; crossProjectPatternsDetected: number }>(
        '/learning/analyze',
        { method: 'POST' },
      ),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['personal-intelligence'] });
      void queryClient.invalidateQueries({ queryKey: ['cross-project-patterns'] });
      setFeedbackMsg(
        res.paused
          ? 'Learning is paused.'
          : `Analyzed patterns: ${res.observationsCreatedOrUpdated} observation(s), ${res.crossProjectPatternsDetected} cross-project pattern(s).`,
      );
    },
  });

  const importSessionMutation = useMutation({
    mutationFn: () =>
      apiRequest('/sessions/import', {
        method: 'POST',
        body: {
          platformId: sessionPlatform,
          title: sessionTitle || `Imported ${sessionPlatform} session`,
          rawContent: sessionRaw,
        },
      }),
    onSuccess: () => {
      setSessionTitle('');
      setSessionRaw('');
      setFeedbackMsg('AI session imported and secret-scanned. Run Learning Analysis to extract patterns.');
      void queryClient.invalidateQueries({ queryKey: ['personal-intelligence'] });
    },
  });

  useEffect(() => {
    const data = snapshotQuery.data;
    if (!data) return;
    setRoleTitle(data.identity.roleTitle ?? '');
    setSummary(data.identity.summary);
    setLanguages(data.identity.primaryLanguages.join(', '));
    setStack(data.identity.preferredStack.join(', '));
    setTools(data.identity.tools.join(', '));
    setCodingStyle(data.workstyle.codingStyle);
    setCommunicationStyle(data.workstyle.communicationStyle);
    setInstructionsText(data.identity.confirmedInstructions.join('\n'));
  }, [snapshotQuery.data]);

  const saveProfileMutation = useMutation({
    mutationFn: () =>
      apiRequest<PersonalIntelligenceSnapshotDto>('/personal-intelligence/profile', {
        method: 'PUT',
        body: {
          roleTitle,
          summary,
          primaryLanguages: parseCsv(languages),
          preferredStack: parseCsv(stack),
          tools: parseCsv(tools),
          codingStyle,
          communicationStyle,
          confirmedInstructions: instructionsText
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean),
        },
      }),
    onSuccess: (updated) => {
      queryClient.setQueryData(['personal-intelligence'], updated);
      setFeedbackMsg('Personal Intelligence Profile saved.');
    },
  });

  const extractMutation = useMutation({
    mutationFn: () =>
      apiRequest<WorkstyleObservationDto[]>('/personal-intelligence/observations/extract', {
        method: 'POST',
        body: { text: importNotes, sourceRef: 'personal-notes-import' },
      }),
    onSuccess: (items) => {
      setImportNotes('');
      void queryClient.invalidateQueries({ queryKey: ['personal-intelligence'] });
      setFeedbackMsg(`Extracted ${items.length} pending-review observation(s).`);
    },
  });

  const reviewObsMutation = useMutation({
    mutationFn: (params: { id: string; action: 'approve' | 'reject' }) =>
      apiRequest<PersonalIntelligenceSnapshotDto>(
        `/personal-intelligence/observations/${params.id}/review`,
        {
          method: 'POST',
          body: { action: params.action, addAsInstruction: params.action === 'approve' },
        },
      ),
    onSuccess: (updated) => {
      queryClient.setQueryData(['personal-intelligence'], updated);
    },
  });

  const addGoalMutation = useMutation({
    mutationFn: () =>
      apiRequest('/personal-intelligence/goals', {
        method: 'POST',
        body: { title: goalTitle },
      }),
    onSuccess: () => {
      setGoalTitle('');
      void queryClient.invalidateQueries({ queryKey: ['personal-intelligence'] });
    },
  });

  const deleteGoalMutation = useMutation({
    mutationFn: (id: string) =>
      apiRequest(`/personal-intelligence/goals/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['personal-intelligence'] });
    },
  });

  function handleSaveProfile(e: FormEvent) {
    e.preventDefault();
    setFeedbackMsg(null);
    saveProfileMutation.mutate();
  }

  const data = snapshotQuery.data;
  const activeError =
    snapshotQuery.error ||
    learningSettingsQuery.error ||
    saveProfileMutation.error ||
    extractMutation.error ||
    reviewObsMutation.error ||
    addGoalMutation.error ||
    deleteGoalMutation.error ||
    importSessionMutation.error ||
    analyzeLearningMutation.error ||
    togglePauseMutation.error;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface p-4 shadow-sm">
        <div>
          <h2 className="text-base font-semibold text-ink">Personal Intelligence & Coding DNA</h2>
          <p className="text-xs text-muted">
            Manage your confirmed developer identity, inspect Personal Coding DNA patterns with
            evidence, and review inferred observations.
          </p>
        </div>
        <div className="inline-flex flex-wrap gap-1.5" role="tablist" aria-label="Personal intelligence sections">
          {(
            [
              ['profile', 'Profile & Identity'],
              ['coding-dna', 'Personal Coding DNA'],
              ['learning', 'Observations, Goals & Sessions'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => selectTab(id)}
              className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                tab === id
                  ? 'border-accent bg-accent text-white'
                  : 'border-border bg-canvas text-ink hover:bg-slate-100'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <ErrorAlert error={activeError} />
      {snapshotQuery.isLoading && (
        <p role="status" className="text-sm text-muted">Loading Personal Intelligence Profile...</p>
      )}
      {feedbackMsg && (
        <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          {feedbackMsg}
        </div>
      )}

      {tab === 'coding-dna' && <CodingDnaPanel />}

      {tab === 'profile' && (
        <form
          onSubmit={handleSaveProfile}
          className="rounded-xl border border-border bg-surface p-6 shadow-sm space-y-4"
        >
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-ink">Personal Intelligence Profile</h2>
            <p className="text-xs text-muted">
              Private to your account. Confirmed instructions are injected into Context Studio.
            </p>
          </div>
          <button
            type="submit"
            disabled={saveProfileMutation.isPending}
            className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white hover:opacity-95 disabled:opacity-60"
          >
            {saveProfileMutation.isPending ? 'Saving...' : 'Save Profile'}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="pi-role-title" className="block text-xs font-medium text-muted">Role Title</label>
            <input
              id="pi-role-title"
              value={roleTitle}
              onChange={(e) => setRoleTitle(e.target.value)}
              placeholder="e.g. Senior Backend Engineer"
              className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="pi-languages" className="block text-xs font-medium text-muted">
              Primary Languages (comma-separated)
            </label>
            <input
              id="pi-languages"
              value={languages}
              onChange={(e) => setLanguages(e.target.value)}
              placeholder="TypeScript, Python, SQL"
              className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="pi-stack" className="block text-xs font-medium text-muted">
              Preferred Stack (comma-separated)
            </label>
            <input
              id="pi-stack"
              value={stack}
              onChange={(e) => setStack(e.target.value)}
              placeholder="NestJS, React, PostgreSQL, Drizzle"
              className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="pi-tools" className="block text-xs font-medium text-muted">Tools (comma-separated)</label>
            <input
              id="pi-tools"
              value={tools}
              onChange={(e) => setTools(e.target.value)}
              placeholder="Docker, Vitest, pnpm"
              className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
            />
          </div>
        </div>

        <div>
          <label htmlFor="pi-summary" className="block text-xs font-medium text-muted">Profile Summary</label>
          <textarea
            id="pi-summary"
            rows={2}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="Describe your engineering background and focus areas..."
            className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
          />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="pi-coding-style" className="block text-xs font-medium text-muted">Coding Style</label>
            <textarea
              id="pi-coding-style"
              rows={2}
              value={codingStyle}
              onChange={(e) => setCodingStyle(e.target.value)}
              placeholder="Strict types, small pure functions, early returns..."
              className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="pi-comm-style" className="block text-xs font-medium text-muted">Communication Style</label>
            <textarea
              id="pi-comm-style"
              rows={2}
              value={communicationStyle}
              onChange={(e) => setCommunicationStyle(e.target.value)}
              placeholder="Direct, code-first, explicit about tradeoffs..."
              className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
            />
          </div>
        </div>

        <div>
          <label htmlFor="pi-instructions" className="block text-xs font-medium text-muted">
            Confirmed AI Instructions (one per line)
          </label>
          <textarea
            id="pi-instructions"
            rows={3}
            value={instructionsText}
            onChange={(e) => setInstructionsText(e.target.value)}
            placeholder="Always run typecheck and tests before claiming completion."
            className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm font-mono"
          />
        </div>
      </form>
      )}

      {tab === 'learning' && (
      <>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-border bg-surface p-6 shadow-sm space-y-4">
          <div>
            <h2 className="text-base font-semibold text-ink">
              Extract Inferred Preferences (Requires Review)
            </h2>
            <p className="text-xs text-muted">
              Paste notes or chat snippets. Inferences stay{' '}
              <code>pending_review</code> until you approve them.
            </p>
          </div>

          <textarea
            aria-label="Notes or chat snippets to extract preferences"
            rows={3}
            value={importNotes}
            onChange={(e) => setImportNotes(e.target.value)}
            placeholder="- Always prefer parameterized SQL queries.&#10;- Use Vitest for integration tests."
            className="w-full rounded-lg border border-border px-3 py-2 text-sm"
          />
          <button
            type="button"
            disabled={importNotes.trim().length < 10 || extractMutation.isPending}
            onClick={() => extractMutation.mutate()}
            className="rounded-lg border border-border bg-white px-3.5 py-2 text-sm font-medium text-ink hover:bg-slate-50 disabled:opacity-50"
          >
            Extract Observations
          </button>

          <div className="space-y-2">
            {(data?.observations ?? []).map((obs) => (
              <div
                key={obs.id}
                className="flex items-start justify-between gap-3 rounded-lg border border-border bg-canvas p-3 text-xs"
              >
                <div>
                  <span className="font-semibold uppercase text-muted">{obs.signalType}</span> ·{' '}
                  <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[11px]">
                    {obs.status}
                  </span>
                  {obs.classification && (
                    <span className="ml-1 rounded bg-teal-100 px-1.5 py-0.5 text-[11px] text-teal-800">
                      {obs.classification} ({obs.occurrenceCount ?? 1}x)
                    </span>
                  )}
                  <p className="mt-1 text-sm text-ink">{obs.observation}</p>
                </div>
                {obs.status === 'pending_review' && (
                  <div className="flex shrink-0 gap-1.5">
                    <button
                      type="button"
                      onClick={() => reviewObsMutation.mutate({ id: obs.id, action: 'approve' })}
                      className="rounded bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white"
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      onClick={() => reviewObsMutation.mutate({ id: obs.id, action: 'reject' })}
                      className="rounded bg-slate-200 px-2.5 py-1 text-xs font-medium text-ink"
                    >
                      Reject
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-xl border border-border bg-surface p-6 shadow-sm space-y-4">
          <h2 className="text-base font-semibold text-ink">Active Goals</h2>
          <div className="flex gap-2">
            <input
              aria-label="New learning or delivery goal"
              value={goalTitle}
              onChange={(e) => setGoalTitle(e.target.value)}
              placeholder="Add a learning or delivery goal..."
              className="flex-1 rounded-lg border border-border px-3 py-2 text-sm"
            />
            <button
              type="button"
              disabled={goalTitle.trim().length < 2 || addGoalMutation.isPending}
              onClick={() => addGoalMutation.mutate()}
              className="rounded-lg bg-accent px-3.5 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              Add Goal
            </button>
          </div>
          <ul className="space-y-2">
            {(data?.goals ?? []).map((goal) => (
              <li
                key={goal.id}
                className="flex items-center justify-between rounded-lg border border-border bg-canvas px-3 py-2 text-sm"
              >
                <span className="text-ink">{goal.title}</span>
                <button
                  type="button"
                  onClick={() => deleteGoalMutation.mutate(goal.id)}
                  className="text-xs text-red-600 hover:underline"
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <section className="rounded-xl border border-border bg-surface p-6 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-ink">
              Universal AI Session Import & Learning Controls
            </h2>
            <p className="text-xs text-muted">
              Import authorized transcripts from ChatGPT, Claude Code, Cursor, Gemini, or Ollama
              (secret-scanned).
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() =>
                togglePauseMutation.mutate(!(learningSettingsQuery.data?.learningPaused ?? false))
              }
              className="rounded-lg border border-border bg-white px-3 py-1.5 text-xs font-medium text-ink"
            >
              {learningSettingsQuery.data?.learningPaused ? 'Resume Learning' : 'Pause Learning'}
            </button>
            <button
              type="button"
              onClick={() => analyzeLearningMutation.mutate()}
              className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white"
            >
              Run Learning Analysis
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <select
            aria-label="AI session platform"
            value={sessionPlatform}
            onChange={(e) => setSessionPlatform(e.target.value)}
            className="rounded-lg border border-border px-3 py-2 text-sm"
          >
            <option value="chatgpt_export">ChatGPT Export</option>
            <option value="claude_code_jsonl">Claude Code JSONL</option>
            <option value="cursor_export">Cursor / Windsurf / Antigravity</option>
            <option value="gemini">Gemini</option>
            <option value="ollama_local">Ollama Local</option>
            <option value="generic_markdown">Generic Markdown / Text</option>
          </select>
          <input
            aria-label="Session title"
            value={sessionTitle}
            onChange={(e) => setSessionTitle(e.target.value)}
            placeholder="Session title"
            className="rounded-lg border border-border px-3 py-2 text-sm"
          />
        </div>
        <textarea
          aria-label="Exported AI session content"
          rows={3}
          value={sessionRaw}
          onChange={(e) => setSessionRaw(e.target.value)}
          placeholder="Paste exported JSON, JSONL, or Markdown conversation..."
          className="w-full rounded-lg border border-border px-3 py-2 text-xs font-mono"
        />
        <button
          type="button"
          disabled={sessionRaw.trim().length < 5 || importSessionMutation.isPending}
          onClick={() => importSessionMutation.mutate()}
          className="rounded-lg border border-border bg-white px-4 py-2 text-sm font-medium text-ink disabled:opacity-50"
        >
          {importSessionMutation.isPending ? 'Importing...' : 'Import AI Session'}
        </button>
      </section>
      </>
      )}
    </div>
  );
}
