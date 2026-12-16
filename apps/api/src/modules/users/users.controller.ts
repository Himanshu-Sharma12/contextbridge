import { Body, Controller, Get, Inject, Patch, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type AuthUser,
  type UpdateUserPreferences,
  UpdateUserPreferencesSchema,
  type UserPreferences,
} from '@contextbridge/shared-types';
import {
  type AuthenticatedRequest,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { UsersService } from './users.service';

@ApiTags('users')
@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(@Inject(UsersService) private readonly usersService: UsersService) {}

  @Get('me/preferences')
  @ApiOperation({ summary: 'Get authenticated user preferences' })
  async getMyPreferences(@CurrentUser() user: AuthUser): Promise<UserPreferences> {
    return this.usersService.getMyPreferences(user.id);
  }

  @Patch('me/preferences')
  @ApiOperation({ summary: 'Update authenticated user preferences' })
  async updateMyPreferences(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(UpdateUserPreferencesSchema)) body: UpdateUserPreferences,
    @Req() req: AuthenticatedRequest,
  ): Promise<UserPreferences> {
    return this.usersService.updateMyPreferences(user.id, body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }
}
