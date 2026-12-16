import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type AiUsageEventDto,
  type AuthUser,
  type ModelPreferenceDto,
  type ModelRecommendationDto,
  type NewSessionContextPacketDto,
  type PrepareNewSessionContextPayload,
  PrepareNewSessionContextSchema,
  type RecordAiUsageEventPayload,
  RecordAiUsageEventSchema,
  type TaskType,
  TaskTypeSchema,
  type UpsertModelPreferencePayload,
  UpsertModelPreferenceSchema,
  type UsageSummaryDto,
} from '@contextbridge/shared-types';
import {
  type AuthenticatedRequest,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { TokenIntelligenceService } from './token-intelligence.service';

@ApiTags('session-continuity-and-tokens')
@ApiBearerAuth()
@Controller()
export class TokenIntelligenceController {
  constructor(
    @Inject(TokenIntelligenceService)
    private readonly tokenService: TokenIntelligenceService,
  ) {}

  @Post('usage/events')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Record token/context usage with strict measurementSource attribution' })
  async recordUsage(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(RecordAiUsageEventSchema)) body: RecordAiUsageEventPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<AiUsageEventDto> {
    return this.tokenService.recordUsageEvent(user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Get('usage/summary')
  @ApiOperation({ summary: 'Get aggregated token usage and measurement attribution summary' })
  async getUsageSummary(@CurrentUser() user: AuthUser): Promise<UsageSummaryDto> {
    return this.tokenService.getUsageSummary(user.id);
  }

  @Get('models/preferences')
  @ApiOperation({ summary: 'List user-configured model preferences by task type' })
  async listModelPreferences(@CurrentUser() user: AuthUser): Promise<ModelPreferenceDto[]> {
    return this.tokenService.listModelPreferences(user.id);
  }

  @Put('models/preferences')
  @ApiOperation({ summary: 'Set preferred provider and model for a task type' })
  async upsertModelPreference(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(UpsertModelPreferenceSchema)) body: UpsertModelPreferencePayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<ModelPreferenceDto> {
    return this.tokenService.upsertModelPreference(user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Get('models/recommend')
  @ApiOperation({ summary: 'Get transparent, optional model recommendation for a task type' })
  async recommendModel(
    @CurrentUser() user: AuthUser,
    @Query('taskType') rawTaskType: string | undefined,
  ): Promise<ModelRecommendationDto> {
    const parsed = TaskTypeSchema.safeParse(rawTaskType ?? 'coding');
    const taskType: TaskType = parsed.success ? parsed.data : 'coding';
    return this.tokenService.recommendModel(user.id, taskType);
  }

  @Post('sessions/prepare-context')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Prepare compact, budget-aware starting context for a new AI session',
  })
  async prepareContext(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(PrepareNewSessionContextSchema))
    body: PrepareNewSessionContextPayload,
  ): Promise<NewSessionContextPacketDto> {
    return this.tokenService.prepareNewSessionContext(user.id, body);
  }
}
