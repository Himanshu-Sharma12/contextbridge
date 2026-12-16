import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type AiPlatformCapabilitiesDto,
  type AiSessionDetailDto,
  type AiSessionDto,
  type AuthUser,
  type ImportAiSessionPayload,
  ImportAiSessionSchema,
} from '@contextbridge/shared-types';
import {
  type AuthenticatedRequest,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RATE_LIMITS, RateLimit } from '../../common/rate-limit/rate-limit.decorator';
import { SessionsService } from './sessions.service';

@ApiTags('sessions-and-platforms')
@ApiBearerAuth()
@Controller()
export class SessionsController {
  constructor(@Inject(SessionsService) private readonly sessionsService: SessionsService) {}

  @Get('platforms')
  @ApiOperation({ summary: 'List supported AI platform adapters and their honest capabilities' })
  listPlatforms(): AiPlatformCapabilitiesDto[] {
    return this.sessionsService.listPlatforms();
  }

  @RateLimit(RATE_LIMITS.sessionImport)
  @Post('sessions/import')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Import and normalize an authorized AI conversation or session' })
  async importSession(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(ImportAiSessionSchema)) body: ImportAiSessionPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<AiSessionDetailDto> {
    return this.sessionsService.importSession(user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Get('sessions')
  @ApiOperation({ summary: 'List normalized AI sessions for the authenticated user' })
  async listSessions(
    @CurrentUser() user: AuthUser,
    @Query('projectId', new ParseUUIDPipe({ optional: true })) projectId?: string,
  ): Promise<AiSessionDto[]> {
    return this.sessionsService.listSessions(user.id, projectId);
  }

  @Get('sessions/:id')
  @ApiOperation({ summary: 'Get normalized AI session detail, turns, and extracted signals' })
  async getSession(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<AiSessionDetailDto> {
    return this.sessionsService.getSession(id, user.id);
  }
}
