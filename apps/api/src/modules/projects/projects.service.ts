import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type {
  AddProjectMemberPayload,
  CreateProjectPayload,
  PaginationMeta,
  ProjectMemberDto,
  ProjectRole,
  ProjectStatus,
  ProjectSummary,
  TransferProjectOwnershipPayload,
  UpdateProjectMemberPayload,
  UpdateProjectPayload,
} from '@contextbridge/shared-types';
import { AuditService } from '../../common/audit/audit.service';
import { DrizzleService } from '../../database/drizzle.service';
import { projectMembers, projects, userProfiles, users } from '../../database/schema';
import type { AuthRequestMeta } from '../auth/auth.service';
import { ProjectAccessService } from './project-access.service';

@Injectable()
export class ProjectsService {
  constructor(
    @Inject(DrizzleService) private readonly drizzleService: DrizzleService,
    @Inject(ProjectAccessService) private readonly projectAccess: ProjectAccessService,
    @Inject(AuditService) private readonly auditService: AuditService,
  ) {}

  async createProject(
    userId: string,
    input: CreateProjectPayload,
    meta: AuthRequestMeta,
  ): Promise<ProjectSummary> {
    const slug = input.slug ?? this.slugify(input.name);

    try {
      const created = await this.drizzleService.db.transaction(async (tx) => {
        const existing = await tx
          .select({ id: projects.id })
          .from(projects)
          .where(
            and(
              eq(projects.userId, userId),
              eq(projects.slug, slug),
              isNull(projects.deletedAt),
            ),
          )
          .limit(1);

        if (existing.length > 0) {
          throw new ConflictException({
            code: 'PROJECT_SLUG_EXISTS',
            message: 'A project with this slug already exists',
          });
        }

        const [project] = await tx
          .insert(projects)
          .values({
            userId,
            name: input.name.trim(),
            slug,
            description: input.description?.trim() ?? null,
            status: 'active',
          })
          .returning();

        if (!project) {
          throw new Error('Failed to create project');
        }

        await tx.insert(projectMembers).values({
          projectId: project.id,
          userId,
          role: 'owner',
        });

        return project;
      });

      await this.auditService.record({
        userId,
        projectId: created.id,
        action: 'project.create',
        resourceType: 'project',
        resourceId: created.id,
        outcome: 'success',
        requestId: meta.requestId ?? null,
        ipAddress: meta.ipAddress ?? null,
        metadata: { slug: created.slug },
      });

      return this.toProjectSummary(created, 'owner');
    } catch (err) {
      if (err instanceof ConflictException) {
        throw err;
      }
      if (this.isUniqueViolation(err)) {
        throw new ConflictException({
          code: 'PROJECT_SLUG_EXISTS',
          message: 'A project with this slug already exists',
        });
      }
      throw err;
    }
  }

  async listProjects(
    userId: string,
    query: { status?: ProjectStatus; page: number; pageSize: number },
  ): Promise<{ items: ProjectSummary[]; pagination: PaginationMeta }> {
    const conditions = [eq(projectMembers.userId, userId), isNull(projects.deletedAt)];
    if (query.status) {
      conditions.push(eq(projects.status, query.status));
    }

    const whereClause = and(...conditions);

    const countRows = await this.drizzleService.db
      .select({ count: sql<number>`count(*)::int` })
      .from(projectMembers)
      .innerJoin(projects, eq(projectMembers.projectId, projects.id))
      .where(whereClause);

    const totalItems = countRows[0]?.count ?? 0;
    const offset = (query.page - 1) * query.pageSize;

    const rows = await this.drizzleService.db
      .select({
        project: projects,
        role: projectMembers.role,
      })
      .from(projectMembers)
      .innerJoin(projects, eq(projectMembers.projectId, projects.id))
      .where(whereClause)
      .orderBy(desc(projects.updatedAt), desc(projects.createdAt))
      .limit(query.pageSize)
      .offset(offset);

    return {
      items: rows.map((r) => this.toProjectSummary(r.project, r.role as ProjectRole)),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
        totalPages: totalItems === 0 ? 0 : Math.ceil(totalItems / query.pageSize),
      },
    };
  }

  async getProject(projectId: string, userId: string): Promise<ProjectSummary> {
    const { project, role } = await this.projectAccess.assertAccess(projectId, userId, 'viewer');
    return this.toProjectSummary(project, role);
  }

  async updateProject(
    projectId: string,
    userId: string,
    input: UpdateProjectPayload,
    meta: AuthRequestMeta,
  ): Promise<ProjectSummary> {
    const { project, role } = await this.projectAccess.assertAccess(projectId, userId, 'editor');

    if (project.status === 'archived' && input.status !== 'active') {
      throw new ConflictException({
        code: 'PROJECT_ARCHIVED',
        message: 'Archived projects are read-only; restore status to active before editing',
      });
    }

    const [updated] = await this.drizzleService.db
      .update(projects)
      .set({
        name: input.name !== undefined ? input.name.trim() : project.name,
        description:
          input.description !== undefined
            ? input.description?.trim() ?? null
            : project.description,
        status: input.status ?? project.status,
        updatedAt: new Date(),
      })
      .where(eq(projects.id, projectId))
      .returning();

    if (!updated) {
      throw new NotFoundException({
        code: 'PROJECT_NOT_FOUND',
        message: 'Project not found',
      });
    }

    await this.auditService.record({
      userId,
      projectId,
      action: 'project.update',
      resourceType: 'project',
      resourceId: projectId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    return this.toProjectSummary(updated, role);
  }

  async listMembers(projectId: string, userId: string): Promise<ProjectMemberDto[]> {
    await this.projectAccess.assertAccess(projectId, userId, 'viewer');

    const rows = await this.drizzleService.db
      .select({
        member: projectMembers,
        email: users.email,
        displayName: userProfiles.displayName,
      })
      .from(projectMembers)
      .innerJoin(users, eq(projectMembers.userId, users.id))
      .leftJoin(userProfiles, eq(userProfiles.userId, users.id))
      .where(eq(projectMembers.projectId, projectId))
      .orderBy(projectMembers.createdAt);

    return rows.map((row) => ({
      id: row.member.id,
      projectId: row.member.projectId,
      userId: row.member.userId,
      email: row.email,
      displayName: row.displayName ?? null,
      role: row.member.role as ProjectRole,
      createdAt: row.member.createdAt.toISOString(),
      updatedAt: row.member.updatedAt.toISOString(),
    }));
  }

  async addMember(
    projectId: string,
    actorUserId: string,
    input: AddProjectMemberPayload,
    meta: AuthRequestMeta,
  ): Promise<ProjectMemberDto> {
    await this.projectAccess.assertAccess(projectId, actorUserId, 'owner');

    const targetRows = await this.drizzleService.db
      .select({
        id: users.id,
        email: users.email,
        status: users.status,
        displayName: userProfiles.displayName,
      })
      .from(users)
      .leftJoin(userProfiles, eq(userProfiles.userId, users.id))
      .where(
        input.userId
          ? eq(users.id, input.userId)
          : eq(users.email, input.email!.trim().toLowerCase()),
      )
      .limit(1);

    const targetUser = targetRows[0];
    if (!targetUser || targetUser.status !== 'active') {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        message: 'Target user not found',
      });
    }

    const existing = await this.drizzleService.db
      .select({ id: projectMembers.id })
      .from(projectMembers)
      .where(
        and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, targetUser.id)),
      )
      .limit(1);

    if (existing.length > 0) {
      throw new ConflictException({
        code: 'DUPLICATE_PROJECT_MEMBER',
        message: 'User is already a member of this project',
      });
    }

    let inserted: typeof projectMembers.$inferSelect | undefined;
    try {
      const rows = await this.drizzleService.db
        .insert(projectMembers)
        .values({
          projectId,
          userId: targetUser.id,
          role: input.role,
        })
        .returning();
      inserted = rows[0];
    } catch (err) {
      if (this.isUniqueViolation(err)) {
        throw new ConflictException({
          code: 'DUPLICATE_PROJECT_MEMBER',
          message: 'User is already a member of this project',
        });
      }
      throw err;
    }

    if (!inserted) {
      throw new Error('Failed to add project member');
    }

    await this.auditService.record({
      userId: actorUserId,
      projectId,
      action: 'project.member.add',
      resourceType: 'project_member',
      resourceId: inserted.id,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: { targetUserId: targetUser.id, role: input.role },
    });

    return {
      id: inserted.id,
      projectId: inserted.projectId,
      userId: inserted.userId,
      email: targetUser.email,
      displayName: targetUser.displayName ?? null,
      role: inserted.role as ProjectRole,
      createdAt: inserted.createdAt.toISOString(),
      updatedAt: inserted.updatedAt.toISOString(),
    };
  }

  async updateMemberRole(
    projectId: string,
    actorUserId: string,
    memberUserId: string,
    input: UpdateProjectMemberPayload,
    meta: AuthRequestMeta,
  ): Promise<ProjectMemberDto> {
    await this.projectAccess.assertAccess(projectId, actorUserId, 'owner');

    const existingRows = await this.drizzleService.db
      .select({
        member: projectMembers,
        email: users.email,
        displayName: userProfiles.displayName,
      })
      .from(projectMembers)
      .innerJoin(users, eq(projectMembers.userId, users.id))
      .leftJoin(userProfiles, eq(userProfiles.userId, users.id))
      .where(
        and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, memberUserId)),
      )
      .limit(1);

    const existing = existingRows[0];
    if (!existing) {
      throw new NotFoundException({
        code: 'PROJECT_MEMBER_NOT_FOUND',
        message: 'Project member not found',
      });
    }

    if (existing.member.role === 'owner') {
      throw new BadRequestException({
        code: 'CANNOT_MODIFY_OWNER_ROLE',
        message: 'Cannot change the owner role directly; use ownership transfer instead',
      });
    }

    const [updated] = await this.drizzleService.db
      .update(projectMembers)
      .set({ role: input.role, updatedAt: new Date() })
      .where(eq(projectMembers.id, existing.member.id))
      .returning();

    if (!updated) {
      throw new NotFoundException({
        code: 'PROJECT_MEMBER_NOT_FOUND',
        message: 'Project member not found',
      });
    }

    await this.auditService.record({
      userId: actorUserId,
      projectId,
      action: 'project.member.role_update',
      resourceType: 'project_member',
      resourceId: updated.id,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: { targetUserId: memberUserId, role: input.role },
    });

    return {
      id: updated.id,
      projectId: updated.projectId,
      userId: updated.userId,
      email: existing.email,
      displayName: existing.displayName ?? null,
      role: updated.role as ProjectRole,
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
    };
  }

  async removeMember(
    projectId: string,
    actorUserId: string,
    memberUserId: string,
    meta: AuthRequestMeta,
  ): Promise<{ removed: true; userId: string }> {
    await this.projectAccess.assertAccess(projectId, actorUserId, 'owner');

    const existingRows = await this.drizzleService.db
      .select()
      .from(projectMembers)
      .where(
        and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, memberUserId)),
      )
      .limit(1);

    const existing = existingRows[0];
    if (!existing) {
      throw new NotFoundException({
        code: 'PROJECT_MEMBER_NOT_FOUND',
        message: 'Project member not found',
      });
    }

    if (existing.role === 'owner') {
      throw new BadRequestException({
        code: 'CANNOT_REMOVE_OWNER',
        message: 'Project owner cannot be removed; transfer ownership first',
      });
    }

    await this.drizzleService.db
      .delete(projectMembers)
      .where(eq(projectMembers.id, existing.id));

    await this.auditService.record({
      userId: actorUserId,
      projectId,
      action: 'project.member.remove',
      resourceType: 'project_member',
      resourceId: existing.id,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: { targetUserId: memberUserId },
    });

    return { removed: true, userId: memberUserId };
  }

  async transferOwnership(
    projectId: string,
    actorUserId: string,
    input: TransferProjectOwnershipPayload,
    meta: AuthRequestMeta,
  ): Promise<ProjectSummary> {
    await this.projectAccess.assertAccess(projectId, actorUserId, 'owner');

    if (input.newOwnerUserId === actorUserId) {
      throw new BadRequestException({
        code: 'SAME_OWNER',
        message: 'Target user is already the project owner',
      });
    }

    let updatedProject: typeof projects.$inferSelect;
    try {
      updatedProject = await this.drizzleService.db.transaction(async (tx) => {
        const lockedRows = await tx
          .select()
          .from(projects)
          .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)))
          .for('update')
          .limit(1);

        const lockedProject = lockedRows[0];
        if (!lockedProject) {
          throw new NotFoundException({
            code: 'PROJECT_NOT_FOUND',
            message: 'Project not found',
          });
        }
        if (lockedProject.userId !== actorUserId) {
          throw new ForbiddenException({
            code: 'INSUFFICIENT_PROJECT_ROLE',
            message: 'This action requires at least the owner project role',
          });
        }

        const targetUsers = await tx
          .select({ id: users.id, status: users.status })
          .from(users)
          .where(eq(users.id, input.newOwnerUserId))
          .limit(1);

        const targetUser = targetUsers[0];
        if (!targetUser || targetUser.status !== 'active') {
          throw new NotFoundException({
            code: 'USER_NOT_FOUND',
            message: 'Target owner user not found',
          });
        }

        const now = new Date();

        const demoted = await tx
          .update(projectMembers)
          .set({ role: 'editor', updatedAt: now })
          .where(
            and(
              eq(projectMembers.projectId, projectId),
              eq(projectMembers.userId, actorUserId),
              eq(projectMembers.role, 'owner'),
            ),
          )
          .returning({ id: projectMembers.id });

        if (demoted.length !== 1) {
          throw new ForbiddenException({
            code: 'INSUFFICIENT_PROJECT_ROLE',
            message: 'This action requires at least the owner project role',
          });
        }

        const existingTargetMember = await tx
          .select({ id: projectMembers.id })
          .from(projectMembers)
          .where(
            and(
              eq(projectMembers.projectId, projectId),
              eq(projectMembers.userId, input.newOwnerUserId),
            ),
          )
          .limit(1);

        if (existingTargetMember.length > 0) {
          await tx
            .update(projectMembers)
            .set({ role: 'owner', updatedAt: now })
            .where(eq(projectMembers.id, existingTargetMember[0]!.id));
        } else {
          await tx.insert(projectMembers).values({
            projectId,
            userId: input.newOwnerUserId,
            role: 'owner',
          });
        }

        const [proj] = await tx
          .update(projects)
          .set({ userId: input.newOwnerUserId, updatedAt: now })
          .where(eq(projects.id, projectId))
          .returning();

        if (!proj) {
          throw new Error('Failed to transfer project ownership');
        }

        return proj;
      });
    } catch (err) {
      if (this.isUniqueViolation(err)) {
        throw new ConflictException({
          code: 'PROJECT_SLUG_CONFLICT',
          message: 'Target owner already has a project with this slug',
        });
      }
      throw err;
    }

    await this.auditService.record({
      userId: actorUserId,
      projectId,
      action: 'project.ownership.transfer',
      resourceType: 'project',
      resourceId: projectId,
      outcome: 'success',
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      metadata: { newOwnerUserId: input.newOwnerUserId },
    });

    return this.toProjectSummary(updatedProject, 'editor');
  }

  private toProjectSummary(
    project: typeof projects.$inferSelect,
    role: ProjectRole,
  ): ProjectSummary {
    return {
      id: project.id,
      ownerUserId: project.userId,
      name: project.name,
      slug: project.slug,
      description: project.description ?? null,
      status: project.status as ProjectStatus,
      myRole: role,
      createdAt: project.createdAt.toISOString(),
      updatedAt: project.updatedAt.toISOString(),
    };
  }

  private slugify(name: string): string {
    const cleaned = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 120);
    return cleaned.length >= 2 ? cleaned : `project-${randomUUID().slice(0, 8)}`;
  }

  private isUniqueViolation(err: unknown): boolean {
    return (
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code?: string }).code === '23505'
    );
  }
}
