import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Post, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import {
  type AuthSession,
  type AuthUser,
  type LoginPayload,
  LoginPayloadSchema,
  type RegisterPayload,
  RegisterPayloadSchema,
} from '@contextbridge/shared-types';
import {
  type AuthenticatedRequest,
  CurrentUser,
} from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { RATE_LIMITS, RateLimit } from '../../common/rate-limit/rate-limit.decorator';
import { clearAuthCookies, setAuthCookies } from '../../common/http/cookies';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { APP_ENV, type AppEnv } from '../../config/tokens';
import type { LogoutResult } from './auth-provider.interface';
import { AuthService } from './auth.service';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  @RateLimit(RATE_LIMITS.register)
  @Public()
  @Post('register')
  @ApiOperation({ summary: 'Register a new user account (dev-local auth mode)' })
  async register(
    @Body(new ZodValidationPipe(RegisterPayloadSchema)) body: RegisterPayload,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthSession> {
    const session = await this.authService.register(body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
    setAuthCookies(res, session.accessToken, session.expiresInSeconds, this.env.NODE_ENV === 'production');
    return session;
  }

  @RateLimit(RATE_LIMITS.loginPerAccount, RATE_LIMITS.loginPerIp)
  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Authenticate and receive an access token' })
  async login(
    @Body(new ZodValidationPipe(LoginPayloadSchema)) body: LoginPayload,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthSession> {
    const session = await this.authService.login(body, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
    setAuthCookies(res, session.accessToken, session.expiresInSeconds, this.env.NODE_ENV === 'production');
    return session;
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'End session (clears HttpOnly cookies; client discards any Bearer token)' })
  async logout(
    @CurrentUser() user: AuthUser,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LogoutResult> {
    clearAuthCookies(res, this.env.NODE_ENV === 'production');
    return this.authService.logout(user.id, {
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    });
  }

  @Get('me')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Return current authenticated user profile' })
  getMe(@CurrentUser() user: AuthUser): AuthUser {
    return user;
  }
}
