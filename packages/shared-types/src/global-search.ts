import { z } from 'zod';

export const SearchResultTypeSchema = z.enum(['memory', 'project', 'document']);
export type SearchResultType = z.infer<typeof SearchResultTypeSchema>;

export const SearchResultDtoSchema = z.object({
  id: z.string().uuid(),
  type: SearchResultTypeSchema,
  title: z.string(),
  snippet: z.string().nullable(),
  projectId: z.string().uuid().nullable(),
  scope: z.enum(['global', 'project']).nullable(),
  url: z.string(),
  updatedAt: z.string().datetime(),
});
export type SearchResultDto = z.infer<typeof SearchResultDtoSchema>;

export const GlobalSearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(500),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type GlobalSearchQuery = z.infer<typeof GlobalSearchQuerySchema>;

export const GlobalSearchResultDtoSchema = z.object({
  query: z.string(),
  items: z.array(SearchResultDtoSchema),
  total: z.number().int().nonnegative(),
});
export type GlobalSearchResultDto = z.infer<typeof GlobalSearchResultDtoSchema>;
