import { type FormEvent, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ExplanationDepth,
  ThemePreference,
  UpdateUserPreferences,
  UserPreferences,
} from '@contextbridge/shared-types';
import { ApiClientError, apiRequest } from '../../lib/api-client';

export function PreferencesPage() {
  const queryClient = useQueryClient();

  const prefsQuery = useQuery({
    queryKey: ['users', 'me', 'preferences'],
    queryFn: () => apiRequest<UserPreferences>('/users/me/preferences'),
  });

  const [depth, setDepth] = useState<ExplanationDepth>('intermediate');
  const [theme, setTheme] = useState<ThemePreference>('system');
  const [allowWorkstyle, setAllowWorkstyle] = useState(true);
  const [requireApproval, setRequireApproval] = useState(true);
  const [redactSecrets, setRedactSecrets] = useState(true);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);

  useEffect(() => {
    if (prefsQuery.data) {
      setDepth(prefsQuery.data.defaultExplanationDepth);
      setTheme(prefsQuery.data.theme);
      setAllowWorkstyle(prefsQuery.data.privacySettings.allowWorkstyleObservation);
      setRequireApproval(prefsQuery.data.privacySettings.requireApprovalForMemoryPromotion);
      setRedactSecrets(prefsQuery.data.privacySettings.redactDetectedSecretsOnImport);
    }
  }, [prefsQuery.data]);

  const updateMutation = useMutation({
    mutationFn: (payload: UpdateUserPreferences) =>
      apiRequest<UserPreferences>('/users/me/preferences', {
        method: 'PATCH',
        body: payload,
      }),
    onSuccess: (updated) => {
      queryClient.setQueryData(['users', 'me', 'preferences'], updated);
      setSavedMessage('Preferences saved.');
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSavedMessage(null);
    updateMutation.mutate({
      defaultExplanationDepth: depth,
      theme,
      privacySettings: {
        allowWorkstyleObservation: allowWorkstyle,
        requireApprovalForMemoryPromotion: requireApproval,
        redactDetectedSecretsOnImport: redactSecrets,
      },
    });
  }

  if (prefsQuery.isLoading) {
    return (
      <div className="rounded-xl border border-border bg-surface p-6 text-sm text-muted">
        Loading preferences...
      </div>
    );
  }

  if (prefsQuery.isError) {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-800">
        Failed to load preferences.
      </div>
    );
  }

  return (
    <section className="rounded-xl border border-border bg-surface p-6 shadow-sm">
      <h2 className="text-base font-semibold text-ink">User Preferences</h2>
      <p className="mt-1 text-sm text-muted">
        Persisted in PostgreSQL (<code className="text-xs">user_preferences</code>) for your account.
      </p>

      {savedMessage && (
        <div
          role="status"
          className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800"
        >
          {savedMessage}
        </div>
      )}

      {updateMutation.isError && (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
        >
          {updateMutation.error instanceof ApiClientError
            ? updateMutation.error.message
            : 'Unable to update preferences.'}
        </div>
      )}

      <form onSubmit={handleSubmit} className="mt-6 space-y-5">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="pref-depth" className="block text-sm font-medium text-ink">
              Default explanation depth
            </label>
            <select
              id="pref-depth"
              value={depth}
              onChange={(e) => setDepth(e.target.value as ExplanationDepth)}
              className="mt-1 w-full rounded-lg border border-border bg-white px-3 py-2 text-sm text-ink outline-none focus:border-accent"
            >
              <option value="beginner">Beginner</option>
              <option value="intermediate">Intermediate</option>
              <option value="advanced">Advanced</option>
            </select>
          </div>

          <div>
            <label htmlFor="pref-theme" className="block text-sm font-medium text-ink">
              Theme
            </label>
            <select
              id="pref-theme"
              value={theme}
              onChange={(e) => setTheme(e.target.value as ThemePreference)}
              className="mt-1 w-full rounded-lg border border-border bg-white px-3 py-2 text-sm text-ink outline-none focus:border-accent"
            >
              <option value="system">System</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </div>
        </div>

        <fieldset className="space-y-3 border-t border-border pt-4">
          <legend className="text-sm font-medium text-ink">Privacy & Trust Controls</legend>

          <label className="flex items-start gap-3 text-sm text-ink">
            <input
              type="checkbox"
              checked={allowWorkstyle}
              onChange={(e) => setAllowWorkstyle(e.target.checked)}
              className="mt-1 h-4 w-4 rounded border-border text-accent"
            />
            <span>Allow Workstyle DNA observation signals</span>
          </label>

          <label className="flex items-start gap-3 text-sm text-ink">
            <input
              type="checkbox"
              checked={requireApproval}
              onChange={(e) => setRequireApproval(e.target.checked)}
              className="mt-1 h-4 w-4 rounded border-border text-accent"
            />
            <span>Require explicit approval before promoting candidate memories</span>
          </label>

          <label className="flex items-start gap-3 text-sm text-ink">
            <input
              type="checkbox"
              checked={redactSecrets}
              onChange={(e) => setRedactSecrets(e.target.checked)}
              className="mt-1 h-4 w-4 rounded border-border text-accent"
            />
            <span>Redact detected secrets on conversation import</span>
          </label>
        </fieldset>

        <div className="pt-2">
          <button
            type="submit"
            disabled={updateMutation.isPending}
            className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white transition hover:bg-accent-hover disabled:opacity-60"
          >
            {updateMutation.isPending ? 'Saving...' : 'Save preferences'}
          </button>
        </div>
      </form>
    </section>
  );
}
