import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type AuthUser,
  type CreateHandoffPayload,
  CreateHandoffSchema,
  type FailureRecordDto,
  type HandoffProviderAvailabilityDto,
  type OverviewDashboardDto,
  type RecordTaskOutcomePayload,
  RecordTaskOutcomeSchema,
  type TaskDto,
  type TaskHandoffDto,
  type TaskOutcomeDto,
} from '@contextbridge/shared-types';
import {
  type AuthenticatedRequest,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RATE_LIMITS, RateLimit } from '../../common/rate-limit/rate-limit.decorator';
import { HandoffsService } from './handoffs.service';

@ApiTags('handoffs-and-outcomes')
@ApiBearerAuth()
@Controller()
export class HandoffsController {
  constructor(@Inject(HandoffsService) private readonly handoffsService: HandoffsService) {}

  @Get('overview')
  @ApiOperation({ summary: 'Get authenticated user dashboard overview metrics and recent activity' })
  async getOverview(@CurrentUser() user: AuthUser): Promise<OverviewDashboardDto> {
    return this.handoffsService.getOverviewDashboard(user.id);
  }

  @Get('handoffs/providers')
  @ApiOperation({ summary: 'List AI handoff providers and real configuration availability' })
  getProviderAvailability(): HandoffProviderAvailabilityDto[] {
    return this.handoffsService.getProviderAvailability();
  }

  @RateLimit(RATE_LIMITS.handoffCreate)
  @Post('handoffs')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a task and execute or prepare an AI handoff' })
  async createHandoff(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(CreateHandoffSchema)) body: CreateHandoffPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<{ task: TaskDto; handoff: TaskHandoffDto }> {
    return this.handoffsService.createHandoff(user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Get('handoffs')
  @ApiOperation({ summary: 'List AI handoffs for a project' })
  async listHandoffs(
    @CurrentUser() user: AuthUser,
    @Query('projectId', ParseUUIDPipe) projectId: string,
  ): Promise<TaskHandoffDto[]> {
    return this.handoffsService.listHandoffs(projectId, user.id);
  }

  @Get('tasks')
  @ApiOperation({ summary: 'List tasks for a project' })
  async listTasks(
    @CurrentUser() user: AuthUser,
    @Query('projectId', ParseUUIDPipe) projectId: string,
  ): Promise<TaskDto[]> {
    return this.handoffsService.listTasks(projectId, user.id);
  }

  @Get('outcomes')
  @ApiOperation({ summary: 'List task outcomes and failure records for a project' })
  async listOutcomes(
    @CurrentUser() user: AuthUser,
    @Query('projectId', ParseUUIDPipe) projectId: string,
  ): Promise<{ outcomes: TaskOutcomeDto[]; failures: FailureRecordDto[] }> {
    return this.handoffsService.listOutcomes(projectId, user.id);
  }

  @Post('outcomes')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Record task outcome and generate pending_review memory update suggestions',
  })
  async recordOutcome(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(RecordTaskOutcomeSchema)) body: RecordTaskOutcomePayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<TaskOutcomeDto> {
    return this.handoffsService.recordOutcome(user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }
}
