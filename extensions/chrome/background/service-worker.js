/**
 * ContextBridge Chrome Extension — Background Service Worker
 * Handles authentication, API proxying, and message routing between
 * content scripts, popup, and the ContextBridge REST API.
 */

const API_BASE = 'http://localhost:3001/api/v1';

let authToken = null;
let authExpiry = null;

/**
 * Load stored auth state on startup.
 */
const authReady = chrome.storage.local.get(['cbAuthToken', 'cbAuthExpiry']).then((result) => {
  if (result.cbAuthToken && result.cbAuthExpiry > Date.now()) {
    authToken = result.cbAuthToken;
    authExpiry = result.cbAuthExpiry;
  }
});

/**
 * Persist auth token.
 */
async function setAuth(token, expiryMs) {
  authToken = token;
  authExpiry = Date.now() + expiryMs;
  await chrome.storage.local.set({
    cbAuthToken: token,
    cbAuthExpiry: authExpiry,
  });
}

/**
 * Clear auth.
 */
async function clearAuth() {
  authToken = null;
  authExpiry = null;
  await chrome.storage.local.remove(['cbAuthToken', 'cbAuthExpiry']);
}

/**
 * Make an authenticated request to the ContextBridge API.
 */
async function apiRequest(path, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };

  if (authToken) {
    headers['Authorization'] = `Bearer ${authToken}`;
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    if (res.status === 401) await clearAuth();
    throw new Error(err.error?.message || `API error ${res.status}`);
  }

  const { data } = await res.json();
  return data;
}

/**
 * Handle messages from content scripts and popup.
 */
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  (async () => {
    try {
      await authReady;
      if (authToken && authExpiry <= Date.now()) await clearAuth();
      switch (request.action) {
        case 'auth.login': {
          const { email, password } = request;
          const data = await apiRequest('/auth/login', {
            method: 'POST',
            body: JSON.stringify({ email, password }),
          });
          await setAuth(data.accessToken, data.expiresInSeconds * 1000);
          sendResponse({ success: true, user: data.user });
          break;
        }

        case 'auth.register': {
          const { email, password, displayName } = request;
          const data = await apiRequest('/auth/register', {
            method: 'POST',
            body: JSON.stringify({ email, password, displayName }),
          });
          await setAuth(data.accessToken, data.expiresInSeconds * 1000);
          sendResponse({ success: true, user: data.user });
          break;
        }

        case 'auth.logout': {
          try {
            if (authToken) await apiRequest('/auth/logout', { method: 'POST' });
          } finally {
            await clearAuth();
          }
          sendResponse({ success: true });
          break;
        }

        case 'auth.status': {
          sendResponse({
            authenticated: !!authToken,
            expiry: authExpiry,
          });
          break;
        }

        case 'context.prepare': {
          if (!authToken) throw new Error('Not authenticated');
          const { projectId, taskTitle, queryText, targetPlatform, tokenBudget } = request;
          const data = await apiRequest('/context-studio/generate', {
            method: 'POST',
            body: JSON.stringify({ projectId, taskTitle, queryText, targetPlatform, tokenBudget }),
          });
          sendResponse({ success: true, data });
          break;
        }

        case 'context.packages': {
          if (!authToken) throw new Error('Not authenticated');
          const { projectId } = request;
          const data = await apiRequest(`/context-studio/packages?projectId=${encodeURIComponent(projectId)}`);
          sendResponse({ success: true, data });
          break;
        }

        case 'memories.retrieve': {
          if (!authToken) throw new Error('Not authenticated');
          const { projectId, query, limit } = request;
          const data = await apiRequest('/memories/retrieve', {
            method: 'POST',
            body: JSON.stringify({ projectId, query, limit }),
          });
          sendResponse({ success: true, data });
          break;
        }

        case 'handoff.create': {
          if (!authToken) throw new Error('Not authenticated');
          const { projectId, contextPackageId, taskTitle, objective, provider, renderedPrompt } = request;
          const data = await apiRequest('/handoffs', {
            method: 'POST',
            body: JSON.stringify({ projectId, contextPackageId, taskTitle, objective, provider, renderedPrompt }),
          });
          sendResponse({ success: true, data });
          break;
        }

        case 'working-state.ingest': {
          if (!authToken) throw new Error('Not authenticated');
          const { projectId, origin, actor, note, items, tests, files, ingestionKey } = request;
          const data = await apiRequest(`/projects/${encodeURIComponent(projectId)}/working-state/ingest`, {
            method: 'POST',
            body: JSON.stringify({ origin, actor, note, items, tests, files, ingestionKey }),
          });
          sendResponse({ success: true, data });
          break;
        }

        case 'working-state.get': {
          if (!authToken) throw new Error('Not authenticated');
          const { projectId } = request;
          const data = await apiRequest(`/projects/${encodeURIComponent(projectId)}/working-state`);
          sendResponse({ success: true, data });
          break;
        }

        case 'projects.list': {
          if (!authToken) throw new Error('Not authenticated');
          const data = await apiRequest(`/projects?page=${request.page ?? 1}&pageSize=100`);
          sendResponse({ success: true, data });
          break;
        }

        case 'dna.get': {
          if (!authToken) throw new Error('Not authenticated');
          const { projectId } = request;
          const data = await apiRequest(`/projects/${encodeURIComponent(projectId)}/dna`);
          sendResponse({ success: true, data });
          break;
        }

        default:
          throw new Error(`Unknown action: ${request.action}`);
      }
    } catch (err) {
      sendResponse({ success: false, error: err.message });
    }
  })();

  return true; // Keep channel open for async response
});

/**
 * Handle extension install.
 */
chrome.runtime.onInstalled.addListener(() => {
  console.log('ContextBridge extension installed');
});

console.log('ContextBridge background service worker started');
