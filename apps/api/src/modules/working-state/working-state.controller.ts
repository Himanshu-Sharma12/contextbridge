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
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type AuthUser,
  type ConflictDto,
  type CreateWorkItemPayload,
  CreateWorkItemSchema,
  type CreateWorkingTaskPayload,
  CreateWorkingTaskSchema,
  type IngestWorkingStatePayload,
  IngestWorkingStateSchema,
  type LinkRepositoryPayload,
  LinkRepositorySchema,
  type RecordTestResultPayload,
  RecordTestResultSchema,
  type ReportFileChangesPayload,
  ReportFileChangesSchema,
  type RepositoryRefreshResultDto,
  type RepositoryStateDto,
  type ResolveConflictPayload,
  ResolveConflictSchema,
  type TaskDto,
  type TestResultDto,
  type TimelinePageDto,
  type TimelineQuery,
  TimelineQuerySchema,
  type UpdateWorkItemPayload,
  UpdateWorkItemSchema,
  type UpdateWorkingStatePayload,
  UpdateWorkingStateSchema,
  type UpdateWorkingTaskPayload,
  UpdateWorkingTaskSchema,
  type WorkItemDto,
  type WorkingStateViewDto,
} from '@contextbridge/shared-types';
import {
  type AuthenticatedRequest,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RATE_LIMITS, RateLimit } from '../../common/rate-limit/rate-limit.decorator';
import { RepositoryRefreshService } from './repository-refresh.service';
import { type IngestResult, WorkingStateService } from './working-state.service';

/** Every :param in these routes is a validated UUID. */
const UuidParam = (name: string) => Param(name, new ParseUUIDPipe());

const metaOf = (req: AuthenticatedRequest) => ({
  ...(req.requestId ? { requestId: req.requestId } : {}),
  ...(req.ip ? { ipAddress: req.ip } : {}),
});

@ApiTags('working-state')
@ApiBearerAuth()
@Controller('projects/:id/working-state')
export class WorkingStateController {
  constructor(
    @Inject(WorkingStateService) private readonly service: WorkingStateService,
    @Inject(RepositoryRefreshService) private readonly repository: RepositoryRefreshService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Current working state of a project (what is happening right now)' })
  getView(@CurrentUser() user: AuthUser, @UuidParam('id') id: string): Promise<WorkingStateViewDto> {
    return this.service.getView(id, user.id);
  }

  @Patch()
  @ApiOperation({ summary: 'Update phase, summary, next action or active task (optimistic concurrency)' })
  update(
    @CurrentUser() user: AuthUser,
    @UuidParam('id') id: string,
    @Body(new ZodValidationPipe(UpdateWorkingStateSchema)) body: UpdateWorkingStatePayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<WorkingStateViewDto> {
    return this.service.updateState(id, user.id, body, metaOf(req));
  }

  // ---- repository --------------------------------------------------------------------------

  @Put('repository')
  @ApiOperation({ summary: 'Link a repository folder (must be inside an authorized scan root)' })
  linkRepository(
    @CurrentUser() user: AuthUser,
    @UuidParam('id') id: string,
    @Body(new ZodValidationPipe(LinkRepositorySchema)) body: LinkRepositoryPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<RepositoryStateDto> {
    return this.repository.link(id, user.id, body.localPath, metaOf(req));
  }

  @Delete('repository')
  @ApiOperation({ summary: 'Unlink the repository (nothing on disk is touched)' })
  unlinkRepository(@CurrentUser() user: AuthUser, @UuidParam('id') id: string): Promise<RepositoryStateDto> {
    return this.repository.unlink(id, user.id);
  }

  @RateLimit(RATE_LIMITS.repositoryRefresh)
  @Post('repository/refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Re-read the linked repository with read-only git commands' })
  refreshRepository(@CurrentUser() user: AuthUser, @UuidParam('id') id: string): Promise<RepositoryRefreshResultDto> {
    return this.repository.refresh(id, user.id);
  }

  // ---- tasks -------------------------------------------------------------------------------

  @Post('tasks')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a task (optionally making it the active task)' })
  createTask(
    @CurrentUser() user: AuthUser,
    @UuidParam('id') id: string,
    @Body(new ZodValidationPipe(CreateWorkingTaskSchema)) body: CreateWorkingTaskPayload,
  ): Promise<TaskDto> {
    return this.service.createTask(id, user.id, body);
  }

  @Patch('tasks/:taskId')
  @ApiOperation({ summary: 'Change a task status (manual; recorded in the timeline)' })
  updateTask(
    @CurrentUser() user: AuthUser,
    @UuidParam('id') id: string,
    @UuidParam('taskId') taskId: string,
    @Body(new ZodValidationPipe(UpdateWorkingTaskSchema)) body: UpdateWorkingTaskPayload,
  ): Promise<TaskDto> {
    return this.service.updateTaskStatus(id, taskId, user.id, body);
  }

  // ---- items, tests, files -----------------------------------------------------------------

  @RateLimit(RATE_LIMITS.workingStateIngest)
  @Post('items')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Add a subtask, blocker, issue, note or decision (idempotent with ingestionKey)' })
  createItem(
    @CurrentUser() user: AuthUser,
    @UuidParam('id') id: string,
    @Body(new ZodValidationPipe(CreateWorkItemSchema)) body: CreateWorkItemPayload,
  ): Promise<{ item: WorkItemDto; duplicate: boolean }> {
    return this.service.createItem(id, user.id, body);
  }

  @Patch('items/:itemId')
  @ApiOperation({ summary: 'Update a work item (status, title, detail)' })
  updateItem(
    @CurrentUser() user: AuthUser,
    @UuidParam('id') id: string,
    @UuidParam('itemId') itemId: string,
    @Body(new ZodValidationPipe(UpdateWorkItemSchema)) body: UpdateWorkItemPayload,
  ): Promise<WorkItemDto> {
    return this.service.updateItem(id, itemId, user.id, body);
  }

  @RateLimit(RATE_LIMITS.workingStateIngest)
  @Post('test-results')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Record a REPORTED test/verification result (ContextBridge never runs tests)' })
  recordTest(
    @CurrentUser() user: AuthUser,
    @UuidParam('id') id: string,
    @Body(new ZodValidationPipe(RecordTestResultSchema)) body: RecordTestResultPayload,
  ): Promise<{ result: TestResultDto; duplicate: boolean }> {
    return this.service.recordTestResult(id, user.id, body);
  }

  @RateLimit(RATE_LIMITS.workingStateIngest)
  @Post('file-changes')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Report files an AI tool or person changed (feeds conflict detection)' })
  reportFiles(
    @CurrentUser() user: AuthUser,
    @UuidParam('id') id: string,
    @Body(new ZodValidationPipe(ReportFileChangesSchema)) body: ReportFileChangesPayload,
  ): Promise<{ recorded: number; duplicate: boolean; conflicts: ConflictDto[] }> {
    return this.service.reportFileChanges(id, user.id, body);
  }

  @RateLimit(RATE_LIMITS.workingStateIngest)
  @Post('ingest')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Idempotent bulk update from a tool: note, subtasks, tests and file changes' })
  ingest(
    @CurrentUser() user: AuthUser,
    @UuidParam('id') id: string,
    @Body(new ZodValidationPipe(IngestWorkingStateSchema)) body: IngestWorkingStatePayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<IngestResult> {
    return this.service.ingest(id, user.id, body, metaOf(req));
  }

  // ---- timeline & conflicts ----------------------------------------------------------------

  @Get('timeline')
  @ApiOperation({ summary: 'Unified task timeline: provider, model, task, files, decisions, tests, outcomes' })
  timeline(
    @CurrentUser() user: AuthUser,
    @UuidParam('id') id: string,
    @Query(new ZodValidationPipe(TimelineQuerySchema)) query: TimelineQuery,
  ): Promise<TimelinePageDto> {
    return this.service.listTimeline(id, user.id, query);
  }

  @Get('conflicts')
  @ApiOperation({ summary: 'File conflicts detected between AI tools (all statuses)' })
  conflicts(@CurrentUser() user: AuthUser, @UuidParam('id') id: string): Promise<ConflictDto[]> {
    return this.service.listConflicts(id, user.id);
  }

  @Patch('conflicts/:conflictId')
  @ApiOperation({ summary: 'Acknowledge, resolve or dismiss a conflict (a person decides; never automatic)' })
  setConflictStatus(
    @CurrentUser() user: AuthUser,
    @UuidParam('id') id: string,
    @UuidParam('conflictId') conflictId: string,
    @Body(new ZodValidationPipe(ResolveConflictSchema)) body: ResolveConflictPayload,
  ): Promise<ConflictDto> {
    return this.service.setConflictStatus(id, conflictId, user.id, body);
  }
}
