import { Inject, Injectable } from '@nestjs/common';
import { and, eq, ilike, isNull, or, type SQL } from 'drizzle-orm';
import type {
  GlobalSearchQuery,
  GlobalSearchResultDto,
  MemoryScope,
  SearchResultDto,
} from '@contextbridge/shared-types';
import { DrizzleService } from '../../database/drizzle.service';
import { documents, memories, projects } from '../../database/schema';
import { ProjectAccessService } from '../projects/project-access.service';

/**
 * Global search service.
 *
 * Searches across memories, projects, and documents for the authenticated user,
 * using simple ILIKE keyword matching on title/filename/content fields.
 * No new database tables or migrations are required -- it reads existing tables
 * with the same user-isolation and access-control rules already enforced
 * elsewhere in the API.
 */
@Injectable()
export class GlobalSearchService {
  constructor(
    @Inject(DrizzleService) private readonly drizzle: DrizzleService,
    @Inject(ProjectAccessService) private readonly projectAccess: ProjectAccessService,
  ) {}

  async search(
    userId: string,
    query: GlobalSearchQuery,
  ): Promise<GlobalSearchResultDto> {
    const searchTerm = `%${query.q.replace(/%/g, '\\%').replace(/_/g, '\\_')}%`;
    const limit = query.limit;

    // --- Memories (active, non-deleted, user-owned) ---
    const memoryRows = await this.drizzle.db
      .select({
        id: memories.id,
        title: memories.title,
        content: memories.content,
        projectId: memories.projectId,
        scope: memories.scope,
        updatedAt: memories.updatedAt,
      })
      .from(memories)
      .where(
        and(
          eq(memories.userId, userId),
          isNull(memories.deletedAt),
          eq(memories.status, 'active'),
          or(
            ilike(memories.title, searchTerm),
            ilike(memories.content, searchTerm),
          ),
        ),
      )
      .limit(limit);

    const memoryResults: SearchResultDto[] = memoryRows.map(
      (row): SearchResultDto => ({
        id: row.id,
        type: 'memory' as const,
        title: row.title,
        snippet: row.content ? row.content.slice(0, 160) : null,
        projectId: row.projectId ?? null,
        scope: (row.scope ?? null) as MemoryScope | null,
        url: row.projectId
          ? `/projects/${row.projectId}/memories/${row.id}`
          : `/memories/${row.id}`,
        updatedAt: row.updatedAt.toISOString(),
      }),
    );

    // --- Projects (active, non-deleted, user-owned or member) ---
    const accessibleProjectIds = await this.projectAccess.getAccessibleProjectIds(userId);

    const projectRows =
      accessibleProjectIds.length > 0
        ? await this.drizzle.db
            .select({
              id: projects.id,
              name: projects.name,
              description: projects.description,
              updatedAt: projects.updatedAt,
            })
            .from(projects)
            .where(
              and(
                isNull(projects.deletedAt),
                eq(projects.status, 'active'),
                or(
                  ilike(projects.name, searchTerm),
                  ilike(projects.description, searchTerm),
                ),
              ),
            )
            .limit(limit)
        : [];

    const projectResults: SearchResultDto[] = projectRows.map((row) => ({
      id: row.id,
      type: 'project' as const,
      title: row.name,
      snippet: row.description ?? null,
      projectId: row.id,
      scope: 'project' as const,
      url: `/projects/${row.id}`,
      updatedAt: row.updatedAt.toISOString(),
    }));

    // --- Documents (active, non-deleted, user-owned) ---
    const documentRows = await this.drizzle.db
      .select({
        id: documents.id,
        filename: documents.filename,
        projectId: documents.projectId,
        scope: documents.scope,
        updatedAt: documents.updatedAt,
      })
      .from(documents)
      .where(
        and(
          eq(documents.userId, userId),
          isNull(documents.deletedAt),
          eq(documents.status, 'active'),
          or(
            ilike(documents.filename, searchTerm),
          ),
        ),
      )
      .limit(limit);

    const documentResults: SearchResultDto[] = documentRows.map(
      (row): SearchResultDto => ({
        id: row.id,
        type: 'document' as const,
        title: row.filename,
        snippet: null,
        projectId: row.projectId ?? null,
        scope: (row.scope ?? null) as MemoryScope | null,
        url: `/documents/${row.id}`,
        updatedAt: row.updatedAt.toISOString(),
      }),
    );

    // Combine, deduplicate by id+type, sort by updatedAt desc, cap total.
    const combined = [...memoryResults, ...projectResults, ...documentResults];
    const seen = new Set<string>();
    const unique = combined.filter((item) => {
      const key = `${item.type}:${item.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    unique.sort(
      (a, b) =>
        new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
    );

    const items = unique.slice(0, limit);

    return {
      query: query.q,
      items,
      total: items.length,
    };
  }
}
