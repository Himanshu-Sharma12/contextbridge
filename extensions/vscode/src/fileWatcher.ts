import * as vscode from 'vscode';
import { createHash } from 'node:crypto';
import { ContextBridgeApi } from './api';

/**
 * Opt-in file-change reporter.
 * Sends ONLY relative path + change type + SHA-256 of file content
 * (hash computed locally; file contents never leave the machine).
 * Debounced. Disabled unless contextbridge.autoReportFileChanges = true.
 */
export class FileWatcherReporter implements vscode.Disposable {
  private watcher: vscode.FileSystemWatcher | undefined;
  private timer: NodeJS.Timeout | undefined;
  private pending = new Map<string, { path: string; changeType: string }>();
  private disposables: vscode.Disposable[] = [];

  constructor(
    private readonly api: ContextBridgeApi,
    private readonly getProjectId: () => Promise<string | undefined>,
  ) {}

  private enabled(): boolean {
    return vscode.workspace.getConfiguration('contextbridge').get<boolean>('autoReportFileChanges', false);
  }

  start(): void {
    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('contextbridge.autoReportFileChanges')) this.refresh();
      }),
    );
    this.refresh();
  }

  private refresh(): void {
    this.watcher?.dispose();
    this.watcher = undefined;
    if (!this.enabled()) {
      if (this.timer) clearTimeout(this.timer);
      this.pending.clear();
      return;
    }

    const pattern = new vscode.RelativePattern(
      vscode.workspace.workspaceFolders?.[0] ?? '**',
      '**/*',
    );
    this.watcher = vscode.workspace.createFileSystemWatcher(pattern, false, false, false);
    this.watcher.onDidChange((uri) => void this.queue(uri, 'modified'));
    this.watcher.onDidCreate((uri) => void this.queue(uri, 'added'));
    this.watcher.onDidDelete((uri) => void this.queue(uri, 'deleted'));
  }

  private async queue(uri: vscode.Uri, changeType: string): Promise<void> {
    const rel = vscode.workspace.asRelativePath(uri, false);
    if (/(^|\/)(node_modules|dist|\.git|out)(\/|$)/.test(rel)) return;
    this.pending.set(rel, { path: rel, changeType });
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), 1500);
  }

  private async flush(): Promise<void> {
    if (!this.enabled() || this.pending.size === 0) return;
    const projectId = await this.getProjectId();
    if (!this.enabled()) { this.pending.clear(); return; }
    if (!projectId) { this.pending.clear(); return; }
    const entries = [...this.pending.values()];
    this.pending.clear();

    const files: Array<Record<string, string>> = [];
    for (const e of entries) {
      const rec: Record<string, string> = { path: e.path, changeType: e.changeType };
      if (e.changeType !== 'deleted') {
        try {
          const folder = vscode.workspace.workspaceFolders?.[0];
          if (folder) {
            const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(folder.uri, e.path));
            rec.contentHash = createHash('sha256').update(bytes).digest('hex');
          }
        } catch { /* unreadable — report path only */ }
      }
      files.push(rec);
    }

    try {
      const reportId = Date.now();
      for (let offset = 0; offset < files.length; offset += 200) {
        if (!this.enabled()) return;
        await this.api.ingestWorkingState(projectId, {
          origin: 'automatic',
          actor: { provider: 'vscode' },
          files: files.slice(offset, offset + 200),
          ingestionKey: `vscode:${reportId}:${offset}`,
        });
      }
    } catch {
      // Silent: auto-report must never annoy. Manual commands surface errors.
    }
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.watcher?.dispose();
    this.disposables.forEach((d) => d.dispose());
  }
}
