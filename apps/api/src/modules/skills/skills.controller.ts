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
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type AuthUser,
  type RecommendSkillsPayload,
  RecommendSkillsSchema,
  type RunSkillCheckPayload,
  RunSkillCheckSchema,
  type SkillDetailDto,
  type SkillDiagnosticResultDto,
  type SkillRecommendationDto,
  type SkillSummaryDto,
} from '@contextbridge/shared-types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { SkillsService } from './skills.service';

@ApiTags('skills')
@ApiBearerAuth()
@Controller('skills')
export class SkillsController {
  constructor(@Inject(SkillsService) private readonly skillsService: SkillsService) {}

  @Get()
  @ApiOperation({ summary: 'List installed Agent Skills (SKILL.md) across project, workspace, and global roots' })
  list(
    @CurrentUser() user: AuthUser,
    @Query('projectId', new ParseUUIDPipe({ optional: true })) projectId?: string,
  ): Promise<SkillSummaryDto[]> {
    return this.skillsService.listSkills(user.id, projectId);
  }

  @Post('recommend')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Recommend relevant Agent Skills for a task objective and optional project stack' })
  recommend(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(RecommendSkillsSchema)) body: RecommendSkillsPayload,
  ): Promise<SkillRecommendationDto[]> {
    return this.skillsService.recommendSkills(user.id, body.query, body.projectId, body.limit);
  }

  @Get(':slug')
  @ApiOperation({ summary: 'Get full SKILL.md content and reference files for a skill' })
  getOne(
    @CurrentUser() user: AuthUser,
    @Param('slug') slug: string,
    @Query('projectId', new ParseUUIDPipe({ optional: true })) projectId?: string,
  ): Promise<SkillDetailDto> {
    return this.skillsService.getSkill(user.id, slug, projectId);
  }

  @Post(':slug/run')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Run an executable diagnostic skill (e.g. react-doctor, improve-codebase-architecture) on a linked project' })
  runCheck(
    @CurrentUser() user: AuthUser,
    @Param('slug') slug: string,
    @Body(new ZodValidationPipe(RunSkillCheckSchema)) body: RunSkillCheckPayload,
  ): Promise<SkillDiagnosticResultDto> {
    return this.skillsService.runSkillCheck(user.id, slug, body);
  }
}
