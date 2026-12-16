import * as vscode from 'vscode';
import { ContextBridgeApi } from './api';
import { FileWatcherReporter } from './fileWatcher';

let api: ContextBridgeApi;
let output: vscode.OutputChannel;
let statusBar: vscode.StatusBarItem;

const PROJECT_KEY = 'contextbridge.projectId';

async function getProjectId(ctx: vscode.ExtensionContext, apiClient: ContextBridgeApi): Promise<string | undefined> {
  const configured = vscode.workspace.getConfiguration('contextbridge').get<string>('projectId', '').trim();
  const stored = ctx.workspaceState.get<string>(PROJECT_KEY);
  const initial = configured || stored;
  if (initial) return initial;

  const projects = await apiClient.listProjects();
  if (projects.length === 0) {
    throw new Error('No projects found. Create one in the ContextBridge web app first (http://localhost:5173/projects).');
  }
  if (projects.length === 1) {
    await ctx.workspaceState.update(PROJECT_KEY, projects[0].id);
    return projects[0].id;
  }
  const pick = await vscode.window.showQuickPick(
    projects.map((p: any) => ({ label: p.name, description: p.id, id: p.id as string })),
    { placeHolder: 'Select a ContextBridge project' },
  );
  if (!pick) return undefined;
  await ctx.workspaceState.update(PROJECT_KEY, pick.id);
  return pick.id;
}

async function ensureSignedIn(): Promise<boolean> {
  if (await api.isSignedIn()) return true;
  const choice = await vscode.window.showInformationMessage(
    'Sign in to ContextBridge to use this command.',
    'Sign In',
  );
  if (choice === 'Sign In') await vscode.commands.executeCommand('contextbridge.login');
  return api.isSignedIn();
}

async function ask(title: string, prompt: string, defaultValue = ''): Promise<string | undefined> {
  return vscode.window.showInputBox({ title, prompt, value: defaultValue, ignoreFocusOut: true });
}

async function generateContext(ctx: vscode.ExtensionContext, inject: boolean): Promise<void> {
  if (!(await ensureSignedIn())) return;
  const projectId = await getProjectId(ctx, api);
  if (!projectId) return;

  const taskTitle = await ask('ContextBridge', 'Task title');
  if (!taskTitle) return;
  const queryText = await ask('ContextBridge', 'Objective / what you are asking the AI to do');
  if (!queryText) return;

  const cfg = vscode.workspace.getConfiguration('contextbridge');
  const targetPlatform = cfg.get<string>('targetPlatform', 'agents_md');
  const tokenBudget = cfg.get<number>('tokenBudget', 3000);

  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'ContextBridge: generating context package…', cancellable: false },
    async () => {
      const pkg = await api.generateContext({ projectId, taskTitle, queryText, targetPlatform, tokenBudget });
      const text = [
        `# ${taskTitle}`,
        '',
        `<!-- ContextBridge package ${pkg.id ?? ''} | quality ${pkg.qualityScore ?? 'n/a'}/100 | ~${pkg.estimatedTokens ?? '?'} tokens | platform ${targetPlatform} -->`,
        '',
        String(pkg.compiledInstructions ?? pkg.compiledContext ?? ''),
        '',
        String(pkg.compiledContext ?? ''),
      ].join('\n');

      if (inject) {
        const editor = vscode.window.activeTextEditor;
        if (editor) {
          await editor.edit((b) => b.insert(editor.selection.active, `\n\n${text}\n`));
          void vscode.window.showInformationMessage('ContextBridge context injected at cursor.');
          return;
        }
      }
      const doc = await vscode.workspace.openTextDocument({ language: 'markdown', content: text });
      await vscode.window.showTextDocument(doc);
      await vscode.env.clipboard.writeText(text);
      void vscode.window.showInformationMessage('ContextBridge context opened and copied to clipboard (paste into your AI chat).');
    },
  );
}

export function activate(ctx: vscode.ExtensionContext): void {
  api = new ContextBridgeApi(ctx);
  output = vscode.window.createOutputChannel('ContextBridge');
  ctx.subscriptions.push(output);

  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 90);
  statusBar.command = 'contextbridge.status';
  statusBar.tooltip = 'ContextBridge connection status';
  ctx.subscriptions.push(statusBar);

  const refreshStatus = async () => {
    const user = await api.getUser();
    statusBar.text = user ? `🌉 CB: ${user.email}` : '🌉 CB: signed out';
  };
  void refreshStatus();

  const reporter = new FileWatcherReporter(api, () => getProjectId(ctx, api));
  reporter.start();
  ctx.subscriptions.push(reporter);

  const reg = (id: string, fn: (...args: any[]) => any) =>
    ctx.subscriptions.push(vscode.commands.registerCommand(id, async (...args: any[]) => {
      try { await fn(...args); void refreshStatus(); }
      catch (e) { void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e)); output.appendLine(String(e)); }
    }));

  reg('contextbridge.login', async () => {
    const email = await ask('ContextBridge Sign In', 'Email');
    if (!email) return;
    const password = await vscode.window.showInputBox({ title: 'ContextBridge Sign In', prompt: 'Password', password: true, ignoreFocusOut: true });
    if (!password) return;
    try {
      await api.login(email, password);
    } catch {
      const create = await vscode.window.showInformationMessage('Login failed. Create a new account instead?', 'Create Account');
      if (create !== 'Create Account') throw new Error('Login failed.');
      const displayName = await ask('ContextBridge', 'Display name (optional)');
      await api.register(email, password, displayName || undefined);
    }
    void vscode.window.showInformationMessage('Signed in to ContextBridge.');
  });

  reg('contextbridge.logout', async () => { await api.logout(); void vscode.window.showInformationMessage('Signed out of ContextBridge.'); });

  reg('contextbridge.selectProject', async () => {
    if (!(await ensureSignedIn())) return;
    const projects = await api.listProjects();
    if (projects.length === 0) { void vscode.window.showInformationMessage('No projects yet — create one in the web app.'); return; }
    const pick = await vscode.window.showQuickPick(
      projects.map((p: any) => ({ label: p.name, description: p.id, id: p.id as string })),
      { placeHolder: 'Select a ContextBridge project' },
    );
    if (pick) { await ctx.workspaceState.update(PROJECT_KEY, pick.id); void vscode.window.showInformationMessage(`Project: ${pick.label}`); }
  });

  reg('contextbridge.generateContext', () => generateContext(ctx, false));
  reg('contextbridge.injectContext', () => generateContext(ctx, true));

  reg('contextbridge.prepareHandoff', async () => {
    if (!(await ensureSignedIn())) return;
    const projectId = await getProjectId(ctx, api);
    if (!projectId) return;
    const taskTitle = await ask('ContextBridge Handoff', 'Task title');
    if (!taskTitle) return;
    const objective = await ask('ContextBridge Handoff', 'Objective');
    if (!objective) return;
    const provider = await vscode.window.showQuickPick(['manual_copy', 'ollama', 'openai', 'gemini'], { placeHolder: 'Delivery provider (manual_copy never claims external delivery)' });
    if (!provider) return;
    const handoff = await api.createHandoff({ projectId, taskTitle, objective, provider, renderedPrompt: objective });
    const doc = await vscode.workspace.openTextDocument({ language: 'markdown', content: `# Handoff — ${taskTitle}\n\nStatus: ${handoff.handoff?.deliveryStatus ?? '?'}\nProvider: ${handoff.handoff?.provider ?? provider}\n\n${handoff.handoff?.deliveryNote ?? ''}\n\n---\n\n${handoff.handoff?.renderedPrompt ?? ''}` });
    await vscode.window.showTextDocument(doc);
  });

  reg('contextbridge.workingState', async () => {
    if (!(await ensureSignedIn())) return;
    const projectId = await getProjectId(ctx, api);
    if (!projectId) return;
    const ws = await api.getWorkingState(projectId);
    const doc = await vscode.workspace.openTextDocument({ language: 'markdown', content: `# Working State\n\n\`\`\`json\n${JSON.stringify(ws, null, 2)}\n\`\`\`` });
    await vscode.window.showTextDocument(doc);
  });

  reg('contextbridge.reportProgress', async () => {
    if (!(await ensureSignedIn())) return;
    const projectId = await getProjectId(ctx, api);
    if (!projectId) return;
    const note = await ask('ContextBridge', 'Progress note (what you/your AI did)');
    if (!note) return;
    const result = await api.ingestWorkingState(projectId, {
      origin: 'automatic',
      actor: { provider: 'vscode' },
      note,
      ingestionKey: `vscode:${Date.now()}`,
    });
    void vscode.window.showInformationMessage(`Working state updated (version ${result.stateVersion ?? '?'}, conflicts detected: ${result.conflictsDetected ?? 0}).`);
  });

  reg('contextbridge.scanProjectDNA', async () => {
    if (!(await ensureSignedIn())) return;
    const projectId = await getProjectId(ctx, api);
    if (!projectId) return;
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) throw new Error('Open a workspace folder first — Project DNA scans read-only from that folder.');
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'ContextBridge: scanning project (read-only)…', cancellable: false },
      async () => { return api.scanDna(projectId, folder.uri.fsPath); },
    );
    void vscode.window.showInformationMessage('Project DNA scan complete. Open the dashboard Project DNA view to inspect findings.');
  });

  reg('contextbridge.openDashboard', async () => {
    const webUrl = vscode.workspace.getConfiguration('contextbridge').get<string>('webUrl', 'http://localhost:5173');
    await vscode.env.openExternal(vscode.Uri.parse(webUrl));
  });

  reg('contextbridge.status', async () => {
    const user = await api.getUser();
    if (!user) { void vscode.window.showInformationMessage('ContextBridge: signed out. Run "ContextBridge: Sign In".'); return; }
    try {
      const health = await api.healthLive();
      void vscode.window.showInformationMessage(`ContextBridge: signed in as ${user.email}; API ${health?.status ?? 'ok'}.`);
    } catch (e) {
      void vscode.window.showErrorMessage(`ContextBridge API unreachable: ${e instanceof Error ? e.message : String(e)}`);
    }
  });

  // Optional VS Code Chat participant (guarded: stable APIs vary by version).
  try {
    const chat: any = (vscode as any).chat;
    if (chat?.createChatParticipant) {
      const participant = chat.createChatParticipant('contextbridge.chat', async (request: any, _context: any, stream: any) => {
        if (!(await ensureSignedIn())) { stream.markdown('Please sign in to ContextBridge first (command: ContextBridge: Sign In).'); return; }
        const projectId = await getProjectId(ctx, api);
        if (!projectId) { stream.markdown('No project selected. Run "ContextBridge: Select Project".'); return; }
        const pkg = await api.generateContext({
          projectId,
          taskTitle: String(request.prompt ?? 'VS Code chat').slice(0, 120),
          queryText: String(request.prompt ?? ''),
          targetPlatform: vscode.workspace.getConfiguration('contextbridge').get('targetPlatform', 'agents_md'),
          tokenBudget: vscode.workspace.getConfiguration('contextbridge').get('tokenBudget', 3000),
        });
        stream.markdown(String(pkg.compiledInstructions ?? pkg.compiledContext ?? 'No context returned.'));
      });
      participant.iconPath = new vscode.ThemeIcon('references-branch');
      ctx.subscriptions.push(participant);
    }
  } catch { /* chat participant is optional */ }
}

export function deactivate(): void { /* watcher/output disposed via subscriptions */ }
