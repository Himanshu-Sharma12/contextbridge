export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, { type: string; description: string }>;
    required?: string[];
  };
}

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

export const CONTEXTBRIDGE_MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'get_personal_workstyle',
    description: 'Retrieve the user’s universal personal AI workstyle, coding style, and confirmed instructions.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_relevant_project_history',
    description: 'Retrieve Project DNA and approved cross-project patterns for a project.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project UUID' },
      },
      required: ['projectId'],
    },
  },
  {
    name: 'get_previous_similar_tasks',
    description: 'Retrieve previous tasks and relevant verified memories for a query.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project UUID' },
        query: { type: 'string', description: 'Task description or keywords' },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_user_coding_preferences',
    description: 'Retrieve preferred programming languages, frameworks, tools, and coding conventions.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_recommended_instructions',
    description: 'Get workspace and personal recommendations for a detected technology stack.',
    inputSchema: {
      type: 'object',
      properties: {
        languages: { type: 'string', description: 'Comma-separated languages' },
        frameworks: { type: 'string', description: 'Comma-separated frameworks' },
        taskType: { type: 'string', description: 'planning | coding | debugging | research | simple' },
      },
    },
  },
  {
    name: 'prepare_new_session_context',
    description: 'Assemble a compact, budget-aware starting context packet for a new AI session.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project UUID' },
        targetPlatform: { type: 'string', description: 'Target AI platform identifier' },
        taskType: { type: 'string', description: 'planning | coding | debugging | research | simple' },
        taskObjective: { type: 'string', description: 'Objective of the new session' },
        tokenBudget: { type: 'number', description: 'Optional token budget override' },
      },
      required: ['taskObjective'],
    },
  },
  {
    name: 'get_model_recommendation',
    description: 'Get transparent, optional model recommendation for a task type.',
    inputSchema: {
      type: 'object',
      properties: {
        taskType: { type: 'string', description: 'planning | coding | debugging | research | simple' },
      },
    },
  },
  {
    name: 'get_context_budget',
    description: 'Get the user’s default context token budget, compression level, and learning pause status.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'record_task_outcome',
    description: 'Record a task outcome, failure/solution, and generate pending_review memory suggestions.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Task UUID' },
        outcome: { type: 'string', description: 'success | partial | failure' },
        summary: { type: 'string', description: 'Outcome summary' },
        workingSolution: { type: 'string', description: 'Optional working solution' },
        lessonsLearned: { type: 'string', description: 'Optional lessons learned' },
      },
      required: ['taskId', 'outcome', 'summary'],
    },
  },
  {
    name: 'suggest_personal_profile_update',
    description: 'Propose a pending_review personal workstyle observation (never auto-confirmed).',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Observed preference or instruction text' },
        sourceRef: { type: 'string', description: 'Optional source reference' },
      },
      required: ['text'],
    },
  },
];

export const WORKING_STATE_MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'get_project_working_state',
    description:
      'Read what is happening on a project right now: phase, active task, subtasks, blockers, reported test results, changed files, open file conflicts and warnings. Every item says whether it was automatic, manual or inferred.',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string', description: 'Project UUID' } },
      required: ['projectId'],
    },
  },
  {
    name: 'get_latest_handoff',
    description:
      'Fetch the most recent prepared handoff for a project (optionally for one destination platform), including its staleness. Returns null when none exists. Read-only: it does not create a handoff.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project UUID' },
        destination: { type: 'string', description: 'Optional: claude_code | codex | gemini | antigravity | ollama_local | generic_markdown' },
      },
      required: ['projectId'],
    },
  },
  {
    name: 'prepare_handoff',
    description:
      'Prepare a versioned, provider-independent handoff package for a project (optionally refreshing the linked repository and attaching a note for the next AI).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project UUID' },
        destination: { type: 'string', description: 'claude_code | codex | gemini | antigravity | ollama_local | generic_markdown' },
        note: { type: 'string', description: 'Optional handoff note for the next AI' },
        taskId: { type: 'string', description: 'Optional task UUID' },
        refreshRepository: { type: 'boolean', description: 'Re-read linked repository before building handoff (default true)' },
      },
      required: ['projectId', 'destination'],
    },
  },
  {
    name: 'report_working_state_update',
    description:
      'Report progress you made: a note, subtasks, test results you actually ran, and files you changed (with SHA-256 hashes when you know them, which enables conflict detection). Idempotent when you pass ingestionKey. ContextBridge records these as tool-reported (automatic); it never runs tests or touches files itself.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project UUID' },
        provider: { type: 'string', description: 'Your tool name, e.g. claude_code, codex, gemini_cli, antigravity' },
        model: { type: 'string', description: 'Optional model name' },
        ingestionKey: { type: 'string', description: 'Stable unique key for this report (min 8 chars); resending the same key is ignored' },
        note: { type: 'string', description: 'Short progress note' },
        subtasks: { type: 'array', description: 'Array of { title, status: pending|in_progress|completed|blocked }' },
        tests: { type: 'array', description: 'Array of { command, outcome: passed|failed|error|skipped, total?, passed?, failed?, summary? }' },
        files: { type: 'array', description: 'Array of { path, changeType: added|modified|deleted|renamed, contentHash?, baseHash? }' },
      },
      required: ['projectId', 'provider'],
    },
  },
];

export const USAGE_MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'report_ai_usage',
    description:
      'Report AI usage for a request you made. Send ONLY numbers you really have: provider_reported for counts your provider returned, tokenizer_estimate for counts you estimated, subscription_unmetered when your plan exposes no counts (then omit the numbers). Never invent or round-trip guess values: unknown fields must be left out. Cost is only recorded if you pass it; ContextBridge calculates costs only from prices the user entered. Idempotent with dedupeKey.',
    inputSchema: {
      type: 'object',
      properties: {
        provider: { type: 'string', description: 'Provider or tool name, e.g. anthropic, openai, gemini, ollama' },
        model: { type: 'string', description: 'Model name as the provider reports it' },
        measurementSource: { type: 'string', description: 'provider_reported | imported_metadata | tokenizer_estimate | subscription_unmetered' },
        projectId: { type: 'string', description: 'Optional project UUID' },
        taskId: { type: 'string', description: 'Optional task UUID' },
        inputTokens: { type: 'number', description: 'Input tokens (include cached tokens), if known' },
        outputTokens: { type: 'number', description: 'Output tokens (include reasoning tokens), if known' },
        cachedTokens: { type: 'number', description: 'Cached input tokens, if known' },
        reasoningTokens: { type: 'number', description: 'Reasoning tokens, if known' },
        durationMs: { type: 'number', description: 'Request duration in milliseconds, if known' },
        requestStatus: { type: 'string', description: 'succeeded | failed (omit if unknown)' },
        retryCount: { type: 'number', description: 'Retries of this request, if known' },
        correctionCount: { type: 'number', description: 'Times the user had to correct the output, if known' },
        taskCategory: { type: 'string', description: 'coding | debugging | code_review | architecture_planning | research | documentation | testing | problem_solving' },
        costAmount: { type: 'number', description: 'Cost in costCurrency, only if you actually know it' },
        costCurrency: { type: 'string', description: '3-letter currency code' },
        costReportedByProvider: { type: 'boolean', description: 'true only if the provider response itself carried this cost' },
        dedupeKey: { type: 'string', description: 'Stable unique key (min 8 chars); resending the same key is ignored' },
      },
      required: ['provider', 'model', 'measurementSource'],
    },
  },
];

export const SKILLS_MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'list_skills',
    description:
      'List Agent Skills (SKILL.md) installed in ContextBridge (project, workspace, and global skill roots), or recommend skills matching a query.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project UUID to include project-local skills' },
        query: { type: 'string', description: 'Optional task description to rank/recommend matching skills' },
      },
    },
  },
  {
    name: 'get_skill',
    description:
      'Retrieve the full SKILL.md playbook and reference files for a specific Agent Skill slug.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Skill slug, e.g. react-doctor, judgment-day, codebase-design' },
        projectId: { type: 'string', description: 'Optional project UUID' },
      },
      required: ['slug'],
    },
  },
  {
    name: 'run_skill_check',
    description:
      'Run an executable diagnostic skill (react-doctor or improve-codebase-architecture) on a linked project repository.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Executable skill slug: react-doctor | improve-codebase-architecture' },
        projectId: { type: 'string', description: 'Project UUID with linked local repository' },
        scope: { type: 'string', description: 'Optional for react-doctor: changed | full' },
      },
      required: ['slug', 'projectId'],
    },
  },
];

export const ALL_MCP_TOOLS: McpToolDefinition[] = [
  ...CONTEXTBRIDGE_MCP_TOOLS,
  ...WORKING_STATE_MCP_TOOLS,
  ...USAGE_MCP_TOOLS,
  ...SKILLS_MCP_TOOLS,
];

export class ContextBridgeMcpServer {
  constructor(
    private readonly apiBaseUrl: string,
    private readonly authToken: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async handleRpcRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    const id = req.id ?? null;

    if (req.method === 'notifications/initialized') {
      return null;
    }

    if (req.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          serverInfo: { name: 'contextbridge-universal-mcp', version: '0.1.0' },
          capabilities: { tools: {} },
        },
      };
    }

    if (req.method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: { tools: ALL_MCP_TOOLS },
      };
    }

    if (req.method === 'tools/call') {
      const name = String(req.params?.name ?? '');
      const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
      try {
        const data = await this.executeTool(name, args);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
          },
        };
      } catch (err) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [
              {
                type: 'text',
                text: err instanceof Error ? err.message : 'Tool execution failed',
              },
            ],
          },
        };
      }
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${req.method}` },
    };
  }

  async executeTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    switch (name) {
      case 'get_personal_workstyle':
      case 'get_user_coding_preferences':
        return this.callApi('GET', '/personal-intelligence');

      case 'get_relevant_project_history': {
        const projectId = String(args.projectId ?? '');
        const [dna, patterns] = await Promise.all([
          this.callApi('GET', `/projects/${encodeURIComponent(projectId)}/dna`),
          this.callApi('GET', '/cross-project/patterns'),
        ]);
        return { dna, crossProjectPatterns: patterns };
      }

      case 'get_previous_similar_tasks': {
        const query = String(args.query ?? '');
        const projectId = args.projectId ? String(args.projectId) : undefined;
        const memories = await this.callApi('POST', '/memories/retrieve', {
          query,
          ...(projectId ? { projectId } : {}),
          limit: 8,
        });
        const tasks = projectId
          ? await this.callApi('GET', `/tasks?projectId=${encodeURIComponent(projectId)}`)
          : [];
        return { tasks, memories };
      }

      case 'get_recommended_instructions': {
        const parseList = (v: unknown) =>
          typeof v === 'string'
            ? v
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
            : [];
        return this.callApi('POST', '/workspace/recommendations', {
          languages: parseList(args.languages),
          frameworks: parseList(args.frameworks),
          taskType: args.taskType ? String(args.taskType) : 'coding',
        });
      }

      case 'prepare_new_session_context':
        return this.callApi('POST', '/sessions/prepare-context', {
          ...(args.projectId ? { projectId: String(args.projectId) } : {}),
          targetPlatform: args.targetPlatform ? String(args.targetPlatform) : 'mcp_client',
          taskType: args.taskType ? String(args.taskType) : 'coding',
          taskObjective: String(args.taskObjective ?? ''),
          ...(args.tokenBudget !== undefined ? { tokenBudget: Number(args.tokenBudget) } : {}),
        });

      case 'get_model_recommendation': {
        const taskType = args.taskType ? String(args.taskType) : 'coding';
        return this.callApi('GET', `/models/recommend?taskType=${encodeURIComponent(taskType)}`);
      }

      case 'get_context_budget':
        return this.callApi('GET', '/learning/settings');

      case 'record_task_outcome':
        return this.callApi('POST', '/outcomes', {
          taskId: String(args.taskId ?? ''),
          outcome: String(args.outcome ?? 'success'),
          summary: String(args.summary ?? ''),
          ...(args.workingSolution ? { workingSolution: String(args.workingSolution) } : {}),
          ...(args.lessonsLearned ? { lessonsLearned: String(args.lessonsLearned) } : {}),
          suggestMemories: true,
        });

      case 'suggest_personal_profile_update':
        return this.callApi('POST', '/personal-intelligence/observations/extract', {
          text: String(args.text ?? ''),
          sourceRef: args.sourceRef ? String(args.sourceRef) : 'mcp_suggestion',
        });

      case 'get_project_working_state':
        return this.callApi('GET', `/projects/${encodeURIComponent(String(args.projectId ?? ''))}/working-state`);

      case 'get_latest_handoff': {
        const projectId = encodeURIComponent(String(args.projectId ?? ''));
        const destination = args.destination ? String(args.destination) : null;
        const list = (await this.callApi('GET', `/projects/${projectId}/handoff-packages`)) as Array<{
          destination: string;
          status: string;
        }>;
        const latest = list.find((p) => p.status !== 'superseded' && (!destination || p.destination === destination)) ?? null;
        return {
          handoff: latest,
          note: latest ? undefined : 'No prepared handoff exists. Call prepare_handoff or create one in the ContextBridge dashboard.',
        };
      }

      case 'prepare_handoff': {
        const projectId = String(args.projectId ?? '').trim();
        const destination = String(args.destination ?? '').trim();
        if (!projectId || !destination) {
          throw new Error('projectId and destination are required');
        }
        return this.callApi('POST', `/projects/${encodeURIComponent(projectId)}/handoff-packages`, {
          destination,
          ...(args.note ? { note: String(args.note) } : {}),
          ...(args.taskId ? { taskId: String(args.taskId) } : {}),
          ...(args.refreshRepository !== undefined
            ? { refreshRepository: Boolean(args.refreshRepository) }
            : {}),
        });
      }

      case 'report_working_state_update': {
        const projectId = encodeURIComponent(String(args.projectId ?? ''));
        const subtasks = Array.isArray(args.subtasks) ? args.subtasks : [];
        return this.callApi('POST', `/projects/${projectId}/working-state/ingest`, {
          origin: 'automatic',
          actor: {
            provider: String(args.provider ?? ''),
            ...(args.model ? { model: String(args.model) } : {}),
          },
          ...(args.ingestionKey ? { ingestionKey: String(args.ingestionKey) } : {}),
          ...(args.note ? { note: String(args.note) } : {}),
          ...(subtasks.length > 0
            ? { items: subtasks.map((t) => ({ kind: 'subtask', ...(t as Record<string, unknown>) })) }
            : {}),
          ...(Array.isArray(args.tests) && args.tests.length > 0 ? { tests: args.tests } : {}),
          ...(Array.isArray(args.files) && args.files.length > 0 ? { files: args.files } : {}),
        });
      }

      case 'report_ai_usage': {
        // Forward exactly what was reported; absent fields stay absent (unknown, never zero).
        const allowed = ['provider', 'model', 'measurementSource', 'projectId', 'taskId', 'inputTokens', 'outputTokens', 'cachedTokens', 'reasoningTokens', 'durationMs', 'requestStatus', 'retryCount', 'correctionCount', 'taskCategory', 'costAmount', 'costCurrency', 'costReportedByProvider', 'dedupeKey'];
        const body: Record<string, unknown> = { recordOrigin: 'mcp' };
        for (const key of allowed) if (args[key] !== undefined && args[key] !== null && args[key] !== '') body[key] = args[key];
        return this.callApi('POST', '/usage/analytics/events', body);
      }

      case 'list_skills': {
        if (args.query && String(args.query).trim().length >= 2) {
          return this.callApi('POST', '/skills/recommend', {
            query: String(args.query),
            ...(args.projectId ? { projectId: String(args.projectId) } : {}),
          });
        }
        const q = args.projectId ? `?projectId=${encodeURIComponent(String(args.projectId))}` : '';
        return this.callApi('GET', `/skills${q}`);
      }

      case 'get_skill': {
        const rawSlug = String(args.slug ?? '').trim();
        if (!rawSlug) {
          throw new Error('slug is required');
        }
        const slug = encodeURIComponent(rawSlug);
        const q = args.projectId ? `?projectId=${encodeURIComponent(String(args.projectId))}` : '';
        return this.callApi('GET', `/skills/${slug}${q}`);
      }

      case 'run_skill_check': {
        const slug = encodeURIComponent(String(args.slug ?? ''));
        return this.callApi('POST', `/skills/${slug}/run`, {
          projectId: String(args.projectId ?? ''),
          ...(args.scope ? { scope: String(args.scope) } : {}),
        });
      }

      default:
        throw new Error(`Unknown MCP tool: ${name}`);
    }
  }

  private async callApi(method: string, path: string, body?: unknown): Promise<unknown> {
    const base = this.apiBaseUrl.replace(/\/$/, '');
    const res = await this.fetchImpl(`${base}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(this.authToken ? { Authorization: `Bearer ${this.authToken}` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

    const text = await res.text();
    let json: { data?: unknown; error?: { message?: string } } = {};
    if (text) {
      try {
        json = JSON.parse(text) as { data?: unknown; error?: { message?: string } };
      } catch {
        json = {};
      }
    }
    if (!res.ok) {
      throw new Error(json?.error?.message ?? `ContextBridge API error (${res.status})`);
    }
    return json.data ?? json;
  }
}
