import type {
  EchoEntitiesDocument,
  SecretEntityValue,
  WakeWordDocument,
  WakeWordSet,
} from '@cortecho/shared';
import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '@/lib/api-client.ts';

/** The Echo's entities and wake word are live: poll like the status page. */
const POLL_MS = 3000;

export const entityKeys = {
  entities: (id: number) => ['devices', id, 'entities'] as const,
  wakeWord: (id: number) => ['devices', id, 'wake-word'] as const,
};

export function entitiesQueryOptions(id: number) {
  return queryOptions({
    queryKey: entityKeys.entities(id),
    queryFn: ({ signal }) => apiRequest<EchoEntitiesDocument>(`/api/devices/${id}/entities`, { signal }),
    refetchInterval: POLL_MS,
    staleTime: 0,
  });
}

export function wakeWordQueryOptions(id: number) {
  return queryOptions({
    queryKey: entityKeys.wakeWord(id),
    queryFn: ({ signal }) => apiRequest<WakeWordDocument>(`/api/devices/${id}/wake-word`, { signal }),
    refetchInterval: POLL_MS,
    staleTime: 0,
  });
}

/** The Echo's reported configuration comes back, never an optimistic value. */
export function useSetWakeWord(id: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: WakeWordSet) =>
      apiRequest<WakeWordDocument>(`/api/devices/${id}/wake-word`, {
        method: 'PUT',
        body: JSON.stringify(input),
      }),
    onSuccess: (document) => {
      queryClient.setQueryData(entityKeys.wakeWord(id), document);
    },
  });
}

/** One explicit reveal; never cached in a query, never shown anywhere else. */
export function useRevealEntitySecret(id: number) {
  return useMutation({
    mutationFn: (key: number) => apiRequest<SecretEntityValue>(`/api/devices/${id}/entities/${key}/secret`),
  });
}
