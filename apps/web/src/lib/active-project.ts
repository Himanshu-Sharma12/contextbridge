import { useCallback, useEffect, useState } from 'react';
import type { ProjectSummary } from '@contextbridge/shared-types';

const STORAGE_KEY = 'cb_active_project_id';

/**
 * Shares the currently selected project ID across ContextBridge pages
 * without breaking when the user has no projects or switches accounts.
 */
export function useActiveProjectId(projects: ProjectSummary[] | undefined) {
  const [projectId, setProjectIdState] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_KEY) ?? '';
    } catch {
      return '';
    }
  });

  const setProjectId = useCallback((nextId: string) => {
    setProjectIdState(nextId);
    try {
      if (nextId) {
        localStorage.setItem(STORAGE_KEY, nextId);
      } else {
        localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      // Ignore storage errors in restricted environments
    }
  }, []);

  useEffect(() => {
    if (!projects || projects.length === 0) return;
    if (!projectId || !projects.some((p) => p.id === projectId)) {
      setProjectId(projects[0]!.id);
    }
  }, [projects, projectId, setProjectId]);

  return [projectId, setProjectId] as const;
}
