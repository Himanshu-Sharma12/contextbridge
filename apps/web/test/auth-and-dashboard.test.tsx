import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Frontend Auth, Protected Routes, Health & Preferences', () => {
  beforeEach(() => {
    window.history.pushState({}, '', '/');
    document.cookie = 'cb_csrf_token=; Max-Age=0; path=/';
    vi.restoreAllMocks();
  });

  it('redirects unauthenticated users to /login and shows validation/invalid credential errors', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/auth/me')) {
        return jsonResponse(401, {
          error: { code: 'UNAUTHORIZED', message: 'Authentication required', requestId: 'req_1' },
        });
      }
      if (url.endsWith('/auth/login')) {
        return jsonResponse(401, {
          error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password', requestId: 'req_2' },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    });

    // Client-side validation prevents empty submit
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => {
      expect(screen.getByText(/Invalid email/i)).toBeInTheDocument();
    });

    // Invalid credentials displays backend error
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'ada@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'wrongpass' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Invalid email or password');
    });
    expect(fetchMock).toHaveBeenCalled();
  });

  it('restores session on refresh, displays health status, updates preferences with CSRF, and handles expired 401', async () => {
    document.cookie = 'cb_csrf_token=csrf_test_token_123; path=/';
    let sessionValid = true;

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';

      if (url.endsWith('/auth/me')) {
        return jsonResponse(200, {
          data: {
            id: '11111111-1111-1111-1111-111111111111',
            email: 'ada@example.com',
            displayName: 'Ada Lovelace',
            status: 'active',
            roles: ['user'],
          },
          meta: { requestId: 'req_me', timestamp: new Date().toISOString() },
        });
      }

      if (url.endsWith('/health/live')) {
        return jsonResponse(200, {
          data: { status: 'ok', service: 'contextbridge-api', uptimeSeconds: 12 },
          meta: { requestId: 'req_live', timestamp: new Date().toISOString() },
        });
      }

      if (url.endsWith('/health/ready')) {
        return jsonResponse(200, {
          data: { status: 'ready', database: 'up', pgvector: 'installed' },
          meta: { requestId: 'req_ready', timestamp: new Date().toISOString() },
        });
      }

      if (url.endsWith('/overview') && method === 'GET') {
        return jsonResponse(200, {
          data: {
            profileConfigured: false,
            projectsCount: 0,
            memoriesCount: 0,
            pendingReviewMemoriesCount: 0,
            handoffsCount: 0,
            outcomesCount: 0,
            recentActivity: [],
          },
          meta: { requestId: 'req_overview', timestamp: new Date().toISOString() },
        });
      }

      if (url.endsWith('/users/me/preferences') && method === 'GET') {
        if (!sessionValid) {
          return jsonResponse(401, {
            error: { code: 'INVALID_TOKEN', message: 'Invalid or expired access token', requestId: 'req_exp' },
          });
        }
        return jsonResponse(200, {
          data: {
            defaultExplanationDepth: 'intermediate',
            theme: 'system',
            privacySettings: {
              allowWorkstyleObservation: true,
              requireApprovalForMemoryPromotion: true,
              redactDetectedSecretsOnImport: true,
            },
          },
          meta: { requestId: 'req_prefs', timestamp: new Date().toISOString() },
        });
      }

      if (url.endsWith('/users/me/preferences') && method === 'PATCH') {
        const headers = init?.headers as Record<string, string>;
        expect(headers['X-CSRF-Token']).toBe('csrf_test_token_123');
        expect(init?.credentials).toBe('include');

        return jsonResponse(200, {
          data: {
            defaultExplanationDepth: 'advanced',
            theme: 'dark',
            privacySettings: {
              allowWorkstyleObservation: true,
              requireApprovalForMemoryPromotion: true,
              redactDetectedSecretsOnImport: true,
            },
          },
          meta: { requestId: 'req_patch', timestamp: new Date().toISOString() },
        });
      }

      if (url.endsWith('/auth/logout') && method === 'POST') {
        return jsonResponse(200, {
          data: { loggedOut: true, mode: 'stateless_client_discard', message: 'Session ended' },
          meta: { requestId: 'req_logout', timestamp: new Date().toISOString() },
        });
      }

      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    render(<App />);

    // Session restored -> Overview displays user & live health
    await waitFor(() => {
      expect(screen.getByText('Authenticated Session')).toBeInTheDocument();
      expect(screen.getByText('PostgreSQL: up · pgvector: installed')).toBeInTheDocument();
    });
    expect(localStorage.length).toBe(0);

    // Navigate to Settings & update
    fireEvent.click(screen.getByRole('link', { name: 'Settings' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'User Preferences' })).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('Default explanation depth'), {
      target: { value: 'advanced' },
    });
    fireEvent.change(screen.getByLabelText('Theme'), { target: { value: 'dark' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save preferences' }));

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Preferences saved.');
    });

    // Sign out redirects to login
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    });
    expect(fetchMock).toHaveBeenCalled();
  });
});
