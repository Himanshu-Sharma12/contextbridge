import {
  Body,
  Controller,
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
  type AnalyzeProjectDnaPayload,
  AnalyzeProjectDnaSchema,
  type AuthUser,
  type CreateProjectDecisionPayload,
  CreateProjectDecisionSchema,
  type ProjectDecisionDto,
  type ProjectDnaSnapshotDto,
  type UpdateProjectDecisionPayload,
  UpdateProjectDecisionSchema,
} from '@contextbridge/shared-types';
import {
  type AuthenticatedRequest,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RATE_LIMITS, RateLimit } from '../../common/rate-limit/rate-limit.decorator';
import { ProjectDnaService } from './project-dna.service';

@ApiTags('project-dna')
@ApiBearerAuth()
@Controller('projects/:id/dna')
export class ProjectDnaController {
  constructor(@Inject(ProjectDnaService) private readonly projectDnaService: ProjectDnaService) {}

  @Get()
  @ApiOperation({ summary: 'Get Project DNA snapshot (scans, tech stack, architecture, decisions)' })
  async getSnapshot(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) projectId: string,
  ): Promise<ProjectDnaSnapshotDto> {
    return this.projectDnaService.getSnapshot(projectId, user.id);
  }

  @RateLimit(RATE_LIMITS.projectDnaAnalyze)
  @Post('analyze')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Run read-only Project DNA analysis on docs, inline files, or local directory' })
  async analyzeProject(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Body(new ZodValidationPipe(AnalyzeProjectDnaSchema)) body: AnalyzeProjectDnaPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<ProjectDnaSnapshotDto> {
    return this.projectDnaService.analyzeProject(projectId, user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Post('decisions')
  @ApiOperation({ summary: 'Record a source-linked project architecture/engineering decision' })
  async createDecision(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Body(new ZodValidationPipe(CreateProjectDecisionSchema)) body: CreateProjectDecisionPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<ProjectDecisionDto> {
    return this.projectDnaService.createDecision(projectId, user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Patch('decisions/:decisionId')
  @ApiOperation({ summary: 'Update or verify a project decision' })
  async updateDecision(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) projectId: string,
    @Param('decisionId', ParseUUIDPipe) decisionId: string,
    @Body(new ZodValidationPipe(UpdateProjectDecisionSchema)) body: UpdateProjectDecisionPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<ProjectDecisionDto> {
    return this.projectDnaService.updateDecision(projectId, decisionId, user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }
}
