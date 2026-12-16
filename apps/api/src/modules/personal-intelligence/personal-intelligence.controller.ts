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
  Put,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type AnalyzeCodingDnaPayload,
  AnalyzeCodingDnaSchema,
  type AnalyzeCodingDnaResultDto,
  type AuthUser,
  type CodingPatternHistoryDto,
  type CreateUserGoalPayload,
  CreateUserGoalSchema,
  type ExtractProfileObservationsPayload,
  ExtractProfileObservationsSchema,
  type PersonalCodingDnaSnapshotDto,
  type PersonalCodingPatternDto,
  type PersonalIntelligenceSnapshotDto,
  type ReviewCodingPatternPayload,
  ReviewCodingPatternSchema,
  type ReviewObservationPayload,
  ReviewObservationSchema,
  type UpdateUserGoalPayload,
  UpdateUserGoalSchema,
  type UpsertPersonalProfilePayload,
  UpsertPersonalProfileSchema,
  type UserGoalDto,
  type WorkstyleObservationDto,
} from '@contextbridge/shared-types';
import {
  type AuthenticatedRequest,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { CodingDnaService } from './coding-dna.service';
import { PersonalIntelligenceService } from './personal-intelligence.service';

@ApiTags('personal-intelligence')
@ApiBearerAuth()
@Controller('personal-intelligence')
export class PersonalIntelligenceController {
  constructor(
    @Inject(PersonalIntelligenceService)
    private readonly personalService: PersonalIntelligenceService,
    @Inject(CodingDnaService)
    private readonly codingDnaService: CodingDnaService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Get authenticated user Personal Intelligence Profile snapshot' })
  async getSnapshot(@CurrentUser() user: AuthUser): Promise<PersonalIntelligenceSnapshotDto> {
    return this.personalService.getSnapshot(user.id);
  }

  @Put('profile')
  @ApiOperation({ summary: 'Update Personal Identity Profile, workstyle, and confirmed instructions' })
  async upsertProfile(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(UpsertPersonalProfileSchema)) body: UpsertPersonalProfilePayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<PersonalIntelligenceSnapshotDto> {
    return this.personalService.upsertProfile(user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Post('observations/extract')
  @ApiOperation({
    summary: 'Extract pending_review preference/workstyle observations from imported text',
  })
  async extractObservations(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(ExtractProfileObservationsSchema))
    body: ExtractProfileObservationsPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<WorkstyleObservationDto[]> {
    return this.personalService.extractObservations(user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Post('observations/:id/review')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Approve, edit, or reject an inferred workstyle observation' })
  async reviewObservation(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(ReviewObservationSchema)) body: ReviewObservationPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<PersonalIntelligenceSnapshotDto> {
    return this.personalService.reviewObservation(id, user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Post('goals')
  @ApiOperation({ summary: 'Create a personal or project-linked goal' })
  async createGoal(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(CreateUserGoalSchema)) body: CreateUserGoalPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<UserGoalDto> {
    return this.personalService.createGoal(user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Patch('goals/:id')
  @ApiOperation({ summary: 'Update a personal goal' })
  async updateGoal(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(UpdateUserGoalSchema)) body: UpdateUserGoalPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<UserGoalDto> {
    return this.personalService.updateGoal(id, user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Delete('goals/:id')
  @ApiOperation({ summary: 'Delete a personal goal' })
  async deleteGoal(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<{ deleted: true }> {
    return this.personalService.deleteGoal(id, user.id, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Get('coding-dna')
  @ApiOperation({ summary: 'Get Personal Coding DNA overview, patterns, and evidence' })
  async getCodingDna(@CurrentUser() user: AuthUser): Promise<PersonalCodingDnaSnapshotDto> {
    return this.codingDnaService.getSnapshot(user.id);
  }

  @Post('coding-dna/analyze')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Analyze authorized projects to extract or update Coding DNA patterns' })
  async analyzeCodingDna(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(AnalyzeCodingDnaSchema)) body: AnalyzeCodingDnaPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<AnalyzeCodingDnaResultDto> {
    return this.codingDnaService.analyzeProjects(user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Patch('coding-dna/patterns/:id')
  @ApiOperation({ summary: 'Approve, reject, edit, re-scope, or toggle context for a Coding DNA pattern' })
  async reviewCodingPattern(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(ReviewCodingPatternSchema)) body: ReviewCodingPatternPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<PersonalCodingPatternDto> {
    return this.codingDnaService.reviewPattern(user.id, id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Get('coding-dna/patterns/:id/history')
  @ApiOperation({ summary: 'Get provenance and review history for a Coding DNA pattern' })
  async getCodingPatternHistory(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<CodingPatternHistoryDto[]> {
    return this.codingDnaService.getPatternHistory(user.id, id);
  }
}
