import type { DeviceStatus } from '@cortecho/shared';
import { useQuery } from '@tanstack/react-query';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Skeleton } from '@/components/ui/skeleton.tsx';
import { entitiesQueryOptions } from '../api/entities.queries.ts';
import { groupEntities } from '../entity-groups.ts';
import { EntityGroupSection } from './EntityGroupSection.tsx';
import { WakeWordSection } from './WakeWordSection.tsx';

/**
 * R1/R2: what the Echo itself reports, read-only for now. The entity list is
 * generated from the Echo, grouped like Home Assistant, and never filtered by
 * name; anything unknown lands in Other. The wake word is the one writable
 * control in this milestone.
 */
export function EchoSettingsTab({ device }: { device: DeviceStatus }) {
  const entities = useQuery(entitiesQueryOptions(device.id));
  const groups = groupEntities(entities.data?.entities ?? []);

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        These are the settings the Echo reports. Values update while you watch; a change is shown only after
        the Echo confirms it.
      </p>

      <WakeWordSection deviceId={device.id} />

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
            device={device}
          />
        ))
      )}
    </div>
  );
}
