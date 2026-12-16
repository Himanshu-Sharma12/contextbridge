import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import type { Logger } from 'pino';
import { APP_LOGGER } from '../../config/tokens';
import type { AuthenticatedRequest } from '../decorators/current-user.decorator';
import {
  GLOBAL_IP_LIMIT,
  GLOBAL_USER_LIMIT,
  RATE_LIMIT_POLICIES_KEY,
  type RateLimitPolicy,
} from './rate-limit.decorator';
import { RateLimiterService, RateLimitExceededException } from './rate-limiter.service';

/**
 * Registered AFTER AuthGuard so authenticated requests are limited per user, while public
 * endpoints (register, login, health) are limited per client IP (and per account for login).
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(RateLimiterService) private readonly limiter: RateLimiterService,
    @Inject(APP_LOGGER) private readonly logger: Logger,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    if (!this.limiter.enabled) return true;

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const res = context.switchToHttp().getResponse<Response>();
    const ip = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    const userId = req.user?.id;

    const policies =
      this.reflector.getAllAndOverride<RateLimitPolicy[] | undefined>(RATE_LIMIT_POLICIES_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];

    const checks: Array<{ policy: string; key: string; limit: number; windowMs: number }> = [];
    if (userId) {
      checks.push({
        policy: GLOBAL_USER_LIMIT.name,
        key: `${GLOBAL_USER_LIMIT.name}:${userId}`,
        limit: GLOBAL_USER_LIMIT.limit,
        windowMs: GLOBAL_USER_LIMIT.windowMs,
      });
    } else {
      checks.push({
        policy: GLOBAL_IP_LIMIT.name,
        key: `${GLOBAL_IP_LIMIT.name}:${ip}`,
        limit: GLOBAL_IP_LIMIT.limit,
        windowMs: GLOBAL_IP_LIMIT.windowMs,
      });
    }

    for (const policy of policies) {
      let key: string;
      if (policy.scope === 'user' && userId) {
        key = `${policy.name}:u:${userId}`;
      } else if (policy.scope === 'ip_email') {
        const body = req.body as { email?: unknown } | undefined;
        const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
        key = `${policy.name}:ip:${ip}:${email}`;
      } else {
        key = `${policy.name}:ip:${ip}`;
      }
      checks.push({ policy: policy.name, key, limit: policy.limit, windowMs: policy.windowMs });
    }

    let worst: { retryAfterSeconds: number; limit: number } | null = null;
    for (const check of checks) {
      const decision = this.limiter.consume(check.key, check.limit, check.windowMs);
      if (decision.justExceeded) {
        // Logged once per window per key; never logs credentials or the account e-mail.
        this.logger.warn({ policy: check.policy, scope: userId ? 'user' : 'ip' }, 'Rate limit exceeded');
      }
      if (!decision.allowed && (!worst || decision.retryAfterSeconds > worst.retryAfterSeconds)) {
        worst = { retryAfterSeconds: decision.retryAfterSeconds, limit: decision.limit };
      }
    }

    if (worst) {
      res.setHeader('Retry-After', String(worst.retryAfterSeconds));
      res.setHeader('RateLimit-Limit', String(worst.limit));
      res.setHeader('RateLimit-Remaining', '0');
      throw new RateLimitExceededException(worst.retryAfterSeconds);
    }
    return true;
  }
}
