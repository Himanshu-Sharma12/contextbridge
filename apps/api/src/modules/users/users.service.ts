import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type {
  PrivacySettings,
  UpdateUserPreferences,
  UserPreferences,
} from '@contextbridge/shared-types';
import { AuditService } from '../../common/audit/audit.service';
import { DrizzleService } from '../../database/drizzle.service';
import { userPreferences } from '../../database/schema';
import type { AuthRequestMeta } from '../auth/auth.service';

@Injectable()
export class UsersService {
  constructor(
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
    @Inject(AuditService) private readonly auditService: AuditService,
  ) {}

  async getMyPreferences(userId: string): Promise<UserPreferences> {
    const existingRows = await this.drizzleService.db
      .select()
      .from(userPreferences)
      .where(eq(userPreferences.userId, userId))
      .limit(1);

    const existing = existingRows[0];
    if (!existing) {
      throw new NotFoundException({
        code: 'PREFERENCES_NOT_FOUND',
        message: 'User preferences record not found',
      });
    }

    return {
      defaultExplanationDepth: existing.defaultExplanationDepth as UserPreferences['defaultExplanationDepth'],
      theme: existing.theme as UserPreferences['theme'],
      privacySettings: existing.privacySettings,
    };
  }

  async updateMyPreferences(
    userId: string,
    input: UpdateUserPreferences,
    meta: AuthRequestMeta,
  ): Promise<UserPreferences> {
    const existingRows = await this.drizzleService.db
      .select()
      .from(userPreferences)
      .where(eq(userPreferences.userId, userId))
      .limit(1);

    const existing = existingRows[0];
    if (!existing) {
      throw new NotFoundException({
        code: 'PREFERENCES_NOT_FOUND',
        message: 'User preferences record not found',
      });
    }

    const mergedPrivacy: PrivacySettings = {
      allowWorkstyleObservation:
        input.privacySettings?.allowWorkstyleObservation ??
        existing.privacySettings.allowWorkstyleObservation,
      requireApprovalForMemoryPromotion:
        input.privacySettings?.requireApprovalForMemoryPromotion ??
        existing.privacySettings.requireApprovalForMemoryPromotion,
      redactDetectedSecretsOnImport:
        input.privacySettings?.redactDetectedSecretsOnImport ??
        existing.privacySettings.redactDetectedSecretsOnImport,
    };

    const [updated] = await this.drizzleService.db
      .update(userPreferences)
      .set({
        defaultExplanationDepth: input.defaultExplanationDepth ?? existing.defaultExplanationDepth,
        theme: input.theme ?? existing.theme,
        privacySettings: mergedPrivacy,
        updatedAt: new Date(),
      })
      .where(eq(userPreferences.userId, userId))
      .returning();

    if (!updated) {
      throw new NotFoundException({
        code: 'PREFERENCES_NOT_FOUND',
        message: 'User preferences record not found',
      });
    }

    await this.auditService.record({
      userId,
      action: 'user.preferences.update',
      resourceType: 'user_preferences',
      resourceId: updated.id,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    return {
      defaultExplanationDepth: updated.defaultExplanationDepth as UserPreferences['defaultExplanationDepth'],
      theme: updated.theme as UserPreferences['theme'],
      privacySettings: updated.privacySettings,
    };
  }
}
