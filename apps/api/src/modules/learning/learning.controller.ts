import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type AuthUser,
  type CrossProjectPatternDto,
  type LearningSettingsDto,
  type ReviewCrossProjectPatternPayload,
  ReviewCrossProjectPatternSchema,
  type UpdateLearningSettingsPayload,
  UpdateLearningSettingsSchema,
  type WorkspaceRecommendationDto,
  type WorkspaceRecommendationsPayload,
  WorkspaceRecommendationsSchema,
} from '@contextbridge/shared-types';
import {
  type AuthenticatedRequest,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RATE_LIMITS, RateLimit } from '../../common/rate-limit/rate-limit.decorator';
import { LearningService } from './learning.service';

@ApiTags('learning-and-cross-project')
@ApiBearerAuth()
@Controller()
export class LearningController {
  constructor(@Inject(LearningService) private readonly learningService: LearningService) {}

  @Get('learning/settings')
  @ApiOperation({ summary: 'Get learning pause status, default context budget, and compression' })
  async getSettings(@CurrentUser() user: AuthUser): Promise<LearningSettingsDto> {
    return this.learningService.getSettings(user.id);
  }

  @Patch('learning/settings')
  @ApiOperation({ summary: 'Pause/resume learning or update context budget & compression' })
  async updateSettings(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(UpdateLearningSettingsSchema)) body: UpdateLearningSettingsPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<LearningSettingsDto> {
    return this.learningService.updateSettings(user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @RateLimit(RATE_LIMITS.learningAnalyze)
  @Post('learning/analyze')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Run universal pattern & cross-project analysis (respects pause)' })
  async runAnalysis(@CurrentUser() user: AuthUser, @Req() req: AuthenticatedRequest) {
    return this.learningService.runLearningAnalysis(user.id, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Get('cross-project/patterns')
  @ApiOperation({ summary: 'List detected cross-project patterns for the authenticated user' })
  async listPatterns(@CurrentUser() user: AuthUser): Promise<CrossProjectPatternDto[]> {
    return this.learningService.listCrossProjectPatterns(user.id);
  }

  @Post('cross-project/patterns/:id/review')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Approve or reject a cross-project pattern suggestion' })
  async reviewPattern(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(ReviewCrossProjectPatternSchema))
    body: ReviewCrossProjectPatternPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<CrossProjectPatternDto> {
    return this.learningService.reviewCrossProjectPattern(id, user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Post('workspace/recommendations')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get personalized workspace recommendations from detected stack & prior projects',
  })
  async getWorkspaceRecommendations(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(WorkspaceRecommendationsSchema))
    body: WorkspaceRecommendationsPayload,
  ): Promise<WorkspaceRecommendationDto> {
    return this.learningService.getWorkspaceRecommendations(user.id, body);
  }

  @Get('learning/export')
  @ApiOperation({ summary: 'Export all learned observations, patterns, sessions, and settings' })
  async exportLearnedData(@CurrentUser() user: AuthUser) {
    return this.learningService.exportLearnedData(user.id);
  }

  @Delete('learning/data')
  @ApiOperation({ summary: 'Delete all learned observations, patterns, and imported sessions' })
  async deleteLearnedData(
    @CurrentUser() user: AuthUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<{ deleted: true }> {
    return this.learningService.deleteLearnedData(user.id, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }
}
