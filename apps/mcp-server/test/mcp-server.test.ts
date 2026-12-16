import { describe, expect, it } from 'vitest';
import {
  ALL_MCP_TOOLS,
  CONTEXTBRIDGE_MCP_TOOLS,
  ContextBridgeMcpServer,
  SKILLS_MCP_TOOLS,
  USAGE_MCP_TOOLS,
  WORKING_STATE_MCP_TOOLS,
} from '../src/mcp-server';

describe('Universal ContextBridge MCP Server', () => {
  it('lists all 18 provider-independent tools (10 intelligence + 4 working-state + 1 usage + 3 skills) and executes tool calls against API', async () => {
    const calls: Array<{ url: string; method: string }> = [];
    const server = new ContextBridgeMcpServer(
      'http://localhost:3001/api/v1',
      'test-bearer-token',
      async (input, init) => {
        calls.push({ url: String(input), method: init?.method ?? 'GET' });
        return new Response(
          JSON.stringify({
            data: { ok: true, toolUrl: String(input) },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    );

    const initRes = await server.handleRpcRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
    });
    expect((initRes?.result as { protocolVersion: string }).protocolVersion).toBe('2024-11-05');

    const listRes = await server.handleRpcRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    });
    const tools = (listRes?.result as { tools: Array<{ name: string }> }).tools;
    expect(CONTEXTBRIDGE_MCP_TOOLS).toHaveLength(10);
    expect(WORKING_STATE_MCP_TOOLS).toHaveLength(4);
    expect(USAGE_MCP_TOOLS).toHaveLength(1);
    expect(SKILLS_MCP_TOOLS).toHaveLength(3);
    expect(tools).toHaveLength(18);
    expect(tools.map((t) => t.name)).toEqual(ALL_MCP_TOOLS.map((t) => t.name));

    const callRes = await server.handleRpcRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'prepare_new_session_context',
        arguments: {
          targetPlatform: 'cursor',
          taskType: 'coding',
          taskObjective: 'Add universal session continuity',
        },
      },
    });
    expect((callRes?.result as { isError?: boolean }).isError).toBeUndefined();
    expect(calls[0]).toEqual({
      url: 'http://localhost:3001/api/v1/sessions/prepare-context',
      method: 'POST',
    });
  });

  describe('working-state tools (Step 4)', () => {
    function makeServer(responder: (url: string, init?: RequestInit) => unknown) {
      const calls: Array<{ url: string; method: string; body: unknown }> = [];
      const server = new ContextBridgeMcpServer('http://localhost:3001/api/v1', 'token', async (input, init) => {
        calls.push({ url: String(input), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined });
        return new Response(JSON.stringify({ data: responder(String(input), init) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      });
      return { server, calls };
    }

    it('reads the working state of a project', async () => {
      const { server, calls } = makeServer(() => ({ version: 3 }));
      await expect(server.executeTool('get_project_working_state', { projectId: 'p-1' })).resolves.toEqual({ version: 3 });
      expect(calls[0]).toMatchObject({ url: 'http://localhost:3001/api/v1/projects/p-1/working-state', method: 'GET' });
    });

    it('returns the newest non-superseded handoff, optionally for one destination, and null when none exists', async () => {
      const list = [
        { id: 'a', destination: 'codex', status: 'superseded' },
        { id: 'b', destination: 'codex', status: 'prepared' },
        { id: 'c', destination: 'claude_code', status: 'prepared' },
      ];
      const { server } = makeServer(() => list);
      expect(((await server.executeTool('get_latest_handoff', { projectId: 'p' })) as { handoff: { id: string } }).handoff.id).toBe('b');
      expect(((await server.executeTool('get_latest_handoff', { projectId: 'p', destination: 'claude_code' })) as { handoff: { id: string } }).handoff.id).toBe('c');
      const none = (await server.executeTool('get_latest_handoff', { projectId: 'p', destination: 'gemini' })) as { handoff: unknown; note: string };
      expect(none.handoff).toBeNull();
      expect(none.note).toMatch(/No prepared handoff/);
    });

    it('never creates a handoff: get_latest_handoff only performs a GET', async () => {
      const { server, calls } = makeServer(() => []);
      await server.executeTool('get_latest_handoff', { projectId: 'p' });
      expect(calls.every((c) => c.method === 'GET')).toBe(true);
    });

    it('reports progress as tool-reported (automatic) and forwards the idempotency key', async () => {
      const { server, calls } = makeServer(() => ({ duplicate: false }));
      await server.executeTool('report_working_state_update', {
        projectId: 'p-1',
        provider: 'claude_code',
        model: 'sonnet',
        ingestionKey: 'cc-session-1-turn-9',
        note: 'Finished the limiter',
        subtasks: [{ title: 'Write limiter', status: 'completed' }],
        tests: [{ command: 'pnpm test', outcome: 'passed' }],
        files: [{ path: 'src/limiter.ts', changeType: 'added' }],
      });
      expect(calls[0]).toMatchObject({ url: 'http://localhost:3001/api/v1/projects/p-1/working-state/ingest', method: 'POST' });
      expect(calls[0]?.body).toEqual({
        origin: 'automatic',
        actor: { provider: 'claude_code', model: 'sonnet' },
        ingestionKey: 'cc-session-1-turn-9',
        note: 'Finished the limiter',
        items: [{ kind: 'subtask', title: 'Write limiter', status: 'completed' }],
        tests: [{ command: 'pnpm test', outcome: 'passed' }],
        files: [{ path: 'src/limiter.ts', changeType: 'added' }],
      });
    });

    it('surfaces API errors to the calling tool instead of hiding them', async () => {
      const server = new ContextBridgeMcpServer('http://x/api/v1', 't', async () =>
        new Response(JSON.stringify({ error: { message: 'You do not have access to this project' } }), { status: 403 }),
      );
      const res = await server.handleRpcRequest({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_project_working_state', arguments: { projectId: 'p' } } });
      expect((res?.result as { isError: boolean; content: Array<{ text: string }> }).isError).toBe(true);
      expect((res?.result as { content: Array<{ text: string }> }).content[0]?.text).toMatch(/do not have access/);
    });

    it('reports AI usage as origin "mcp", forwards only what was given, and never fills in missing numbers', async () => {
      const { server, calls } = makeServer(() => ({ duplicate: false }));
      await server.executeTool('report_ai_usage', {
        provider: 'anthropic', model: 'sonnet', measurementSource: 'provider_reported', inputTokens: 1200, outputTokens: 300, taskId: 't-1', dedupeKey: 'cc-usage-0001', costAmount: '',
      });
      expect(calls[0]).toMatchObject({ url: 'http://localhost:3001/api/v1/usage/analytics/events', method: 'POST' });
      expect(calls[0]?.body).toEqual({ recordOrigin: 'mcp', provider: 'anthropic', model: 'sonnet', measurementSource: 'provider_reported', inputTokens: 1200, outputTokens: 300, taskId: 't-1', dedupeKey: 'cc-usage-0001' });
      // an unmetered subscription report carries no numbers at all
      await server.executeTool('report_ai_usage', { provider: 'claude_code', model: 'sonnet', measurementSource: 'subscription_unmetered' });
      expect(calls[1]?.body).toEqual({ recordOrigin: 'mcp', provider: 'claude_code', model: 'sonnet', measurementSource: 'subscription_unmetered' });
    });

    it('tells reporting tools not to invent usage numbers', () => {
      const tool = USAGE_MCP_TOOLS[0]!;
      expect(tool.description).toMatch(/Never invent/);
      expect(tool.description).toMatch(/calculates costs only from prices the user entered/);
    });

    it('describes itself honestly: ContextBridge does not run tests or touch files', () => {
      const report = WORKING_STATE_MCP_TOOLS.find((t) => t.name === 'report_working_state_update');
      expect(report?.description).toMatch(/never runs tests or touches files/);
    });

    it('routes Agent Skills tools (list_skills, get_skill, run_skill_check) and prepare_handoff to API endpoints', async () => {
      const { server, calls } = makeServer(() => ({ ok: true }));
      await server.executeTool('list_skills', { projectId: 'p-1' });
      await server.executeTool('list_skills', { query: 'react audit', projectId: 'p-1' });
      await server.executeTool('get_skill', { slug: 'react-doctor' });
      await server.executeTool('run_skill_check', { slug: 'react-doctor', projectId: 'p-1', scope: 'changed' });
      await server.executeTool('prepare_handoff', { projectId: 'p-1', destination: 'codex', note: 'Ready for review' });

      expect(calls[0]).toMatchObject({ url: 'http://localhost:3001/api/v1/skills?projectId=p-1', method: 'GET' });
      expect(calls[1]).toMatchObject({ url: 'http://localhost:3001/api/v1/skills/recommend', method: 'POST' });
      expect(calls[2]).toMatchObject({ url: 'http://localhost:3001/api/v1/skills/react-doctor', method: 'GET' });
      expect(calls[3]).toMatchObject({ url: 'http://localhost:3001/api/v1/skills/react-doctor/run', method: 'POST' });
      expect(calls[4]).toMatchObject({ url: 'http://localhost:3001/api/v1/projects/p-1/handoff-packages', method: 'POST' });
    });
  });
});
