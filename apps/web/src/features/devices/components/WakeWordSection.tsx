import { WAKE_WORD_SELECT_OBJECT_IDS, type WakeWordInfo } from '@cortecho/shared';
import { useQuery } from '@tanstack/react-query';
import { ExternalLinkIcon } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button.tsx';
import { Skeleton } from '@/components/ui/skeleton.tsx';
import { useSetWakeWord, wakeWordQueryOptions } from '../api/entities.queries.ts';
import { EntityExposeSwitch } from './EntityExposeSwitch.tsx';

/** Same word in two languages: Home Assistant shows both, so the language must disambiguate. */
function label(word: WakeWordInfo, available: WakeWordInfo[]): string {
  const sameName = available.filter((candidate) => candidate.wakeWord === word.wakeWord).length;
  if (sameName < 2 || word.languages.length === 0) return word.wakeWord;
  return `${word.wakeWord} (${word.languages.join(', ')})`;
}

/**
 * R2: the Echo's wake words, read from VoiceAssistantConfigurationResponse.
 * Home Assistant shows "Wake word" and (with room) "Wake word 2"; the second
 * may be "No wake word", the first may not. Only the Echo's reported value is
 * shown, never an optimistic one.
 */
export function WakeWordSection({
  deviceId,
  exposures,
  exposuresReady,
}: {
  deviceId: number;
  exposures: Record<string, boolean>;
  exposuresReady: boolean;
}) {
  const wakeWord = useQuery(wakeWordQueryOptions(deviceId));
  const save = useSetWakeWord(deviceId);
  const [error, setError] = useState<string | null>(null);

  if (wakeWord.isPending) {
    return (
      <section aria-label="Wake word" className="rounded-xl border bg-card p-4 shadow-xs">
        <h2 className="font-semibold">Wake word</h2>
        <div role="status" aria-busy="true" className="mt-3 space-y-2">
          <span className="sr-only">Loading the wake words…</span>
          <Skeleton className="h-9 w-full sm:w-72" />
        </div>
      </section>
    );
  }

  if (wakeWord.isError || !wakeWord.data) {
    return (
      <section aria-label="Wake word" className="rounded-xl border bg-card p-4 shadow-xs">
        <h2 className="font-semibold">Wake word</h2>
        <p role="alert" className="mt-2 text-sm text-destructive">
          Could not load the wake words: {wakeWord.error?.message ?? 'no answer from the server.'}
        </p>
        <Button variant="outline" className="mt-3" onClick={() => wakeWord.refetch()}>
          Try again
        </Button>
      </section>
    );
  }

  const document = wakeWord.data;
  const available = document.available;
  const canChoose = document.connected && document.loaded && available.length > 0;
  const first = document.active[0] ?? '';
  const second = document.active[1] ?? '';

  function submit(firstId: string, secondId: string) {
    if (!firstId) return;
    setError(null);
    save.mutate(
      { active: secondId && secondId !== firstId ? [firstId, secondId] : [firstId] },
      {
        onError: (cause) => setError(cause.message),
      },
    );
  }

  return (
    <section aria-label="Wake word" className="rounded-xl border bg-card p-4 shadow-xs">
      <h2 className="font-semibold">Wake word</h2>
      {!document.connected ? (
        <p className="mt-2 text-sm text-muted-foreground">Connect this Echo to change its wake word.</p>
      ) : !document.loaded ? (
        <p className="mt-2 text-sm text-muted-foreground">The Echo has not reported its wake words yet.</p>
      ) : available.length === 0 ? (
        <div className="mt-2 space-y-2">
          <div className="grid gap-4 sm:max-w-xl sm:grid-cols-2">
            <label className="space-y-1 text-sm">
              <span className="font-medium">Wake word</span>
              <select
                className="h-9 w-full rounded-md border bg-background px-2 text-sm disabled:opacity-60"
                value=""
                disabled
              >
                <option value="">No wake word available</option>
              </select>
            </label>
            {document.maxActive > 1 && (
              <label className="space-y-1 text-sm">
                <span className="font-medium">Wake word 2</span>
                <select
                  className="h-9 w-full rounded-md border bg-background px-2 text-sm disabled:opacity-60"
                  value=""
                  disabled
                >
                  <option value="">No wake word</option>
                </select>
              </label>
            )}
          </div>
          <p className="text-sm text-muted-foreground">
            The Echo has no wake words Cortecho can choose: its engine is set to Home Assistant, or no models
            are installed.
          </p>
          {document.webUiAddress && (
            <Button asChild variant="outline">
              <a href={document.webUiAddress} target="_blank" rel="noreferrer">
                <ExternalLinkIcon aria-hidden="true" /> Open the Echo’s settings
              </a>
            </Button>
          )}
        </div>
      ) : (
        <div className="mt-3 grid gap-4 sm:max-w-xl sm:grid-cols-2">
          <div className="space-y-1 text-sm">
            <span className="block font-medium">Wake word</span>
            <select
              aria-label="Wake word"
              className="h-9 w-full rounded-md border bg-background px-2 text-sm disabled:opacity-60"
              value={first}
              disabled={!canChoose || save.isPending}
              onChange={(event) => submit(event.target.value, second)}
            >
              <option value="" disabled>
                Choose a wake word
              </option>
              {available.map((word) => (
                <option key={word.id} value={word.id}>
                  {label(word, available)}
                </option>
              ))}
            </select>
            <EntityExposeSwitch
              deviceId={deviceId}
              objectId={WAKE_WORD_SELECT_OBJECT_IDS.first}
              name="Wake word"
              exposed={exposures[WAKE_WORD_SELECT_OBJECT_IDS.first] === true}
              disabled={!exposuresReady}
            />
          </div>

          {document.maxActive > 1 && (
            <div className="space-y-1 text-sm">
              <span className="block font-medium">Wake word 2</span>
              <select
                aria-label="Wake word 2"
                className="h-9 w-full rounded-md border bg-background px-2 text-sm disabled:opacity-60"
                value={second}
                disabled={!canChoose || save.isPending || !first}
                onChange={(event) => submit(first, event.target.value)}
              >
                <option value="">No wake word</option>
                {available
                  .filter((word) => word.id !== first)
                  .map((word) => (
                    <option key={word.id} value={word.id}>
                      {label(word, available)}
                    </option>
                  ))}
              </select>
              <EntityExposeSwitch
                deviceId={deviceId}
                objectId={WAKE_WORD_SELECT_OBJECT_IDS.second}
                name="Wake word 2"
                exposed={exposures[WAKE_WORD_SELECT_OBJECT_IDS.second] === true}
                disabled={!exposuresReady}
              />
            </div>
          )}
        </div>
      )}

      {save.isPending && <p className="mt-2 text-sm text-muted-foreground">Saving…</p>}
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
      {document.loaded && available.length > 0 && !save.isPending && (
        <p className="mt-2 text-xs text-muted-foreground">
          The Echo switches without a restart and keeps the choice itself.
        </p>
      )}
    </section>
  );
}
