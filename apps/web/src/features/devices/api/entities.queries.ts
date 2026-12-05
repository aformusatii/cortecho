import type {
  DropInRequest,
  DropInResult,
  EchoEntitiesDocument,
  EchoEntityCommand,
  EchoEntityCommandResult,
  EchoEventsDocument,
  EntityExposureResult,
  EntityExposureUpdate,
  RingLedsResult,
  RingLedsSet,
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
  events: (id: number) => ['devices', id, 'events'] as const,
  wakeWord: (id: number) => ['devices', id, 'wake-word'] as const,
};

export function entitiesQueryOptions(id: number) {
  return queryOptions({
    queryKey: entityKeys.entities(id),
    queryFn: ({ signal }) => apiRequest<EchoEntitiesDocument>(`/api/devices/${id}/entities`, { signal }),
    // A firmware install moves in steps: watch it closely while it runs.
    refetchInterval: (query) =>
      query.state.data?.entities.some(
        (entity) => entity.type === 'update' && entity.state?.inProgress === true,
      )
        ? 500
        : POLL_MS,
    staleTime: 0,
  });
}

/** R9: the Echo's recent event entities, newest first (memory only on the server). */
export function eventsQueryOptions(id: number) {
  return queryOptions({
    queryKey: entityKeys.events(id),
    queryFn: ({ signal }) => apiRequest<EchoEventsDocument>(`/api/devices/${id}/events`, { signal }),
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

/**
 * R3-R6: one write to the Echo. The response is the state the Echo reported;
 * put it in the cache so the control updates without an optimistic value.
 */
export function useEntityCommand(id: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ key, command }: { key: number; command: EchoEntityCommand }) =>
      apiRequest<EchoEntityCommandResult>(`/api/devices/${id}/entities/${key}/command`, {
        method: 'POST',
        body: JSON.stringify(command),
      }),
    onSuccess: ({ entity }) => {
      const current = queryClient.getQueryData<EchoEntitiesDocument>(entityKeys.entities(id));
      if (!current) return;
      queryClient.setQueryData<EchoEntitiesDocument>(entityKeys.entities(id), {
        ...current,
        entities: current.entities.map((candidate) => (candidate.key === entity.key ? entity : candidate)),
      });
    },
  });
}

/**
 * R7: the owner's "Expose to voice" switch. The response is the stored value;
 * put it in the entities document so every row (and the wake-word section)
 * shows the same server truth without an optimistic update.
 */
export function useSetEntityExposure(id: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ objectId, exposed }: { objectId: string } & EntityExposureUpdate) =>
      apiRequest<EntityExposureResult>(`/api/devices/${id}/exposures/${encodeURIComponent(objectId)}`, {
        method: 'PUT',
        body: JSON.stringify({ exposed }),
      }),
    onSuccess: ({ objectId, exposed }) => {
      const current = queryClient.getQueryData<EchoEntitiesDocument>(entityKeys.entities(id));
      if (!current) {
        void queryClient.invalidateQueries({ queryKey: entityKeys.entities(id) });
        return;
      }
      queryClient.setQueryData<EchoEntitiesDocument>(entityKeys.entities(id), {
        ...current,
        exposures: { ...current.exposures, [objectId]: exposed },
      });
    },
  });
}

/** R11: call another Echo. The server sends the target's node name over the keyed link. */
export function useDropIn(id: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: DropInRequest) =>
      apiRequest<DropInResult>(`/api/devices/${id}/drop-in`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: entityKeys.entities(id) });
      void queryClient.invalidateQueries({ queryKey: entityKeys.events(id) });
    },
  });
}

/** R11: set the ring LED by LED while the per-LED feature is on. */
export function useSetRingLeds(id: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: RingLedsSet) =>
      apiRequest<RingLedsResult>(`/api/devices/${id}/ring-leds`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: entityKeys.entities(id) });
    },
  });
}

/** Factory reset clears the row's key: the header/card must show plaintext again. */
export function useInvalidateDeviceStatus(id: number) {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ['devices'] });
    void queryClient.invalidateQueries({ queryKey: ['devices', id] });
    void queryClient.invalidateQueries({ queryKey: ['status'] });
  };
}
