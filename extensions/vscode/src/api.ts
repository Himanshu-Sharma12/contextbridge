import * as vscode from 'vscode';

const TOKEN_KEY = 'contextbridge.token';
const USER_KEY = 'contextbridge.user';

export interface CbUser { id: string; email: string; displayName?: string | null }

export class ContextBridgeApi {
  constructor(private readonly ctx: vscode.ExtensionContext) {}

  private baseUrl(): string {
    const raw = vscode.workspace.getConfiguration('contextbridge').get<string>('apiUrl', 'http://localhost:3001/api/v1');
    return raw.replace(/\/+$/, '');
  }

  async getToken(): Promise<string | undefined> {
    return this.ctx.secrets.get(TOKEN_KEY);
  }

  async getUser(): Promise<CbUser | undefined> {
    const raw = await this.ctx.secrets.get(USER_KEY);
    if (!raw) return undefined;
    try { return JSON.parse(raw) as CbUser; } catch { return undefined; }
  }

  async isSignedIn(): Promise<boolean> { return !!(await this.getToken()); }

  private async request<T>(path: string, init: RequestInit = {}, auth = true): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json', ...(init.headers as Record<string,string> | undefined) };
    if (auth) {
      const token = await this.getToken();
      if (!token) throw new Error('Not signed in to ContextBridge. Run "ContextBridge: Sign In".');
      headers.Authorization = `Bearer ${token}`;
    }
    if (init.body) headers['Content-Type'] = 'application/json';

    let res: Response;
    try {
      res = await fetch(`${this.baseUrl()}${path}`, { ...init, headers });
    } catch (e) {
      throw new Error(`Cannot reach ContextBridge API at ${this.baseUrl()} — is it running? (${e instanceof Error ? e.message : 'network error'})`);
    }
    const text = await res.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-json */ }
    if (!res.ok) {
      const msg = json?.error?.message || `ContextBridge API error ${res.status}`;
      if (res.status === 401) await this.clearAuth();
      throw new Error(msg);
    }
    if (json && 'data' in json) return json.data as T;
    return json as T;
  }

  async clearAuth(): Promise<void> {
    await this.ctx.secrets.delete(TOKEN_KEY);
    await this.ctx.secrets.delete(USER_KEY);
  }

  async login(email: string, password: string): Promise<CbUser> {
    const data = await this.request<any>('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }, false);
    return this.storeSession(data);
  }

  async register(email: string, password: string, displayName?: string): Promise<CbUser> {
    const data = await this.request<any>('/auth/register', { method: 'POST', body: JSON.stringify({ email, password, ...(displayName ? { displayName } : {}) }) }, false);
    return this.storeSession(data);
  }

  private async storeSession(data: any): Promise<CbUser> {
    const token = data?.accessToken as string | undefined;
    const user = data?.user as CbUser | undefined;
    if (!token || !user) throw new Error('Unexpected login response from ContextBridge (no accessToken/user).');
    await this.ctx.secrets.store(TOKEN_KEY, token);
    await this.ctx.secrets.store(USER_KEY, JSON.stringify(user));
    return user;
  }

  async logout(): Promise<void> {
    try { await this.request('/auth/logout', { method: 'POST' }); } catch { /* local sign-out anyway */ }
    await this.clearAuth();
  }

  async me(): Promise<CbUser> { return this.request<CbUser>('/auth/me'); }
  async healthLive(): Promise<any> { return this.request('/health/live', {}, false); }
  async listProjects(): Promise<any[]> {
    const data: any = await this.request('/projects?page=1&pageSize=100');
    return Array.isArray(data) ? data : (data?.items ?? []);
  }
  generateContext(body: Record<string, unknown>): Promise<any> {
    return this.request('/context-studio/generate', { method: 'POST', body: JSON.stringify(body) });
  }
  createHandoff(body: Record<string, unknown>): Promise<any> {
    return this.request('/handoffs', { method: 'POST', body: JSON.stringify(body) });
  }
  getWorkingState(projectId: string): Promise<any> {
    return this.request(`/projects/${encodeURIComponent(projectId)}/working-state`);
  }
  ingestWorkingState(projectId: string, body: Record<string, unknown>): Promise<any> {
    return this.request(`/projects/${encodeURIComponent(projectId)}/working-state/ingest`, { method: 'POST', body: JSON.stringify(body) });
  }
  scanDna(projectId: string, localPath: string): Promise<any> {
    return this.request(`/projects/${encodeURIComponent(projectId)}/dna/analyze`, {
      method: 'POST', body: JSON.stringify({ mode: 'local_readonly', localPath }),
    });
  }
  getDna(projectId: string): Promise<any> {
    return this.request(`/projects/${encodeURIComponent(projectId)}/dna`);
  }
}
