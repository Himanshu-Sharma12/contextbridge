export interface OllamaModelDto {
  name: string;
  sizeBytes: number;
  parameterSize: string | null;
  quantizationLevel: string | null;
  family: string | null;
  modifiedAt: string | null;
  isRemoteCloud: boolean;
  executionLocation: 'local' | 'ollama_cloud';
  capability: 'chat' | 'embedding' | 'unknown';
}

export interface OllamaHealthDto {
  reachable: boolean;
  baseUrl: string;
  version: string | null;
  localModelsCount: number;
  remoteCloudModelsCount: number;
  error: string | null;
}

export interface HardwareProfileDto {
  platform: string;
  arch: string;
  cpuModel: string;
  cpuCores: number;
  totalMemoryGb: number;
  freeMemoryGb: number;
  memoryTier: 'low' | 'medium' | 'high' | 'workstation';
}

export interface LocalModelRecommendationItemDto {
  modelName: string;
  role: 'coding' | 'planning' | 'debugging' | 'embedding' | 'general';
  executionLocation: 'local';
  installedLocally: boolean;
  pullRequired: boolean;
  suggestedPullCommand: string | null;
  minRamGb: number;
  reason: string;
}

export interface LocalAiStatusDto {
  health: OllamaHealthDto;
  models: OllamaModelDto[];
  hardware: HardwareProfileDto;
  recommendations: LocalModelRecommendationItemDto[];
  note: string;
}
