import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { ApiOperation, ApiResponse as SwaggerResponse, ApiTags } from '@nestjs/swagger';
import type { HealthLive, HealthReady } from '@contextbridge/shared-types';
import { Public } from '../../common/decorators/public.decorator';
import { DrizzleService } from '../../database/drizzle.service';

@ApiTags('health')
@Public()
@Controller('health')
export class HealthController {
  constructor(@Inject(DrizzleService) private readonly drizzleService: DrizzleService) {}

  @Get('live')
  @ApiOperation({ summary: 'Check API process liveness' })
  @SwaggerResponse({ status: 200, description: 'API process is running' })
  getLive(): HealthLive {
    return {
      status: 'ok',
      service: 'contextbridge-api',
      uptimeSeconds: Math.floor(process.uptime()),
    };
  }

  @Get('ready')
  @ApiOperation({ summary: 'Check PostgreSQL connectivity and pgvector availability' })
  @SwaggerResponse({ status: 200, description: 'Database and pgvector are ready' })
  @SwaggerResponse({ status: 503, description: 'Database or pgvector is unavailable' })
  async getReady(): Promise<HealthReady> {
    const check = await this.drizzleService.checkReadiness();
    const isReady = check.database === 'up' && check.pgvector === 'installed';

    if (!isReady) {
      throw new ServiceUnavailableException({
        code: 'SERVICE_UNAVAILABLE',
        message: 'Database or pgvector extension is not ready',
        details: [
          { field: 'database', reason: check.database },
          { field: 'pgvector', reason: check.pgvector },
        ],
      });
    }

    return {
      status: 'ready',
      database: check.database,
      pgvector: check.pgvector,
    };
  }
}
