import {
  Controller,
  Get,
  Inject,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type AuthUser,
  type GlobalSearchQuery,
  GlobalSearchQuerySchema,
  type GlobalSearchResultDto,
} from '@contextbridge/shared-types';
import {
  type AuthenticatedRequest,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { GlobalSearchService } from './global-search.service';

@ApiTags('search')
@ApiBearerAuth()
@Controller('search')
export class GlobalSearchController {
  constructor(
    @Inject(GlobalSearchService)
    private readonly globalSearchService: GlobalSearchService,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      'Global search across memories, projects, and documents for the authenticated user',
  })
  async search(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(GlobalSearchQuerySchema))
    query: GlobalSearchQuery,
    @Req() req: AuthenticatedRequest,
  ): Promise<GlobalSearchResultDto> {
    return this.globalSearchService.search(user.id, query);
  }
}
