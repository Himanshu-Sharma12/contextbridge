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
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type AuthUser,
  type DispatchHandoffPayload,
  DispatchHandoffSchema,
  type DispatchHandoffResultDto,
  type HandoffPackageDto,
  type HandoffPlatformDto,
  type MarkHandoffDeliveredPayload,
  MarkHandoffDeliveredSchema,
  type PrepareHandoffPayload,
  PrepareHandoffSchema,
} from '@contextbridge/shared-types';
import {
  type AuthenticatedRequest,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RATE_LIMITS, RateLimit } from '../../common/rate-limit/rate-limit.decorator';
import { HANDOFF_PLATFORMS } from './handoff-platforms';
import { HandoffPackagesService } from './handoff-packages.service';

const metaOf = (req: AuthenticatedRequest) => ({
  ...(req.requestId ? { requestId: req.requestId } : {}),
  ...(req.ip ? { ipAddress: req.ip } : {}),
});

@ApiTags('handoff-packages')
@ApiBearerAuth()
@Controller()
export class HandoffPackagesController {
  constructor(@Inject(HandoffPackagesService) private readonly service: HandoffPackagesService) {}

  @Get('handoff-platforms')
  @ApiOperation({ summary: 'Destination AI platforms and what each one honestly supports' })
  platforms(): readonly HandoffPlatformDto[] {
    return HANDOFF_PLATFORMS;
  }

  @RateLimit(RATE_LIMITS.handoffPrepare)
  @Post('projects/:id/handoff-packages')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Prepare a versioned, provider-independent handoff (refreshes the repository first)' })
  prepare(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(PrepareHandoffSchema)) body: PrepareHandoffPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<HandoffPackageDto> {
    return this.service.prepare(id, user.id, body, metaOf(req));
  }

  @Get('projects/:id/handoff-packages')
  @ApiOperation({ summary: 'List handoff versions for a project, newest first' })
  list(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string): Promise<HandoffPackageDto[]> {
    return this.service.list(id, user.id);
  }

  @Get('handoff-packages/:packageId')
  @ApiOperation({ summary: 'Get one handoff version, including staleness against the current state' })
  get(@CurrentUser() user: AuthUser, @Param('packageId', ParseUUIDPipe) packageId: string): Promise<HandoffPackageDto> {
    return this.service.get(packageId, user.id);
  }

  @Post('handoff-packages/:packageId/delivered')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Record that YOU used the handoff (copied, downloaded, pasted). Not verified.' })
  delivered(
    @CurrentUser() user: AuthUser,
    @Param('packageId', ParseUUIDPipe) packageId: string,
    @Body(new ZodValidationPipe(MarkHandoffDeliveredSchema)) body: MarkHandoffDeliveredPayload,
  ): Promise<HandoffPackageDto> {
    return this.service.markDelivered(packageId, user.id, body);
  }

  @RateLimit(RATE_LIMITS.handoffCreate)
  @Post('handoff-packages/:packageId/dispatch')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Send the handoff to a model; hosted providers require explicit consent' })
  dispatch(
    @CurrentUser() user: AuthUser,
    @Param('packageId', ParseUUIDPipe) packageId: string,
    @Body(new ZodValidationPipe(DispatchHandoffSchema)) body: DispatchHandoffPayload,
    @Req() req: AuthenticatedRequest,
  ): Promise<DispatchHandoffResultDto> {
    return this.service.dispatch(packageId, user.id, body, metaOf(req));
  }
}
