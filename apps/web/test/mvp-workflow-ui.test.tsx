import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('ContextBridge MVP 9-View Navigation & UI States', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/');
    document.cookie = 'cb_csrf_token=csrf_mvp_test; path=/';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        const meta = { requestId: 'req_mvp', timestamp: new Date().toISOString() };

        if (url.endsWith('/auth/me')) {
          return jsonResponse(200, {
            data: {
              id: 'user-1',
              email: 'senior@contextbridge.local',
              displayName: 'Senior Demo',
              roles: ['user'],
              status: 'active',
            },
            meta,
          });
        }
        if (url.endsWith('/health/live')) {
          return jsonResponse(200, {
            data: { status: 'ok', service: 'contextbridge-api', uptimeSeconds: 10 },
            meta,
          });
        }
        if (url.endsWith('/health/ready')) {
          return jsonResponse(200, {
            data: { status: 'ready', database: 'up', pgvector: 'installed' },
            meta,
          });
        }
        if (url.endsWith('/overview')) {
          return jsonResponse(200, {
            data: {
              profileConfigured: true,
              projectsCount: 1,
              memoriesCount: 3,
              pendingReviewMemoriesCount: 1,
              handoffsCount: 1,
              outcomesCount: 1,
              recentActivity: [],
            },
            meta,
          });
        }
        if (url.endsWith('/personal-intelligence')) {
          return jsonResponse(200, {
            data: {
              identity: {
                id: 'id-1',
                userId: 'user-1',
                displayName: 'Senior Demo',
                roleTitle: 'Staff Engineer',
                summary: 'Builds TypeScript systems',
                primaryLanguages: ['TypeScript'],
                preferredStack: ['NestJS', 'React'],
                tools: ['Vitest'],
                confirmedInstructions: ['Always run tests.'],
                updatedAt: new Date().toISOString(),
              },
              workstyle: {
                id: 'ws-1',
                userId: 'user-1',
                codingStyle: 'Strict TS',
                communicationStyle: 'Concise',
                reviewPreferences: '',
                updatedAt: new Date().toISOString(),
              },
              observations: [],
              goals: [],
            },
            meta,
          });
        }
        if (url.includes('/projects?')) {
          return jsonResponse(200, {
            data: {
              items: [
                {
                  id: 'proj-1',
                  userId: 'user-1',
                  name: 'Demo Project',
                  slug: 'demo-project',
                  description: null,
                  status: 'active',
                  myRole: 'owner',
                  createdAt: new Date().toISOString(),
                  updatedAt: new Date().toISOString(),
                },
              ],
              pagination: { page: 1, pageSize: 50, totalItems: 1, totalPages: 1 },
            },
            meta,
          });
        }
        if (url.endsWith('/projects/proj-1/dna')) {
          return jsonResponse(200, {
            data: {
              projectId: 'proj-1',
              latestScan: null,
              technologyProfile: null,
              architecture: null,
              decisions: [],
              scans: [],
            },
            meta,
          });
        }
        if (url.includes('/memories?')) {
          return jsonResponse(200, {
            data: {
              items: [],
              pagination: { page: 1, pageSize: 50, totalItems: 0, totalPages: 0 },
            },
            meta,
          });
        }
        if (url.includes('/documents?')) {
          return jsonResponse(200, {
            data: {
              items: [],
              pagination: { page: 1, pageSize: 50, totalItems: 0, totalPages: 0 },
            },
            meta,
          });
        }
        if (url.endsWith('/learning/settings')) {
          return jsonResponse(200, {
            data: { learningPaused: false, defaultContextBudget: 3000, compressionLevel: 'balanced' },
            meta,
          });
        }
        if (url.endsWith('/cross-project/patterns')) {
          return jsonResponse(200, { data: [], meta });
        }
        if (url.endsWith('/handoffs/providers')) {
          return jsonResponse(200, {
            data: [
              { provider: 'manual_copy', configured: true, note: 'Always available' },
              { provider: 'openai', configured: false, note: 'Not configured' },
              { provider: 'gemini', configured: false, note: 'Not configured' },
            ],
            meta,
          });
        }
        if (url.includes('/tasks?') || url.includes('/outcomes?')) {
          return jsonResponse(200, {
            data: url.includes('/outcomes?') ? { outcomes: [], failures: [] } : [],
            meta,
          });
        }
        if (url.endsWith('/users/me/preferences')) {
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
            meta,
          });
        }

        return jsonResponse(404, {
          error: { code: 'NOT_FOUND', message: `Unhandled mock ${url}`, requestId: 'req_404' },
        });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.cookie = 'cb_csrf_token=; Max-Age=0; path=/';
  });

  it('navigates across all 9 MVP views without errors', async () => {
    render(<App />);

    expect(
      await screen.findByRole('heading', { name: 'Authenticated Session' }, { timeout: 5000 }),
    ).toBeInTheDocument();

    const views: Array<[string, string]> = [
      ['Personal Intelligence', 'Personal Intelligence Profile'],
      ['Projects & Project DNA', 'Read-Only Project DNA Analyzer'],
      ['Memory Center', 'Retrieve Relevant Memories'],
      ['Documents', 'Stored Documents'],
      ['Context Studio', 'Prepare Personalized Task Context'],
      ['AI Handoff', 'AI Provider Availability'],
      ['Task History & Outcomes', 'Record Task Outcome & Learn'],
      ['Settings', 'User Preferences'],
    ];

    for (const [navLabel, expectedHeading] of views) {
      fireEvent.click(screen.getByRole('link', { name: navLabel }));
      expect(
        await screen.findByRole('heading', { name: expectedHeading }, { timeout: 3000 }),
      ).toBeInTheDocument();
    }
  }, 15_000);
});
