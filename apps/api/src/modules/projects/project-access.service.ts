import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import type { ProjectRole } from '@contextbridge/shared-types';
import { DrizzleService } from '../../database/drizzle.service';
import { projectMembers, projects } from '../../database/schema';

const ROLE_RANK: Record<ProjectRole, number> = {
  viewer: 1,
  editor: 2,
  owner: 3,
};

export interface ProjectAccessContext {
  project: typeof projects.$inferSelect;
  role: ProjectRole;
}

@Injectable()
export class ProjectAccessService {
  constructor(@Inject(DrizzleService) private readonly drizzleService: DrizzleService) {}

  async assertAccess(
    projectId: string,
    userId: string,
    minimumRole: ProjectRole,
  ): Promise<ProjectAccessContext> {
    const rows = await this.drizzleService.db
      .select({
        project: projects,
        membership: projectMembers,
      })
      .from(projects)
      .leftJoin(
        projectMembers,
        and(eq(projectMembers.projectId, projects.id), eq(projectMembers.userId, userId)),
      )
      .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)))
      .limit(1);

    const row = rows[0];
    if (!row) {
      throw new NotFoundException({
        code: 'PROJECT_NOT_FOUND',
        message: 'Project not found',
      });
    }

    if (!row.membership) {
      throw new ForbiddenException({
        code: 'PROJECT_ACCESS_DENIED',
        message: 'You do not have access to this project',
      });
    }

    const role = row.membership.role as ProjectRole;
    if (role === 'owner' && row.project.userId !== userId) {
      throw new ForbiddenException({
        code: 'PROJECT_ACCESS_DENIED',
        message: 'Project ownership state mismatch',
      });
    }

    if (ROLE_RANK[role] < ROLE_RANK[minimumRole]) {
      throw new ForbiddenException({
        code: 'INSUFFICIENT_PROJECT_ROLE',
        message: `This action requires at least the ${minimumRole} project role`,
      });
    }

    return { project: row.project, role };
  }

  async getAccessibleProjectIds(userId: string): Promise<string[]> {
    const rows = await this.drizzleService.db
      .select({ id: projects.id })
      .from(projects)
      .innerJoin(
        projectMembers,
        and(eq(projectMembers.projectId, projects.id), eq(projectMembers.userId, userId)),
      )
      .where(isNull(projects.deletedAt));

    return rows.map((r) => r.id);
  }
}
