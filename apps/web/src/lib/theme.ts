import { useEffect } from 'react';
import type { ThemePreference } from '@contextbridge/shared-types';

let detachSystemListener: (() => void) | null = null;

/**
 * Applies a theme preference to <html>: toggles the `dark` class and the native `color-scheme`.
 * `system` follows the operating-system setting and keeps following it while active.
 * Deliberately avoids localStorage: the saved preference lives in the user's account.
 */
export function applyTheme(preference: ThemePreference): void {
  detachSystemListener?.();
  detachSystemListener = null;

  const root = document.documentElement;
  const setDark = (dark: boolean) => {
    root.classList.toggle('dark', dark);
    root.style.colorScheme = dark ? 'dark' : 'light';
    root.dataset.theme = preference;
  };

  if (preference !== 'system') {
    setDark(preference === 'dark');
    return;
  }

  const media =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null;
  setDark(media?.matches ?? false);
  if (media?.addEventListener) {
    const onChange = (event: MediaQueryListEvent) => setDark(event.matches);
    media.addEventListener('change', onChange);
    detachSystemListener = () => media.removeEventListener('change', onChange);
  }
}

/** Applies the signed-in user's saved theme and restores the system theme when unmounted. */
export function useThemePreference(preference: ThemePreference | undefined): void {
  useEffect(() => {
    applyTheme(preference ?? 'system');
  }, [preference]);

  useEffect(() => () => applyTheme('system'), []);
}
