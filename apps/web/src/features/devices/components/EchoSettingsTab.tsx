import type { DeviceStatus } from '@cortecho/shared';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Skeleton } from '@/components/ui/skeleton.tsx';
import { Switch } from '@/components/ui/switch.tsx';
import { useUpdateDevice } from '../api/devices.mutations.ts';
import { entitiesQueryOptions } from '../api/entities.queries.ts';
import { groupEntities } from '../entity-groups.ts';
import { EntityGroupSection } from './EntityGroupSection.tsx';
import { TimersSection } from './TimersSection.tsx';
import { WakeWordSection } from './WakeWordSection.tsx';

/**
 * R1-R7: what the Echo itself reports. The entity list is generated from the
 * Echo, grouped like Home Assistant, and never filtered by name; anything
 * unknown lands in Other. "Expose to voice" is the owner's gate for the
 * assistant's echo_control tool; the wake word selects are exposed the same way.
 */
export function EchoSettingsTab({ device }: { device: DeviceStatus }) {
  const entities = useQuery(entitiesQueryOptions(device.id));
  const update = useUpdateDevice(device.id);
  const groups = groupEntities(entities.data?.entities ?? []);
  const exposures = entities.data?.exposures ?? {};

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        These are the settings the Echo reports. Values update while you watch; a change is shown only after
        the Echo confirms it. Use <span className="font-medium">Expose to voice</span> to let the assistant
        read or change an entity; only exposed entities are in its instructions.
      </p>

      <section aria-label="Home Assistant actions" className="rounded-xl border bg-card p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-semibold">Home Assistant actions</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Lets this Echo ask Cortecho to speak a Bluetooth message and to hand its wake-word arbitration
              key to another Echo Cortecho manages. It is off by default; the Echo's events (button presses,
              wake words, sounds, Drop In results) are still recorded either way.
            </p>
          </div>
          <Switch
            aria-label="Allow this Echo to perform Home Assistant actions"
            checked={device.allowHomeAssistantActions}
            disabled={update.isPending}
            onCheckedChange={(allow) =>
              update.mutate(
                { allowHomeAssistantActions: allow },
                {
                  onSuccess: () =>
                    toast.success(
                      allow
                        ? 'This Echo may ask Cortecho to act for it.'
                        : 'This Echo may no longer ask Cortecho to act for it.',
                    ),
                  onError: (error) => toast.error(error.message),
                },
              )
            }
          />
        </div>
      </section>

      <TimersSection deviceId={device.id} />

      <WakeWordSection
        deviceId={device.id}
        exposures={exposures}
        exposuresReady={entities.data !== undefined}
      />

      {entities.isPending ? (
        <div role="status" aria-busy="true" className="space-y-3">
          <span className="sr-only">Loading the Echo’s settings…</span>
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      ) : entities.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Could not load the Echo’s settings</AlertTitle>
          <AlertDescription>
            {entities.error.message}
            <Button variant="outline" className="mt-3" onClick={() => entities.refetch()}>
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      ) : !entities.data?.connected ? (
        <Alert>
          <AlertTitle>This Echo is not connected</AlertTitle>
          <AlertDescription>Connect it to see the settings it reports.</AlertDescription>
        </Alert>
      ) : !entities.data.listed ? (
        <div role="status" aria-busy="true" className="space-y-3">
          <span className="sr-only">The Echo is listing its settings…</span>
          <Skeleton className="h-32 w-full" />
        </div>
      ) : groups.length === 0 ? (
        <Alert>
          <AlertTitle>No settings reported</AlertTitle>
          <AlertDescription>This Echo did not list any settings.</AlertDescription>
        </Alert>
      ) : (
        groups.map((group) => (
          <EntityGroupSection
            key={group.group}
            group={group.group}
            entities={group.entities}
            allEntities={entities.data?.entities ?? []}
            device={device}
            exposures={exposures}
          />
        ))
      )}
    </div>
  );
}
