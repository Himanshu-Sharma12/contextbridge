import { Inject, Injectable } from '@nestjs/common';
import type {
  AuthSession,
  LoginPayload,
  RegisterPayload,
} from '@contextbridge/shared-types';
import { AuditService } from '../../common/audit/audit.service';
import {
  AUTH_PROVIDER,
  type AuthProviderAdapter,
  type LogoutResult,
} from './auth-provider.interface';

export interface AuthRequestMeta {
  requestId?: string;
  ipAddress?: string;
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(AUTH_PROVIDER) private readonly authProvider: AuthProviderAdapter,
    @Inject(AuditService) private readonly auditService: AuditService,
  ) {}

  async register(input: RegisterPayload, meta: AuthRequestMeta): Promise<AuthSession> {
    try {
      const session = await this.authProvider.register(input);
      await this.auditService.record({
        userId: session.user.id,
        action: 'auth.register',
        resourceType: 'user',
        resourceId: session.user.id,
        outcome: 'success',
        requestId: meta.requestId ?? null,
        ipAddress: meta.ipAddress ?? null,
      });
      return session;
    } catch (err) {
      await this.auditService.record({
        action: 'auth.register',
        resourceType: 'user',
        outcome: 'failure',
        requestId: meta.requestId ?? null,
        ipAddress: meta.ipAddress ?? null,
        metadata: { reason: err instanceof Error ? err.name : 'RegisterFailed' },
      });
      throw err;
    }
  }

  async login(input: LoginPayload, meta: AuthRequestMeta): Promise<AuthSession> {
    try {
      const session = await this.authProvider.login(input);
      await this.auditService.record({
        userId: session.user.id,
        action: 'auth.login',
        resourceType: 'user',
        resourceId: session.user.id,
        outcome: 'success',
        requestId: meta.requestId ?? null,
        ipAddress: meta.ipAddress ?? null,
      });
      return session;
    } catch (err) {
      await this.auditService.record({
        action: 'auth.login',
        resourceType: 'user',
        outcome: 'failure',
        requestId: meta.requestId ?? null,
        ipAddress: meta.ipAddress ?? null,
        metadata: { reason: err instanceof Error ? err.name : 'LoginFailed' },
      });
      throw err;
    }
  }

  async logout(userId: string, meta: AuthRequestMeta): Promise<LogoutResult> {
    const result = await this.authProvider.logout(userId);
    await this.auditService.record({
      userId,
      action: 'auth.logout',
      resourceType: 'user',
      resourceId: userId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: { mode: result.mode },
    });
    return result;
  }
}
