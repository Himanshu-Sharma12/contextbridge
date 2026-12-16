import { Inject, Injectable } from '@nestjs/common';
import { arch, cpus, freemem, platform, totalmem } from 'node:os';
import type {
  HardwareProfileDto,
  LocalAiStatusDto,
  LocalModelRecommendationItemDto,
  OllamaHealthDto,
  OllamaModelDto,
} from '@contextbridge/shared-types';
import { type AppEnv } from '../../config/env';
import { APP_ENV } from '../../config/tokens';
import type { FetchFn } from '../embeddings/providers/openai-embedding.adapter';

interface RawOllamaTagModel {
  name?: string;
  model?: string;
  size?: number;
  modified_at?: string;
  remote_model?: string;
  remote_host?: string;
  details?: {
    parameter_size?: string;
    quantization_level?: string;
    family?: string;
  };
}

@Injectable()
export class LocalAiService {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private fetchImpl: FetchFn = fetch;

  constructor(@Inject(APP_ENV) env: AppEnv) {
    this.baseUrl = env.OLLAMA_BASE_URL.replace(/\/+$/, '');
    this.timeoutMs = env.OLLAMA_TIMEOUT_MS;
  }

  static createForTest(env: AppEnv, fetchImpl: FetchFn): LocalAiService {
    const instance = new LocalAiService(env);
    instance.fetchImpl = fetchImpl;
    return instance;
  }

  async getStatus(): Promise<LocalAiStatusDto> {
    const [discovery, hardware] = await Promise.all([
      this.discoverModels(),
      Promise.resolve(this.getHardwareProfile()),
    ]);
    const recommendations = this.buildHardwareRecommendations(hardware, discovery.models);

    return {
      health: discovery.health,
      models: discovery.models,
      hardware,
      recommendations,
      note: 'Models are never downloaded automatically. Run the suggested `ollama pull` command only if you choose to install a model.',
    };
  }

  async getHealth(): Promise<OllamaHealthDto> {
    const discovery = await this.discoverModels();
    return discovery.health;
  }

  async discoverModels(): Promise<{ health: OllamaHealthDto; models: OllamaModelDto[] }> {
    let version: string | null = null;
    try {
      const verRes = await this.fetchImpl(`${this.baseUrl}/api/version`, {
        method: 'GET',
        signal: AbortSignal.timeout(Math.min(this.timeoutMs, 4000)),
      });
      if (verRes.ok) {
        const verJson = (await verRes.json()) as { version?: string };
        version = verJson.version ?? null;
      }
    } catch {
      // Handled below via /api/tags
    }

    let tagsRes: Response;
    try {
      tagsRes = await this.fetchImpl(`${this.baseUrl}/api/tags`, {
        method: 'GET',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Connection failed';
      return {
        health: {
          reachable: false,
          baseUrl: this.baseUrl,
          version,
          localModelsCount: 0,
          remoteCloudModelsCount: 0,
          error: `Local Ollama server unreachable at ${this.baseUrl}: ${msg}`,
        },
        models: [],
      };
    }

    if (!tagsRes.ok) {
      return {
        health: {
          reachable: false,
          baseUrl: this.baseUrl,
          version,
          localModelsCount: 0,
          remoteCloudModelsCount: 0,
          error: `Ollama /api/tags returned HTTP ${tagsRes.status}`,
        },
        models: [],
      };
    }

    let payload: { models?: RawOllamaTagModel[] };
    try {
      payload = (await tagsRes.json()) as { models?: RawOllamaTagModel[] };
    } catch {
      return {
        health: {
          reachable: false,
          baseUrl: this.baseUrl,
          version,
          localModelsCount: 0,
          remoteCloudModelsCount: 0,
          error: 'Ollama /api/tags returned invalid JSON',
        },
        models: [],
      };
    }

    const models: OllamaModelDto[] = (payload.models ?? [])
      .filter((m) => Boolean(m.name || m.model))
      .map((m) => {
        const name = String(m.name ?? m.model);
        const isRemoteCloud =
          Boolean(m.remote_host || m.remote_model) ||
          /:cloud$/i.test(name) ||
          /-cloud$/i.test(name);
        const family = m.details?.family ?? null;
        const lower = `${name} ${family ?? ''}`.toLowerCase();
        const capability: OllamaModelDto['capability'] =
          /embed|nomic-embed|bge-|mxbai-embed|all-minilm/.test(lower) ? 'embedding' : 'chat';

        return {
          name,
          sizeBytes: m.size ?? 0,
          parameterSize: m.details?.parameter_size ?? null,
          quantizationLevel: m.details?.quantization_level ?? null,
          family,
          modifiedAt: m.modified_at ?? null,
          isRemoteCloud,
          executionLocation: isRemoteCloud ? 'ollama_cloud' : 'local',
          capability,
        };
      });

    const localModelsCount = models.filter((m) => !m.isRemoteCloud).length;
    const remoteCloudModelsCount = models.filter((m) => m.isRemoteCloud).length;

    return {
      health: {
        reachable: true,
        baseUrl: this.baseUrl,
        version,
        localModelsCount,
        remoteCloudModelsCount,
        error: null,
      },
      models,
    };
  }

  getHardwareProfile(): HardwareProfileDto {
    const cpuList = cpus();
    const totalGb = Number((totalmem() / 1024 ** 3).toFixed(1));
    const freeGb = Number((freemem() / 1024 ** 3).toFixed(1));

    const memoryTier: HardwareProfileDto['memoryTier'] =
      totalGb < 12 ? 'low' : totalGb < 24 ? 'medium' : totalGb < 48 ? 'high' : 'workstation';

    return {
      platform: platform(),
      arch: arch(),
      cpuModel: cpuList[0]?.model ?? 'unknown',
      cpuCores: cpuList.length,
      totalMemoryGb: totalGb,
      freeMemoryGb: freeGb,
      memoryTier,
    };
  }

  buildHardwareRecommendations(
    hardware: HardwareProfileDto,
    discovered: OllamaModelDto[],
  ): LocalModelRecommendationItemDto[] {
    const localNames = new Set(
      discovered.filter((m) => !m.isRemoteCloud).map((m) => m.name.toLowerCase()),
    );
    const hasModel = (target: string) =>
      Array.from(localNames).some(
        (n) => n === target.toLowerCase() || n.startsWith(`${target.toLowerCase().split(':')[0]}:`),
      );

    const catalog: Array<{
      modelName: string;
      role: LocalModelRecommendationItemDto['role'];
      minRamGb: number;
      reason: string;
    }> =
      hardware.memoryTier === 'low'
        ? [
            {
              modelName: 'qwen2.5-coder:3b',
              role: 'coding',
              minRamGb: 4,
              reason: `Fits comfortably within ${hardware.totalMemoryGb} GB RAM for local coding tasks.`,
            },
            {
              modelName: 'llama3.2:3b',
              role: 'planning',
              minRamGb: 4,
              reason: `Lightweight local planning model for ${hardware.totalMemoryGb} GB RAM.`,
            },
            {
              modelName: 'nomic-embed-text',
              role: 'embedding',
              minRamGb: 1,
              reason: 'Compact 768-dim local embedding model for pgvector retrieval.',
            },
          ]
        : hardware.memoryTier === 'medium'
          ? [
              {
                modelName: 'qwen2.5-coder:7b',
                role: 'coding',
                minRamGb: 8,
                reason: `Strong 7B coding model well-suited to ${hardware.totalMemoryGb} GB RAM.`,
              },
              {
                modelName: 'llama3.1:8b',
                role: 'planning',
                minRamGb: 8,
                reason: `Balanced 8B general/planning model for ${hardware.totalMemoryGb} GB RAM.`,
              },
              {
                modelName: 'nomic-embed-text',
                role: 'embedding',
                minRamGb: 1,
                reason: 'Fast 768-dim local embedding model for pgvector retrieval.',
              },
            ]
          : [
              {
                modelName: 'qwen2.5-coder:14b',
                role: 'coding',
                minRamGb: 16,
                reason: `High-accuracy 14B local coding model leveraging ${hardware.totalMemoryGb} GB RAM.`,
              },
              {
                modelName: 'deepseek-r1:14b',
                role: 'debugging',
                minRamGb: 16,
                reason: `Reasoning-focused local debugging model for ${hardware.totalMemoryGb} GB RAM.`,
              },
              {
                modelName: 'mxbai-embed-large',
                role: 'embedding',
                minRamGb: 2,
                reason: 'High-quality 1024-dim local embedding model for pgvector retrieval.',
              },
            ];

    return catalog.map((item) => {
      const installedLocally = hasModel(item.modelName);
      return {
        modelName: item.modelName,
        role: item.role,
        executionLocation: 'local',
        installedLocally,
        pullRequired: !installedLocally,
        suggestedPullCommand: installedLocally ? null : `ollama pull ${item.modelName}`,
        minRamGb: item.minRamGb,
        reason: item.reason,
      };
    });
  }
}
