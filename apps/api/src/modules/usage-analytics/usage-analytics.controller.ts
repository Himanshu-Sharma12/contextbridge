import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  type AuthUser,
  type BudgetAlertDto,
  type BudgetDto,
  type CalculateCostsResultDto,
  type CreateBudgetPayload,
  CreateBudgetSchema,
  type CreatePricingPayload,
  CreatePricingSchema,
  type ImportUsageEventsPayload,
  ImportUsageEventsSchema,
  type PricingSnapshotDto,
  type RecordUsageEventV2Payload,
  RecordUsageEventV2Schema,
  type SetTaskCategoryPayload,
  SetTaskCategorySchema,
  type TaskCategory,
  type UpdateBudgetPayload,
  UpdateBudgetSchema,
  type UsageAnalyticsQuery,
  UsageAnalyticsQuerySchema,
  type UsageBudgetsDto,
  type UsageEfficiencyDto,
  type UsageImportResultDto,
  type UsageOverviewDto,
  type UsageRecordResultDto,
} from '@contextbridge/shared-types';
import { type AuthenticatedRequest, CurrentUser } from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RATE_LIMITS, RateLimit } from '../../common/rate-limit/rate-limit.decorator';
import { UsageAnalyticsService } from './usage-analytics.service';

const metaOf = (req: AuthenticatedRequest) => ({
  ...(req.requestId ? { requestId: req.requestId } : {}),
  ...(req.ip ? { ipAddress: req.ip } : {}),
});
const Uuid = (name: string) => Param(name, new ZodValidationPipe(z.string().uuid()));

/** Usage analytics are personal: every call reads or writes only the signed-in user's own records. */
@ApiTags('ai-usage-analytics')
@ApiBearerAuth()
@Controller('usage')
export class UsageAnalyticsController {
  constructor(@Inject(UsageAnalyticsService) private readonly service: UsageAnalyticsService) {}

  @Post('analytics/events')
  @HttpCode(HttpStatus.CREATED)
  @RateLimit(RATE_LIMITS.usageRecord)
  @ApiOperation({ summary: 'Record one AI usage event with source and confidence. Idempotent with dedupeKey.' })
  record(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(RecordUsageEventV2Schema)) body: RecordUsageEventV2Payload,
    @Req() req: AuthenticatedRequest,
  ): Promise<UsageRecordResultDto> {
    return this.service.recordEvent(user.id, body, metaOf(req));
  }

  @Post('analytics/import')
  @HttpCode(HttpStatus.OK)
  @RateLimit(RATE_LIMITS.usageImport)
  @ApiOperation({ summary: 'Import up to 200 usage events (manual entry, exports, integrations)' })
  import(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(ImportUsageEventsSchema)) body: ImportUsageEventsPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<UsageImportResultDto> {
    return this.service.importEvents(user.id, body, metaOf(req));
  }

  @Get('analytics/overview')
  @RateLimit(RATE_LIMITS.usageAnalytics)
  @ApiOperation({ summary: 'Usage and cost overview with trends, breakdowns, budgets and forecast' })
  overview(@CurrentUser() user: AuthUser, @Query(new ZodValidationPipe(UsageAnalyticsQuerySchema)) query: UsageAnalyticsQuery): Promise<UsageOverviewDto> {
    return this.service.overview(user.id, query);
  }

  @Get('analytics/efficiency')
  @RateLimit(RATE_LIMITS.usageAnalytics)
  @ApiOperation({ summary: 'Model efficiency comparison on comparable tasks, with evidence-based recommendations' })
  efficiency(@CurrentUser() user: AuthUser, @Query(new ZodValidationPipe(UsageAnalyticsQuerySchema)) query: UsageAnalyticsQuery): Promise<UsageEfficiencyDto> {
    return this.service.efficiency(user.id, query);
  }

  @Get('pricing')
  @ApiOperation({ summary: 'Price snapshot history (append-only)' })
  pricing(@CurrentUser() user: AuthUser): Promise<PricingSnapshotDto[]> {
    return this.service.listPricing(user.id);
  }

  @Post('pricing')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Add a price snapshot. Earlier prices are never changed.' })
  addPricing(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(CreatePricingSchema)) body: CreatePricingPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<PricingSnapshotDto> {
    return this.service.createPricing(user.id, body, metaOf(req));
  }

  @Post('costs/calculate')
  @HttpCode(HttpStatus.OK)
  @RateLimit(RATE_LIMITS.usageImport)
  @ApiOperation({ summary: 'Calculate costs for events that have tokens but no cost, using the price in effect at each event' })
  calculate(@CurrentUser() user: AuthUser, @Req() req: AuthenticatedRequest): Promise<CalculateCostsResultDto> {
    return this.service.calculateMissingCosts(user.id, metaOf(req));
  }

  @Get('budgets')
  @ApiOperation({ summary: 'Budgets with current progress and alerts' })
  budgets(@CurrentUser() user: AuthUser): Promise<UsageBudgetsDto> {
    return this.service.evaluateBudgets(user.id, new Date());
  }

  @Post('budgets')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a daily or monthly budget (all, project, provider or model)' })
  createBudget(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(CreateBudgetSchema)) body: CreateBudgetPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<BudgetDto> {
    return this.service.createBudget(user.id, body, metaOf(req));
  }

  @Patch('budgets/:id')
  updateBudget(@CurrentUser() user: AuthUser, @Uuid('id') id: string, @Body(new ZodValidationPipe(UpdateBudgetSchema)) body: UpdateBudgetPayload): Promise<BudgetDto> {
    return this.service.updateBudget(user.id, id, body);
  }

  @Delete('budgets/:id')
  deleteBudget(@CurrentUser() user: AuthUser, @Uuid('id') id: string, @Req() req: AuthenticatedRequest): Promise<{ deleted: true }> {
    return this.service.deleteBudget(user.id, id, metaOf(req));
  }

  @Get('alerts')
  alerts(@CurrentUser() user: AuthUser): Promise<BudgetAlertDto[]> {
    return this.service.listAlerts(user.id);
  }

  @Post('alerts/:id/acknowledge')
  @HttpCode(HttpStatus.OK)
  acknowledge(@CurrentUser() user: AuthUser, @Uuid('id') id: string): Promise<{ acknowledged: true }> {
    return this.service.acknowledgeAlert(user.id, id);
  }

  @Put('tasks/:taskId/category')
  @ApiOperation({ summary: 'Set (or clear) the category of a task, used to compare models on similar tasks' })
  setCategory(
    @CurrentUser() user: AuthUser,
    @Uuid('taskId') taskId: string,
    @Body(new ZodValidationPipe(SetTaskCategorySchema)) body: SetTaskCategoryPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<{ taskId: string; category: TaskCategory | null }> {
    return this.service.setTaskCategory(user.id, taskId, body, metaOf(req));
  }
}
