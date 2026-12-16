import { useQuery } from '@tanstack/react-query';
import type { GlobalSearchQuery, GlobalSearchResultDto } from '@contextbridge/shared-types';
import { apiRequest } from '../../lib/api-client';

export function useGlobalSearch(query: GlobalSearchQuery, enabled: boolean = false) {
  return useQuery<GlobalSearchResultDto>({
    queryKey: ['search', query.q, query.limit],
    queryFn: () =>
      apiRequest<GlobalSearchResultDto>(`/search?q=${encodeURIComponent(query.q)}&limit=${query.limit}`),
    enabled: enabled && query.q.length > 0,
    staleTime: 30_000,
  });
}
