import { Inject, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { DrizzleService } from '../../database/drizzle.service';
import { projectWorkingStates } from '../../database/schema';
import type { DbExecutor } from './timeline.service';

export type WorkingStateRow = typeof projectWorkingStates.$inferSelect;

/** Get-or-create and version-bump primitives for the one working-state row per project. */
@Injectable()
export class WorkingStateStore {
  constructor(@Inject(DrizzleService) private readonly drizzleService: DrizzleService) {}

  async find(projectId: string, executor: DbExecutor = this.drizzleService.db): Promise<WorkingStateRow | null> {
    const [row] = await executor
      .select()
      .from(projectWorkingStates)
      .where(eq(projectWorkingStates.projectId, projectId))
      .limit(1);
    return row ?? null;
  }

  async ensure(
    projectId: string,
    userId: string | null,
    executor: DbExecutor = this.drizzleService.db,
  ): Promise<WorkingStateRow> {
    await executor
      .insert(projectWorkingStates)
      .values({ projectId, updatedBy: userId })
      .onConflictDoNothing({ target: projectWorkingStates.projectId });
    const row = await this.find(projectId, executor);
    if (!row) throw new Error('Failed to create the project working state');
    return row;
  }

  /** Atomically increments the version (and applies optional column changes). */
  async bump(
    projectId: string,
    userId: string | null,
    executor: DbExecutor = this.drizzleService.db,
    set: Partial<typeof projectWorkingStates.$inferInsert> = {},
  ): Promise<WorkingStateRow> {
    const [row] = await executor
      .update(projectWorkingStates)
      .set({
        ...set,
        version: sql`${projectWorkingStates.version} + 1`,
        updatedAt: new Date(),
        updatedBy: userId,
      })
      .where(eq(projectWorkingStates.projectId, projectId))
      .returning();
    if (!row) throw new Error('Working state not found');
    return row;
  }
}
