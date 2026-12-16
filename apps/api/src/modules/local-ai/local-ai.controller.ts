import { Controller, Get, Inject } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { LocalAiStatusDto, OllamaHealthDto } from '@contextbridge/shared-types';
import { LocalAiService } from './local-ai.service';

@ApiTags('local-ai')
@ApiBearerAuth()
@Controller('local-ai')
export class LocalAiController {
  constructor(@Inject(LocalAiService) private readonly localAiService: LocalAiService) {}

  @Get('status')
  @ApiOperation({
    summary:
      'Discover local & remote Ollama models, check health, and compute hardware-aware local recommendations',
  })
  async getStatus(): Promise<LocalAiStatusDto> {
    return this.localAiService.getStatus();
  }

  @Get('health')
  @ApiOperation({ summary: 'Check local Ollama server reachability and model counts' })
  async getHealth(): Promise<OllamaHealthDto> {
    return this.localAiService.getHealth();
  }
}
