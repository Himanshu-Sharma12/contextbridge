import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  type AddNodeBlockerPayload,
  AddNodeBlockerSchema,
  type AuthUser,
  type CreateWorkflowTaskPayload,
  CreateWorkflowTaskSchema,
  type ExportPreviewPayload,
  ExportPreviewSchema,
  type ExportWritePayload,
  ExportWriteSchema,
  type PreviewWorkflowPayload,
  PreviewWorkflowSchema,
  type SaveWorkflowVersionPayload,
  SaveWorkflowVersionSchema,
  type SetNodeDependenciesPayload,
  SetNodeDependenciesSchema,
  type UpdateWorkflowNodePayload,
  UpdateWorkflowNodeSchema,
  type WorkflowDiffDto,
  type WorkflowDiffQuery,
  WorkflowDiffQuerySchema,
  type WorkflowExportFileName,
  WorkflowExportFileNameSchema,
  type WorkflowExportPreviewDto,
  type WorkflowExportWriteResultDto,
  type WorkflowGraphDto,
  type WorkflowNodeDetailDto,
  type WorkflowNodeDto,
  type WorkflowPreviewDto,
  type WorkflowVersionDto,
  type WorkflowVersionSummaryDto,
} from '@contextbridge/shared-types';
import { type AuthenticatedRequest, CurrentUser } from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RATE_LIMITS, RateLimit } from '../../common/rate-limit/rate-limit.decorator';
import { WorkflowExportService } from './workflow-export.service';
import { WorkflowService } from './workflow.service';

const metaOf = (req: AuthenticatedRequest) => ({
  ...(req.requestId ? { requestId: req.requestId } : {}),
  ...(req.ip ? { ipAddress: req.ip } : {}),
});

/** Node keys contain ':' and '/', so clients send them URL-encoded in a single path segment. */
const NodeKey = () => Param('key', new ZodValidationPipe(z.string().trim().min(3).max(200)));

@ApiTags('workflow')
@ApiBearerAuth()
@Controller('projects/:id/workflow')
export class WorkflowController {
  constructor(
    @Inject(WorkflowService) private readonly service: WorkflowService,
    @Inject(WorkflowExportService) private readonly exporter: WorkflowExportService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'The live project workflow, recomputed from current evidence (never writes)' })
  live(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string): Promise<WorkflowGraphDto> {
    return this.service.getLive(id, user.id);
  }

  @RateLimit(RATE_LIMITS.workflowPreview)
  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Refresh repository state, build a candidate workflow and diff it against the latest saved version' })
  preview(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(PreviewWorkflowSchema)) body: PreviewWorkflowPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<WorkflowPreviewDto> {
    return this.service.preview(id, user.id, body, metaOf(req));
  }

  @Post('versions')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Save the reviewed candidate as a new immutable version (refused if the data moved on)' })
  save(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(SaveWorkflowVersionSchema)) body: SaveWorkflowVersionPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<WorkflowVersionDto> {
    return this.service.saveVersion(id, user.id, body, metaOf(req));
  }

  @Get('versions')
  @ApiOperation({ summary: 'Saved workflow versions, newest first' })
  versions(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string): Promise<WorkflowVersionSummaryDto[]> {
    return this.service.listVersions(id, user.id);
  }

  @Get('versions/:version')
  @ApiOperation({ summary: 'One saved workflow version with its full graph' })
  version(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('version', ParseIntPipe) version: number): Promise<WorkflowVersionDto> {
    return this.service.getVersion(id, user.id, version);
  }

  @Get('diff')
  @ApiOperation({ summary: 'Compare two saved versions, or a saved version with the live workflow' })
  diff(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodValidationPipe(WorkflowDiffQuerySchema)) query: WorkflowDiffQuery,
  ): Promise<WorkflowDiffDto> {
    return this.service.diff(id, user.id, query.from, query.to);
  }

  @Post('tasks')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Add a task to the workflow (stored in the Step 4 working state)' })
  createTask(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(CreateWorkflowTaskSchema)) body: CreateWorkflowTaskPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<WorkflowNodeDto> {
    return this.service.createTask(id, user.id, body, metaOf(req));
  }

  @Get('nodes/:key')
  @ApiOperation({ summary: 'Details of one node: evidence, dependencies, history, instructions and suggested actions' })
  node(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @NodeKey() key: string): Promise<WorkflowNodeDetailDto> {
    return this.service.getNodeDetail(id, user.id, key);
  }

  @Patch('nodes/:key')
  @ApiOperation({ summary: 'Update a node: manual status, note, or (for user tasks) title/objective' })
  updateNode(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @NodeKey() key: string,
    @Body(new ZodValidationPipe(UpdateWorkflowNodeSchema)) body: UpdateWorkflowNodePayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<WorkflowNodeDto> {
    return this.service.updateNode(id, user.id, key, body, metaOf(req));
  }

  @Put('nodes/:key/dependencies')
  @ApiOperation({ summary: 'Set the dependencies of a node (cycles are rejected)' })
  setDependencies(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @NodeKey() key: string,
    @Body(new ZodValidationPipe(SetNodeDependenciesSchema)) body: SetNodeDependenciesPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<WorkflowNodeDto> {
    return this.service.setDependencies(id, user.id, key, body, metaOf(req));
  }

  @Post('nodes/:key/blockers')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Record a blocker on a task' })
  addBlocker(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @NodeKey() key: string,
    @Body(new ZodValidationPipe(AddNodeBlockerSchema)) body: AddNodeBlockerPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<WorkflowNodeDto> {
    return this.service.addBlocker(id, user.id, key, body, metaOf(req));
  }

  // ---- export -----------------------------------------------------------------------------

  @RateLimit(RATE_LIMITS.workflowExport)
  @Post('export/preview')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Render the report files and show what writing them would create or overwrite (writes nothing)' })
  exportPreview(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(ExportPreviewSchema)) body: ExportPreviewPayload,
  ): Promise<WorkflowExportPreviewDto> {
    return this.exporter.preview(id, user.id, body);
  }

  @RateLimit(RATE_LIMITS.workflowExport)
  @Post('export')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Write confirmed reports into <repository>/contextbridge/ (explicit confirmation; never overwrites silently)' })
  exportWrite(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(ExportWriteSchema)) body: ExportWritePayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<WorkflowExportWriteResultDto> {
    return this.exporter.write(id, user.id, body, metaOf(req));
  }

  @Get('export/files/:name')
  @ApiOperation({ summary: 'Render one report for download (does not touch the repository)' })
  exportFile(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('name', new ZodValidationPipe(WorkflowExportFileNameSchema)) name: WorkflowExportFileName,
    @Query('version') version?: string,
  ) {
    const parsed = version ? Number(version) : undefined;
    return this.exporter.download(id, user.id, name, Number.isInteger(parsed) && (parsed as number) > 0 ? parsed : undefined);
  }
}
