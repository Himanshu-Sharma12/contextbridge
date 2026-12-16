import { useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { UserPreferences } from '@contextbridge/shared-types';
import { apiRequest } from '../../lib/api-client';
import { useThemePreference } from '../../lib/theme';
import { useAuth } from '../auth/AuthContext';
import { GlobalSearchOverlay } from '../global-search/GlobalSearchOverlay';

const NAV_GROUPS: Array<{ label: string; items: Array<{ to: string; label: string; end: boolean }> }> = [
  {
    label: 'Workspace',
    items: [
      { to: '/', label: 'Overview', end: true },
      { to: '/personal', label: 'Personal Intelligence', end: false },
      { to: '/projects', label: 'Projects & Project DNA', end: false },
    ],
  },
  {
    label: 'Knowledge',
    items: [
      { to: '/memories', label: 'Memory Center', end: false },
      { to: '/documents', label: 'Documents', end: false },
      { to: '/context-studio', label: 'Context Studio', end: false },
      { to: '/skills', label: 'Agent Skills', end: false },
    ],
  },
  {
    label: 'Execution',
    items: [
      { to: '/working-state', label: 'Working State & Handoff', end: false },
      { to: '/workflow', label: 'Project Workflow', end: false },
      { to: '/handoff', label: 'AI Handoff', end: false },
      { to: '/outcomes', label: 'Task History & Outcomes', end: false },
    ],
  },
  {
    label: 'Analytics & System',
    items: [
      { to: '/ai-usage', label: 'AI Usage & Efficiency', end: false },
      { to: '/settings', label: 'Settings', end: false },
    ],
  },
];

const NAV_ITEMS = NAV_GROUPS.flatMap((g) => g.items);

export function DashboardLayout() {
  const { user, logout } = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const location = useLocation();

  // Same query key as the Settings page, so saving a new theme there updates the layout instantly.
  const preferencesQuery = useQuery({
    queryKey: ['users', 'me', 'preferences'],
    queryFn: () => apiRequest<UserPreferences>('/users/me/preferences'),
  });
  useThemePreference(preferencesQuery.data?.theme);

  const currentItem = NAV_ITEMS.find((item) =>
    item.end ? location.pathname === item.to : location.pathname.startsWith(item.to),
  );
  const currentTitle =
    location.pathname === '/preferences' ? 'Settings' : (currentItem?.label ?? 'Overview');

  async function handleLogout() {
    setIsLoggingOut(true);
    try {
      await logout();
    } finally {
      setIsLoggingOut(false);
    }
  }

  return (
    <div className="min-h-screen bg-canvas text-ink md:flex">
      {/* Mobile backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-20 bg-slate-900/40 md:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-30 flex w-64 flex-col border-r border-border bg-surface transition-transform duration-150 md:static md:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex h-16 items-center justify-between border-b border-border px-5">
          <div>
            <span className="text-sm font-semibold tracking-tight text-ink">
              ContextBridge
            </span>
            <p className="text-[11px] text-muted">Continuous AI Memory</p>
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="rounded-md p-1.5 text-muted hover:bg-slate-100 md:hidden"
            aria-label="Close navigation"
          >
            ✕
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4" aria-label="Primary">
          {NAV_GROUPS.map((group, gi) => (
            <div key={group.label} className={gi > 0 ? 'mt-5' : ''}>
              <p className="mb-1.5 px-3 text-[11px] font-medium text-muted">{group.label}</p>
              <div className="space-y-0.5">
                {group.items.map((item) => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    onClick={() => setMobileMenuOpen(false)}
                    className={({ isActive }) =>
                      `relative flex h-8.5 items-center rounded-md px-3 py-1.5 text-[13px] font-medium transition ${
                        isActive
                          ? 'bg-canvas text-ink before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-full before:bg-accent'
                          : 'text-muted hover:bg-canvas/70 hover:text-ink'
                      }`
                    }
                  >
                    {item.label}
                  </NavLink>
                ))}
              </div>
            </div>
          ))}
        </nav>

        <div className="border-t border-border p-4 text-xs text-muted">
          <div className="flex items-center gap-2">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
            <p className="font-medium text-ink">Local Workspace</p>
          </div>
          <p className="mt-0.5">Dev-only local auth (cookie + CSRF)</p>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 items-center justify-between border-b border-border bg-surface px-4 sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-lg border border-border px-2.5 py-1.5 text-sm text-ink hover:bg-slate-50 md:hidden"
              aria-label="Open navigation"
            >
              Menu
            </button>
            <h1 className="text-lg font-semibold text-ink">{currentTitle}</h1>
          </div>

          <div className="flex items-center gap-3">
            <div className="hidden text-right sm:block">
              <p className="text-sm font-medium text-ink">
                {user?.displayName || user?.email}
              </p>
              <p className="text-xs text-muted">{user?.email}</p>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              disabled={isLoggingOut}
              className="rounded-lg border border-border bg-white px-3 py-1.5 text-sm font-medium text-ink transition hover:bg-slate-50 disabled:opacity-60"
            >
              {isLoggingOut ? 'Signing out...' : 'Sign out'}
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-7xl flex-1 p-4 sm:p-6 lg:p-8">
          <Outlet />
        </main>
      </div>

      <GlobalSearchOverlay />

    </div>
  );
}
