import type { EchoTimer, EchoTimersDocument, TimerCommand, TimerStart } from '@cortecho/shared';
import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '@/lib/api-client.ts';

/** Assist timers are live: a running one needs its remaining time refreshed. */
const IDLE_POLL_MS = 3000;
const RUNNING_POLL_MS = 1000;

export const timerKeys = {
  timers: (id: number) => ['devices', id, 'timers'] as const,
};

export function timersQueryOptions(id: number) {
  return queryOptions({
    queryKey: timerKeys.timers(id),
    queryFn: ({ signal }) => apiRequest<EchoTimersDocument>(`/api/devices/${id}/timers`, { signal }),
    refetchInterval: (query) => ((query.state.data?.timers.length ?? 0) > 0 ? RUNNING_POLL_MS : IDLE_POLL_MS),
    staleTime: 0,
  });
}

/** Start a timer (the UI does not create them today; the HTTP API and tests do). */
export function useStartTimer(id: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: TimerStart) =>
      apiRequest<{ timer: EchoTimer }>(`/api/devices/${id}/timers`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: ({ timer }) => {
      const current = queryClient.getQueryData<EchoTimersDocument>(timerKeys.timers(id));
      if (!current) {
        void queryClient.invalidateQueries({ queryKey: timerKeys.timers(id) });
        return;
      }
      queryClient.setQueryData(timerKeys.timers(id), {
        ...current,
        timers: [...current.timers, timer],
      });
    },
  });
}

/** Pause/resume/add/remove/cancel; the response is the new state (or null for cancel). */
export function useTimerCommand(id: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ timerId, command }: { timerId: string; command: TimerCommand }) =>
      apiRequest<{ timer: EchoTimer | null }>(
        `/api/devices/${id}/timers/${encodeURIComponent(timerId)}/command`,
        { method: 'POST', body: JSON.stringify(command) },
      ),
    onSuccess: ({ timer }, { timerId }) => {
      const current = queryClient.getQueryData<EchoTimersDocument>(timerKeys.timers(id));
      if (!current) {
        void queryClient.invalidateQueries({ queryKey: timerKeys.timers(id) });
        return;
      }
      const timers =
        timer === null
          ? current.timers.filter((candidate) => candidate.id !== timerId)
          : current.timers.some((candidate) => candidate.id === timer.id)
            ? current.timers.map((candidate) => (candidate.id === timer.id ? timer : candidate))
            : [...current.timers, timer];
      queryClient.setQueryData(timerKeys.timers(id), { ...current, timers });
    },
  });
}

/** The Echo's own stop_ringing button: the response is the ring state. */
export function useStopTimerRinging(id: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiRequest<{ ringing: boolean }>(`/api/devices/${id}/timers/stop-ringing`, { method: 'POST' }),
    onSuccess: () => {
      const current = queryClient.getQueryData<EchoTimersDocument>(timerKeys.timers(id));
      if (!current) {
        void queryClient.invalidateQueries({ queryKey: timerKeys.timers(id) });
        return;
      }
      queryClient.setQueryData(timerKeys.timers(id), {
        ...current,
        ringing: { active: false, names: [] },
      });
    },
  });
}
