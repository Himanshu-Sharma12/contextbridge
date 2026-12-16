import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  AUTH_PROVIDER,
  type AuthProviderAdapter,
} from '../../modules/auth/auth-provider.interface';
import type { AuthenticatedRequest } from '../decorators/current-user.decorator';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import {
  ACCESS_TOKEN_COOKIE,
  CSRF_TOKEN_COOKIE,
  parseCookies,
  verifyDoubleSubmitCsrf,
} from '../http/cookies';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AUTH_PROVIDER) private readonly authProvider: AuthProviderAdapter,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      return true;
    }

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const authHeader = req.header('authorization');

    if (authHeader) {
      const [scheme, token] = authHeader.split(' ');
      if (scheme !== 'Bearer' || !token) {
        throw new UnauthorizedException({
          code: 'UNAUTHORIZED',
          message: 'Invalid authorization header format',
        });
      }
      req.user = await this.authProvider.verifyAccessToken(token);
      return true;
    }

    const cookies = parseCookies(req);
    const cookieToken = cookies[ACCESS_TOKEN_COOKIE];
    if (!cookieToken) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        message: 'Authentication required',
      });
    }

    if (MUTATING_METHODS.has(req.method.toUpperCase())) {
      const csrfHeader = req.header('x-csrf-token');
      const csrfCookie = cookies[CSRF_TOKEN_COOKIE];
      if (!verifyDoubleSubmitCsrf(csrfCookie, csrfHeader)) {
        throw new ForbiddenException({
          code: 'CSRF_INVALID',
          message: 'Missing or invalid CSRF token',
        });
      }
    }

    req.user = await this.authProvider.verifyAccessToken(cookieToken);
    return true;
  }
}
