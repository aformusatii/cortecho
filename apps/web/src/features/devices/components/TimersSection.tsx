import type { EchoTimer } from '@cortecho/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button.tsx';
import { Skeleton } from '@/components/ui/skeleton.tsx';
import { timersQueryOptions, useStopTimerRinging, useTimerCommand } from '../api/timers.queries.ts';

/** "5:00", "1:02:03": the remaining time as a clock, as Home Assistant shows it. */
function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}

function timerName(timer: EchoTimer): string {
  return timer.name || `the ${formatDuration(timer.createdSeconds)} timer`;
}

function TimerRow({ deviceId, timer }: { deviceId: number; timer: EchoTimer }) {
  const command = useTimerCommand(deviceId);
  const [error, setError] = useState<string | null>(null);
  const name = timerName(timer);

  function run(action: 'pause' | 'resume' | 'cancel') {
    setError(null);
    command.mutate(
      { timerId: timer.id, command: { action } },
      { onError: (cause) => setError(cause.message) },
    );
  }

  return (
    <li
      data-timer={timer.id}
      className="flex flex-col gap-2 border-b border-dashed py-3 last:border-0 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-x-4"
    >
      <div className="min-w-0">
        <p className="truncate text-sm font-medium">{timer.name || 'Timer'}</p>
        <p className="text-xs text-muted-foreground">
          {formatDuration(timer.remainingSeconds)} {timer.active ? 'left' : 'paused'} · set for{' '}
          {formatDuration(timer.createdSeconds)}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {timer.active ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label={`Pause ${name}`}
            disabled={command.isPending}
            onClick={() => run('pause')}
          >
            Pause
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label={`Resume ${name}`}
            disabled={command.isPending}
            onClick={() => run('resume')}
          >
            Resume
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-label={`Cancel ${name}`}
          disabled={command.isPending}
          onClick={() => run('cancel')}
        >
          Cancel
        </Button>
      </div>
      {error && (
        <p role="alert" className="w-full text-xs text-destructive">
          {error}
        </p>
      )}
    </li>
  );
}

/**
 * R8: the timers Cortecho runs for this Echo. They are neither Echo settings
 * nor entities: they live in this process's memory (a restart loses them), and
 * the Echo reports only the ring. The list is the service state; the ringing
 * row is what the Echo itself says, never an optimistic value.
 */
export function TimersSection({ deviceId }: { deviceId: number }) {
  const timers = useQuery(timersQueryOptions(deviceId));
  const stop = useStopTimerRinging(deviceId);
  const [stopError, setStopError] = useState<string | null>(null);
  const sorted = [...(timers.data?.timers ?? [])].sort(
    (a, b) => Number(b.active) - Number(a.active) || a.remainingSeconds - b.remainingSeconds,
  );
  const ringing = timers.data?.ringing;

  return (
    <section aria-label="Assist timers" className="rounded-xl border bg-card p-4 shadow-xs">
      <h2 className="font-semibold">Assist timers</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Cortecho runs these timers in memory, so a restart loses them. They ring on this Echo.
      </p>

      {timers.isPending ? (
        <div role="status" aria-busy="true" className="mt-3 space-y-2">
          <span className="sr-only">Loading the timers…</span>
          <Skeleton className="h-9 w-full" />
        </div>
      ) : timers.isError ? (
        <>
          <p role="alert" className="mt-2 text-sm text-destructive">
            Could not load the timers: {timers.error.message}
          </p>
          <Button variant="outline" className="mt-3" onClick={() => timers.refetch()}>
            Try again
          </Button>
        </>
      ) : !timers.data ? (
        <p className="mt-2 text-sm text-muted-foreground">The timers could not be loaded.</p>
      ) : !timers.data.supported ? (
        <p className="mt-2 text-sm text-muted-foreground">This Echo does not offer Assist timers.</p>
      ) : !timers.data.connected ? (
        <p className="mt-2 text-sm text-muted-foreground">Connect this Echo to see its timers.</p>
      ) : (
        <>
          {ringing?.active && (
            <div
              data-timer-ringing
              className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2"
            >
              <p className="text-sm font-medium">
                Ringing: {ringing.names.length > 0 ? ringing.names.join(', ') : 'a timer'}
              </p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={stop.isPending}
                onClick={() => {
                  setStopError(null);
                  stop.mutate(undefined, { onError: (cause) => setStopError(cause.message) });
                }}
              >
                {stop.isPending ? 'Stopping…' : 'Stop'}
              </Button>
            </div>
          )}
          {stopError && (
            <p role="alert" className="mt-2 text-xs text-destructive">
              {stopError}
            </p>
          )}
          {sorted.length === 0 ? (
            <p className="mt-2 text-sm text-muted-foreground">No timers. Ask the assistant to set one.</p>
          ) : (
            <ul className="mt-2">
              {sorted.map((timer) => (
                <TimerRow key={timer.id} deviceId={deviceId} timer={timer} />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
