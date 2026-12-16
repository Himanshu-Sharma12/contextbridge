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
import { z } from 'zod';
import {
  type AddProjectMemberPayload,
  AddProjectMemberSchema,
  type AuthUser,
  type CreateProjectPayload,
  CreateProjectSchema,
  type PaginationMeta,
  type ProjectMemberDto,
  ProjectStatusSchema,
  type ProjectSummary,
  type TransferProjectOwnershipPayload,
  TransferProjectOwnershipSchema,
  type UpdateProjectMemberPayload,
  UpdateProjectMemberSchema,
  type UpdateProjectPayload,
  UpdateProjectSchema,
} from '@contextbridge/shared-types';
import {
  type AuthenticatedRequest,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { ProjectsService } from './projects.service';

const ListProjectsQuerySchema = z.object({
  status: ProjectStatusSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

type ListProjectsQuery = z.infer<typeof ListProjectsQuerySchema>;

@ApiTags('projects')
@ApiBearerAuth()
@Controller('projects')
export class ProjectsController {
  constructor(@Inject(ProjectsService) private readonly projectsService: ProjectsService) {}

  @Post()
  @ApiOperation({ summary: 'Create a project (caller becomes canonical owner)' })
  async createProject(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(CreateProjectSchema)) body: CreateProjectPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<ProjectSummary> {
    return this.projectsService.createProject(user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Get()
  @ApiOperation({ summary: 'List projects accessible to the authenticated user' })
  async listProjects(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(ListProjectsQuerySchema)) query: ListProjectsQuery,
  ): Promise<{ items: ProjectSummary[]; pagination: PaginationMeta }> {
    return this.projectsService.listProjects(user.id, {
      ...(query.status !== undefined ? { status: query.status } : {}),
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get project details (viewer+)' })
  async getProject(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ProjectSummary> {
    return this.projectsService.getProject(id, user.id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update project metadata/status (editor+)' })
  async updateProject(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(UpdateProjectSchema)) body: UpdateProjectPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<ProjectSummary> {
    return this.projectsService.updateProject(id, user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Get(':id/members')
  @ApiOperation({ summary: 'List project members (viewer+)' })
  async listMembers(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ProjectMemberDto[]> {
    return this.projectsService.listMembers(id, user.id);
  }

  @Post(':id/members')
  @ApiOperation({ summary: 'Add a project member as editor or viewer (owner only)' })
  async addMember(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(AddProjectMemberSchema)) body: AddProjectMemberPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<ProjectMemberDto> {
    return this.projectsService.addMember(id, user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Patch(':id/members/:memberUserId')
  @ApiOperation({ summary: 'Update a non-owner member role (owner only)' })
  async updateMemberRole(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('memberUserId', ParseUUIDPipe) memberUserId: string,
    @Body(new ZodValidationPipe(UpdateProjectMemberSchema)) body: UpdateProjectMemberPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<ProjectMemberDto> {
    return this.projectsService.updateMemberRole(id, user.id, memberUserId, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Delete(':id/members/:memberUserId')
  @ApiOperation({ summary: 'Remove a non-owner project member (owner only)' })
  async removeMember(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('memberUserId', ParseUUIDPipe) memberUserId: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<{ removed: true; userId: string }> {
    return this.projectsService.removeMember(id, user.id, memberUserId, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Post(':id/transfer-ownership')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Transfer project ownership atomically (owner only)' })
  async transferOwnership(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(TransferProjectOwnershipSchema))
    body: TransferProjectOwnershipPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<ProjectSummary> {
    return this.projectsService.transferOwnership(id, user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }
}
