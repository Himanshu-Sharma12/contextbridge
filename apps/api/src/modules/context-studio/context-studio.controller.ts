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
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type AuthUser,
  type ContextPackageDto,
  type GenerateContextPackagePayload,
  GenerateContextPackageSchema,
  type UpdateContextPackagePayload,
  UpdateContextPackageSchema,
} from '@contextbridge/shared-types';
import {
  type AuthenticatedRequest,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { ContextStudioService } from './context-studio.service';

@ApiTags('context-studio')
@ApiBearerAuth()
@Controller('context-studio')
export class ContextStudioController {
  constructor(
    @Inject(ContextStudioService) private readonly contextStudioService: ContextStudioService,
  ) {}

  @Post('generate')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Assemble and score a personalized context package & platform instructions',
  })
  async generatePackage(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(GenerateContextPackageSchema)) body: GenerateContextPackagePayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<ContextPackageDto> {
    return this.contextStudioService.generatePackage(user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Get('packages')
  @ApiOperation({ summary: 'List generated context packages for a project' })
  async listPackages(
    @CurrentUser() user: AuthUser,
    @Query('projectId', ParseUUIDPipe) projectId: string,
  ): Promise<ContextPackageDto[]> {
    return this.contextStudioService.listPackages(projectId, user.id);
  }

  @Get('packages/:id')
  @ApiOperation({ summary: 'Get a generated context package with item provenance and score' })
  async getPackage(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ContextPackageDto> {
    return this.contextStudioService.getPackage(id, user.id);
  }

  @Patch('packages/:id')
  @ApiOperation({ summary: 'Review and edit compiled context or instructions before handoff' })
  async updatePackage(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(UpdateContextPackageSchema)) body: UpdateContextPackagePayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<ContextPackageDto> {
    return this.contextStudioService.updatePackage(id, user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }
}
