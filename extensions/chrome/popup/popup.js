/**
 * ContextBridge Chrome Extension — Popup Script
 * Handles UI interactions for auth, context generation, handoffs, and working state.
 */

// DOM elements
const authSection = document.getElementById('auth-section');
const contextSection = document.getElementById('context-section');
const handoffSection = document.getElementById('handoff-section');
const workingStateSection = document.getElementById('working-state-section');

const btnLogin = document.getElementById('btn-login');
const btnRegister = document.getElementById('btn-register');
const btnLogout = document.getElementById('btn-logout');
const authStatus = document.getElementById('auth-status');

const btnGenerateContext = document.getElementById('btn-generate-context');
const btnInsertContext = document.getElementById('btn-insert-context');
const projectSelect = document.getElementById('project');
const contextStatus = document.getElementById('context-status');
const contextResult = document.getElementById('context-result');

const btnCreateHandoff = document.getElementById('btn-create-handoff');
const handoffStatus = document.getElementById('handoff-status');

const btnReportState = document.getElementById('btn-report-state');
const wsStatus = document.getElementById('ws-status');

let contextPackage = null;

/**
 * Show a status message.
 */
function showStatus(el, message, type = 'info') {
  el.textContent = message;
  el.className = `status ${type}`;
  el.classList.remove('hidden');
  setTimeout(() => { el.classList.add('hidden'); }, 5000);
}

/**
 * Check authentication status with background script.
 */
async function checkAuth() {
  try {
    const resp = await bgAction('auth.status');
    updateUI(Boolean(resp.authenticated));
    if (resp.authenticated) await loadProjects();
  } catch (err) {
    showStatus(authStatus, err.message, 'error');
  }
}

async function loadProjects() {
  projectSelect.replaceChildren(new Option('Select a project', ''));
  projectSelect.disabled = true;
  try {
    let page = 1;
    let totalPages;
    do {
      const resp = await bgAction('projects.list', { page });
      if (!resp.success) throw new Error(resp.error);
      for (const project of resp.data.items) {
        projectSelect.add(new Option(project.name, project.id));
      }
      totalPages = resp.data.pagination.totalPages;
      page += 1;
    } while (page <= totalPages);
    projectSelect.disabled = projectSelect.options.length === 1;
    if (projectSelect.disabled) showStatus(contextStatus, 'Create a project in ContextBridge first.', 'info');
    if (projectSelect.options.length === 2) projectSelect.selectedIndex = 1;
  } catch (err) {
    showStatus(contextStatus, err.message, 'error');
  }
}

function clearContext() {
  contextPackage = null;
  contextResult.textContent = '';
  btnInsertContext.classList.add('hidden');
}

projectSelect.addEventListener('change', clearContext);

/**
 * Update UI based on auth state.
 */
function updateUI(authenticated) {
  if (authenticated) {
    authSection.classList.add('hidden');
    contextSection.classList.remove('hidden');
    handoffSection.classList.remove('hidden');
    workingStateSection.classList.remove('hidden');
    btnLogout.classList.remove('hidden');
    btnLogin.classList.add('hidden');
    btnRegister.classList.add('hidden');
  } else {
    clearContext();
    authSection.classList.remove('hidden');
    contextSection.classList.add('hidden');
    handoffSection.classList.add('hidden');
    workingStateSection.classList.add('hidden');
    btnLogout.classList.add('hidden');
    btnLogin.classList.remove('hidden');
    btnRegister.classList.remove('hidden');
  }
}

/**
 * Call background script action.
 */
async function bgAction(action, data = {}) {
  return chrome.runtime.sendMessage({ action, ...data });
}

/**
 * Login handler.
 */
btnLogin.addEventListener('click', async () => {
  const email = document.getElementById('login-email').value;
  const password = document.getElementById('login-password').value;
  if (!email || !password) {
    showStatus(authStatus, 'Please enter email and password', 'error');
    return;
  }
  try {
    const resp = await bgAction('auth.login', { email, password });
    if (resp.success) {
      updateUI(true);
      await loadProjects();
    } else {
      showStatus(authStatus, resp.error || 'Login failed', 'error');
    }
  } catch (err) {
    showStatus(authStatus, err.message, 'error');
  }
});

/**
 * Register handler.
 */
btnRegister.addEventListener('click', async () => {
  const email = document.getElementById('login-email').value;
  const password = document.getElementById('login-password').value;
  const displayName = document.getElementById('login-email').value.split('@')[0];
  if (!email || !password) {
    showStatus(authStatus, 'Please enter email and password', 'error');
    return;
  }
  try {
    const resp = await bgAction('auth.register', { email, password, displayName });
    if (resp.success) {
      updateUI(true);
      await loadProjects();
    } else {
      showStatus(authStatus, resp.error || 'Registration failed', 'error');
    }
  } catch (err) {
    showStatus(authStatus, err.message, 'error');
  }
});

/**
 * Logout handler.
 */
btnLogout.addEventListener('click', async () => {
  try {
    await bgAction('auth.logout');
    updateUI(false);
    showStatus(authStatus, 'Logged out', 'info');
  } catch (err) {
    showStatus(authStatus, err.message, 'error');
  }
});

/**
 * Generate context package handler.
 */
btnGenerateContext.addEventListener('click', async () => {
  const projectId = projectSelect.value;
  const taskTitle = document.getElementById('ctx-task-title').value;
  const queryText = document.getElementById('ctx-query-text').value;
  const targetPlatform = document.getElementById('ctx-platform').value;
  const tokenBudget = parseInt(document.getElementById('ctx-token-budget').value, 10) || 3000;

  if (!projectId || !taskTitle || !queryText) {
    showStatus(contextStatus, 'Select a project and enter a task title and objective', 'error');
    return;
  }

  try {
    const resp = await bgAction('context.prepare', {
      projectId,
      taskTitle,
      queryText,
      targetPlatform,
      tokenBudget,
    });
    if (resp.success) {
      if (projectSelect.value !== projectId) return;
      const data = resp.data;
      contextPackage = data;
      contextResult.textContent = `Quality Score: ${data.qualityScore}/100 | Tokens: ${data.estimatedTokens}\n\n${data.compiledInstructions}`;
      btnInsertContext.classList.remove('hidden');
      showStatus(contextStatus, 'Context package generated', 'success');
    } else {
      showStatus(contextStatus, resp.error || 'Failed to generate context', 'error');
    }
  } catch (err) {
    showStatus(contextStatus, err.message, 'error');
  }
});

btnInsertContext.addEventListener('click', async () => {
  if (!contextPackage) return;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) throw new Error('Open a supported AI chat tab first.');
    const { success, error } = await chrome.tabs.sendMessage(tab.id, {
      action: 'inject.context',
      contextText: contextPackage.compiledInstructions,
    });
    if (!success) throw new Error(error);
    showStatus(contextStatus, 'Click ContextBridge on the chat page to insert the text.', 'success');
  } catch {
    showStatus(contextStatus, 'Open or reload a supported AI chat tab and try again.', 'error');
  }
});

/**
 * Create handoff handler.
 */
btnCreateHandoff.addEventListener('click', async () => {
  const projectId = projectSelect.value;
  const taskTitle = document.getElementById('handoff-task-title').value;
  const objective = document.getElementById('handoff-objective').value;
  const provider = document.getElementById('handoff-provider').value;
  const customPackageId = document.getElementById('handoff-context-package-id').value.trim();
  const contextPackageId = customPackageId || contextPackage?.id;
  const customPrompt = document.getElementById('handoff-rendered-prompt').value.trim();
  const renderedPrompt = customPrompt || (
    contextPackageId === contextPackage?.id && contextPackage?.compiledInstructions
  ) || `Task: ${taskTitle}\n\nObjective: ${objective}`;

  if (!projectId || !taskTitle || !objective) {
    showStatus(handoffStatus, 'Select a project and enter a task title and objective', 'error');
    return;
  }

  try {
    const resp = await bgAction('handoff.create', {
      projectId,
      contextPackageId,
      taskTitle,
      objective,
      provider,
      renderedPrompt,
    });
    if (resp.success) {
      const data = resp.data;
      showStatus(handoffStatus, `Handoff created: ${data.handoff.deliveryStatus}`, 'success');
      contextResult.textContent += `\n\n---\nHandoff: ${data.handoff.provider} → ${data.handoff.deliveryStatus}\n${data.handoff.deliveryNote}`;
    } else {
      showStatus(handoffStatus, resp.error || 'Failed to create handoff', 'error');
    }
  } catch (err) {
    showStatus(handoffStatus, err.message, 'error');
  }
});

/**
 * Report working state handler.
 */
btnReportState.addEventListener('click', async () => {
  const projectId = projectSelect.value;
  const note = document.getElementById('ws-note').value;
  const actorProvider = document.getElementById('ws-actor-provider').value || 'chrome_extension';

  if (!projectId || !note) {
    showStatus(wsStatus, 'Select a project and enter a progress note', 'error');
    return;
  }

  try {
    const resp = await bgAction('working-state.ingest', {
      projectId,
      origin: 'automatic',
      actor: { provider: actorProvider },
      note,
    });
    if (resp.success) {
      showStatus(wsStatus, `Progress recorded (version ${resp.data.stateVersion})`, 'success');
    } else {
      showStatus(wsStatus, resp.error || 'Failed to report progress', 'error');
    }
  } catch (err) {
    showStatus(wsStatus, err.message, 'error');
  }
});

/**
 * Initialize popup.
 */
document.addEventListener('DOMContentLoaded', () => {
  if (!globalThis.chrome?.runtime?.id || typeof globalThis.chrome.runtime.sendMessage !== 'function') {
    return;
  }
  document.getElementById('web-sign-in').classList.add('hidden');
  updateUI(false);
  checkAuth();
});
