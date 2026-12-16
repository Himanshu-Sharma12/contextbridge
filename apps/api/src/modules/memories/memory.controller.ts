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
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type AddMemoryProvenancePayload,
  AddMemoryProvenanceSchema,
  type AuthUser,
  type CreateMemoryPayload,
  CreateMemorySchema,
  type DeleteMemoryResultDto,
  type ListMemoriesQuery,
  ListMemoriesQuerySchema,
  type MemoryDetailDto,
  type MemorySummaryDto,
  type PaginationMeta,
  type RetrieveMemoriesPayload,
  RetrieveMemoriesSchema,
  type RetrieveMemoriesResultDto,
  type SubmitMemoryFeedbackPayload,
  SubmitMemoryFeedbackSchema,
  type TransitionMemoryStatusPayload,
  TransitionMemoryStatusSchema,
  type UpdateMemoryPayload,
  UpdateMemorySchema,
} from '@contextbridge/shared-types';
import {
  type AuthenticatedRequest,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { MemoryService } from './memory.service';

@ApiTags('memories')
@ApiBearerAuth()
@Controller('memories')
export class MemoryController {
  constructor(@Inject(MemoryService) private readonly memoryService: MemoryService) {}

  @Post()
  @ApiOperation({ summary: 'Create a structured global or project memory with provenance' })
  async createMemory(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(CreateMemorySchema)) body: CreateMemoryPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<MemoryDetailDto> {
    return this.memoryService.createMemory(user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Get()
  @ApiOperation({ summary: 'List and filter accessible global and project memories' })
  async listMemories(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(ListMemoriesQuerySchema)) query: ListMemoriesQuery,
  ): Promise<{ items: MemorySummaryDto[]; pagination: PaginationMeta }> {
    return this.memoryService.listMemories(user.id, query);
  }

  @Post('retrieve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Retrieve relevant active memories using hybrid keyword + pgvector search' })
  async retrieveMemories(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(RetrieveMemoriesSchema)) body: RetrieveMemoriesPayload,
  ): Promise<RetrieveMemoriesResultDto> {
    return this.memoryService.retrieveMemories(user.id, body);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get memory detail with sources, evidence, version history, and feedback' })
  async getMemory(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<MemoryDetailDto> {
    return this.memoryService.getMemory(id, user.id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update an active memory while preserving version history' })
  async updateMemory(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(UpdateMemorySchema)) body: UpdateMemoryPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<MemoryDetailDto> {
    return this.memoryService.updateMemory(id, user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Post(':id/sources')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Attach additional source and evidence provenance to a memory' })
  async addProvenance(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(AddMemoryProvenanceSchema)) body: AddMemoryProvenancePayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<MemoryDetailDto> {
    return this.memoryService.addProvenance(id, user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Post(':id/archive')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Archive a memory' })
  async archiveMemory(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<MemoryDetailDto> {
    return this.memoryService.transitionStatus(
      id,
      user.id,
      { targetStatus: 'archived', reason: 'Archived by user' },
      {
        ...(req.requestId ? { requestId: req.requestId } : {}),
        ...(req.ip ? { ipAddress: req.ip } : {}),
      },
    );
  }

  @Post(':id/restore')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Restore an archived or approved rejected memory to active status' })
  async restoreMemory(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<MemoryDetailDto> {
    return this.memoryService.transitionStatus(
      id,
      user.id,
      { targetStatus: 'active', reason: 'Restored by user' },
      {
        ...(req.requestId ? { requestId: req.requestId } : {}),
        ...(req.ip ? { ipAddress: req.ip } : {}),
      },
    );
  }

  @Post(':id/transition')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Perform an explicit validated lifecycle status transition' })
  async transitionStatus(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(TransitionMemoryStatusSchema))
    body: TransitionMemoryStatusPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<MemoryDetailDto> {
    return this.memoryService.transitionStatus(id, user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Post(':id/feedback')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Submit feedback (approve, reject, confirm, flag_stale, edit); requires editor+ for project memories (viewers are read-only)',
  })
  async submitFeedback(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(SubmitMemoryFeedbackSchema)) body: SubmitMemoryFeedbackPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<MemoryDetailDto> {
    return this.memoryService.submitFeedback(id, user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Delete(':id')
  @ApiOperation({
    summary: 'Soft-delete (editor+) or permanently delete (?permanent=true, owner) a memory',
  })
  async deleteMemory(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('permanent') permanent: string | undefined,
    @Req() req: AuthenticatedRequest,
  ): Promise<DeleteMemoryResultDto> {
    return this.memoryService.deleteMemory(id, user.id, permanent === 'true', {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }
}
