import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import type {
  CreateUserGoalPayload,
  ExtractProfileObservationsPayload,
  PersonalIdentityProfileDto,
  PersonalIntelligenceSnapshotDto,
  ReviewObservationPayload,
  UpdateUserGoalPayload,
  UpsertPersonalProfilePayload,
  UserGoalDto,
  WorkstyleObservationDto,
  WorkstyleProfileDto,
} from '@contextbridge/shared-types';
import { AuditService } from '../../common/audit/audit.service';
import { DrizzleService } from '../../database/drizzle.service';
import {
  personalIdentityProfiles,
  userGoals,
  userProfiles,
  workstyleObservations,
  workstyleProfiles,
} from '../../database/schema';
import type { AuthRequestMeta } from '../auth/auth.service';
import { SecretScannerService } from '../documents/security/secret-scanner.service';
import { ProjectAccessService } from '../projects/project-access.service';

@Injectable()
export class PersonalIntelligenceService {
  constructor(
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
    @Inject(ProjectAccessService) private readonly projectAccess: ProjectAccessService,
    @Inject(SecretScannerService) private readonly secretScanner: SecretScannerService,
    @Inject(AuditService) private readonly auditService: AuditService,
  ) {}

  async getSnapshot(userId: string): Promise<PersonalIntelligenceSnapshotDto> {
    const [profileRow, identityRows, workstyleRows, obsRows, goalRows] = await Promise.all([
      this.drizzleService.db
        .select()
        .from(userProfiles)
        .where(eq(userProfiles.userId, userId))
        .limit(1),
      this.drizzleService.db
        .select()
        .from(personalIdentityProfiles)
        .where(eq(personalIdentityProfiles.userId, userId))
        .limit(1),
      this.drizzleService.db
        .select()
        .from(workstyleProfiles)
        .where(eq(workstyleProfiles.userId, userId))
        .limit(1),
      this.drizzleService.db
        .select()
        .from(workstyleObservations)
        .where(eq(workstyleObservations.userId, userId))
        .orderBy(desc(workstyleObservations.createdAt)),
      this.drizzleService.db
        .select()
        .from(userGoals)
        .where(eq(userGoals.userId, userId))
        .orderBy(desc(userGoals.updatedAt)),
    ]);

    let identityRow = identityRows[0];
    if (!identityRow) {
      const inserted = await this.drizzleService.db
        .insert(personalIdentityProfiles)
        .values({ userId })
        .onConflictDoNothing()
        .returning();
      identityRow =
        inserted[0] ??
        (
          await this.drizzleService.db
            .select()
            .from(personalIdentityProfiles)
            .where(eq(personalIdentityProfiles.userId, userId))
            .limit(1)
        )[0]!;
    }

    let workstyleRow = workstyleRows[0];
    if (!workstyleRow) {
      const inserted = await this.drizzleService.db
        .insert(workstyleProfiles)
        .values({ userId })
        .onConflictDoNothing()
        .returning();
      workstyleRow =
        inserted[0] ??
        (
          await this.drizzleService.db
            .select()
            .from(workstyleProfiles)
            .where(eq(workstyleProfiles.userId, userId))
            .limit(1)
        )[0]!;
    }

    const identity: PersonalIdentityProfileDto = {
      id: identityRow.id,
      userId: identityRow.userId,
      displayName: profileRow[0]?.displayName ?? null,
      roleTitle: profileRow[0]?.roleTitle ?? null,
      summary: identityRow.summary,
      primaryLanguages: identityRow.primaryLanguages,
      preferredStack: identityRow.preferredStack,
      tools: identityRow.tools,
      confirmedInstructions: identityRow.confirmedInstructions,
      updatedAt: identityRow.updatedAt.toISOString(),
    };

    const workstyle: WorkstyleProfileDto = {
      id: workstyleRow.id,
      userId: workstyleRow.userId,
      codingStyle: workstyleRow.codingStyle,
      communicationStyle: workstyleRow.communicationStyle,
      reviewPreferences: workstyleRow.reviewPreferences,
      updatedAt: workstyleRow.updatedAt.toISOString(),
    };

    return {
      identity,
      workstyle,
      observations: obsRows.map((o) => this.toObservationDto(o)),
      goals: goalRows.map((g) => this.toGoalDto(g)),
    };
  }

  async upsertProfile(
    userId: string,
    input: UpsertPersonalProfilePayload,
    meta: AuthRequestMeta,
  ): Promise<PersonalIntelligenceSnapshotDto> {
    // Ensure baseline rows exist
    await this.getSnapshot(userId);
    const now = new Date();

    await this.drizzleService.db.transaction(async (tx) => {
      if (input.displayName !== undefined || input.roleTitle !== undefined) {
        await tx
          .insert(userProfiles)
          .values({
            userId,
            displayName: input.displayName ?? null,
            roleTitle: input.roleTitle ?? null,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [userProfiles.userId],
            set: {
              ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
              ...(input.roleTitle !== undefined ? { roleTitle: input.roleTitle } : {}),
              updatedAt: now,
            },
          });
      }

      if (
        input.summary !== undefined ||
        input.primaryLanguages !== undefined ||
        input.preferredStack !== undefined ||
        input.tools !== undefined ||
        input.confirmedInstructions !== undefined
      ) {
        await tx
          .update(personalIdentityProfiles)
          .set({
            ...(input.summary !== undefined ? { summary: input.summary } : {}),
            ...(input.primaryLanguages !== undefined
              ? { primaryLanguages: input.primaryLanguages }
              : {}),
            ...(input.preferredStack !== undefined
              ? { preferredStack: input.preferredStack }
              : {}),
            ...(input.tools !== undefined ? { tools: input.tools } : {}),
            ...(input.confirmedInstructions !== undefined
              ? { confirmedInstructions: input.confirmedInstructions }
              : {}),
            updatedAt: now,
          })
          .where(eq(personalIdentityProfiles.userId, userId));
      }

      if (
        input.codingStyle !== undefined ||
        input.communicationStyle !== undefined ||
        input.reviewPreferences !== undefined
      ) {
        await tx
          .update(workstyleProfiles)
          .set({
            ...(input.codingStyle !== undefined ? { codingStyle: input.codingStyle } : {}),
            ...(input.communicationStyle !== undefined
              ? { communicationStyle: input.communicationStyle }
              : {}),
            ...(input.reviewPreferences !== undefined
              ? { reviewPreferences: input.reviewPreferences }
              : {}),
            updatedAt: now,
          })
          .where(eq(workstyleProfiles.userId, userId));
      }
    });

    await this.auditService.record({
      userId,
      action: 'personal_intelligence.profile.update',
      resourceType: 'personal_profile',
      resourceId: userId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    return this.getSnapshot(userId);
  }

  async extractObservations(
    userId: string,
    input: ExtractProfileObservationsPayload,
    meta: AuthRequestMeta,
  ): Promise<WorkstyleObservationDto[]> {
    const sanitized = this.secretScanner.scanAndRedact(input.text).sanitizedText;
    const lines = sanitized
      .split(/\r?\n/)
      .map((l) => l.replace(/^[-*•\d.)\s]+/, '').trim())
      .filter((l) => l.length >= 10);

    const candidates: Array<{ signalType: string; observation: string; confidence: number }> = [];
    const seen = new Set<string>();

    for (const line of lines) {
      if (candidates.length >= 6) break;
      const lower = line.toLowerCase();
      let signalType: string | null = null;
      if (/\b(prefer|always|never|avoid|must|style|convention|concise|brief|detailed)\b/.test(lower)) {
        signalType = 'preference';
      } else if (/\b(typescript|python|react|nest|postgres|drizzle|tailwind|docker|vim|vscode)\b/.test(lower)) {
        signalType = 'tooling';
      } else if (/\b(test|tdd|review|lint|typecheck|security)\b/.test(lower)) {
        signalType = 'workflow';
      }

      if (!signalType) continue;
      const key = line.toLowerCase().slice(0, 80);
      if (seen.has(key)) continue;
      seen.add(key);

      candidates.push({
        signalType,
        observation: line.slice(0, 480),
        confidence: 0.68,
      });
    }

    if (candidates.length === 0) {
      return [];
    }

    const inserted = await this.drizzleService.db
      .insert(workstyleObservations)
      .values(
        candidates.map((c) => ({
          userId,
          signalType: c.signalType,
          observation: c.observation,
          sourceRef: input.sourceRef ?? 'manual_import',
          status: 'pending_review',
          confidence: c.confidence,
        })),
      )
      .returning();

    await this.auditService.record({
      userId,
      action: 'personal_intelligence.observations.extract',
      resourceType: 'workstyle_observation',
      resourceId: userId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: { count: inserted.length },
    });

    return inserted.map((o) => this.toObservationDto(o));
  }

  async reviewObservation(
    observationId: string,
    userId: string,
    input: ReviewObservationPayload,
    meta: AuthRequestMeta,
  ): Promise<PersonalIntelligenceSnapshotDto> {
    const rows = await this.drizzleService.db
      .select()
      .from(workstyleObservations)
      .where(and(eq(workstyleObservations.id, observationId), eq(workstyleObservations.userId, userId)))
      .limit(1);

    const existing = rows[0];
    if (!existing) {
      throw new NotFoundException({
        code: 'OBSERVATION_NOT_FOUND',
        message: 'Workstyle observation not found',
      });
    }

    await this.getSnapshot(userId);
    const now = new Date();
    const nextText =
      input.action === 'edit' && input.editedObservation
        ? input.editedObservation
        : existing.observation;
    const nextStatus = input.action === 'reject' ? 'rejected' : 'approved';

    await this.drizzleService.db.transaction(async (tx) => {
      await tx
        .update(workstyleObservations)
        .set({
          observation: nextText,
          status: nextStatus,
          ...(nextStatus === 'approved' ? { classification: 'confirmed_preference' } : {}),
          updatedAt: now,
        })
        .where(eq(workstyleObservations.id, observationId));

      if (nextStatus === 'approved' && input.addAsInstruction) {
        const [identity] = await tx
          .select()
          .from(personalIdentityProfiles)
          .where(eq(personalIdentityProfiles.userId, userId))
          .limit(1);
        const currentInstructions = identity?.confirmedInstructions ?? [];
        if (!currentInstructions.includes(nextText)) {
          await tx
            .update(personalIdentityProfiles)
            .set({
              confirmedInstructions: [...currentInstructions, nextText].slice(0, 30),
              updatedAt: now,
            })
            .where(eq(personalIdentityProfiles.userId, userId));
        }
      }
    });

    await this.auditService.record({
      userId,
      action: `personal_intelligence.observation.${input.action}`,
      resourceType: 'workstyle_observation',
      resourceId: observationId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    return this.getSnapshot(userId);
  }

  async createGoal(
    userId: string,
    input: CreateUserGoalPayload,
    meta: AuthRequestMeta,
  ): Promise<UserGoalDto> {
    if (input.projectId) {
      await this.projectAccess.assertAccess(input.projectId, userId, 'viewer');
    }

    const [created] = await this.drizzleService.db
      .insert(userGoals)
      .values({
        userId,
        projectId: input.projectId ?? null,
        title: input.title,
        description: input.description ?? null,
        status: 'active',
        targetDate: input.targetDate ? new Date(input.targetDate) : null,
      })
      .returning();

    await this.auditService.record({
      userId,
      projectId: input.projectId ?? null,
      action: 'personal_intelligence.goal.create',
      resourceType: 'user_goal',
      resourceId: created!.id,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    return this.toGoalDto(created!);
  }

  async updateGoal(
    goalId: string,
    userId: string,
    input: UpdateUserGoalPayload,
    meta: AuthRequestMeta,
  ): Promise<UserGoalDto> {
    const [updated] = await this.drizzleService.db
      .update(userGoals)
      .set({
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(userGoals.id, goalId), eq(userGoals.userId, userId)))
      .returning();

    if (!updated) {
      throw new NotFoundException({ code: 'GOAL_NOT_FOUND', message: 'Goal not found' });
    }

    await this.auditService.record({
      userId,
      action: 'personal_intelligence.goal.update',
      resourceType: 'user_goal',
      resourceId: goalId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    return this.toGoalDto(updated);
  }

  async deleteGoal(goalId: string, userId: string, meta: AuthRequestMeta): Promise<{ deleted: true }> {
    const deleted = await this.drizzleService.db
      .delete(userGoals)
      .where(and(eq(userGoals.id, goalId), eq(userGoals.userId, userId)))
      .returning({ id: userGoals.id });

    if (deleted.length === 0) {
      throw new NotFoundException({ code: 'GOAL_NOT_FOUND', message: 'Goal not found' });
    }

    await this.auditService.record({
      userId,
      action: 'personal_intelligence.goal.delete',
      resourceType: 'user_goal',
      resourceId: goalId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    return { deleted: true };
  }

  private toObservationDto(row: typeof workstyleObservations.$inferSelect): WorkstyleObservationDto {
    return {
      id: row.id,
      userId: row.userId,
      signalType: row.signalType,
      observation: row.observation,
      sourceRef: row.sourceRef,
      status: row.status as WorkstyleObservationDto['status'],
      classification: row.classification as WorkstyleObservationDto['classification'],
      occurrenceCount: row.occurrenceCount,
      confidence: row.confidence,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private toGoalDto(row: typeof userGoals.$inferSelect): UserGoalDto {
    return {
      id: row.id,
      userId: row.userId,
      projectId: row.projectId,
      title: row.title,
      description: row.description,
      status: row.status as UserGoalDto['status'],
      targetDate: row.targetDate ? row.targetDate.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
