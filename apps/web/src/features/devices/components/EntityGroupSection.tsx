import { canExposeObjectId, type DeviceStatus, type EchoEntity, entityDisplayName } from '@cortecho/shared';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import { useRevealEntitySecret } from '../api/entities.queries.ts';
import type { EntityGroup } from '../entity-groups.ts';
import { EntityControl } from './EntityControls.tsx';
import { EntityExposeSwitch } from './EntityExposeSwitch.tsx';
import { formatNumber, stateText } from './entity-format.ts';

/** Types that R3-R6 can write; everything else stays a reported value. */
const WRITABLE = new Set<EchoEntity['type']>([
  'switch',
  'number',
  'select',
  'light',
  'media_player',
  'button',
  'update',
  'service',
]);

/** One entity: its label, a control when it is writable, otherwise its state. */
function EntityRow({
  entity,
  device,
  allEntities,
  exposures,
}: {
  entity: EchoEntity;
  device: DeviceStatus;
  /** The Echo's whole list: an object id is exposable only when every entity sharing it is. */
  allEntities: EchoEntity[];
  exposures: Record<string, boolean>;
}) {
  const reveal = useRevealEntitySecret(device.id);
  const [shown, setShown] = useState<string | null>(null);
  const hidden = entity.secret && (!('state' in entity) || entity.state === null) && shown === null;
  // Services report no name, only their object id; show a readable label.
  const label = entityDisplayName(entity);
  const labelled = entity.name === label ? entity : { ...entity, name: label };

  return (
    <div
      data-entity={entity.objectId}
      className="flex flex-col gap-2 border-b border-dashed py-3 last:border-0 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-x-4"
    >
      <div className="min-w-0">
        <dt className="truncate text-sm font-medium">{label}</dt>
        {entity.type === 'number' && (
          <p className="text-xs text-muted-foreground">
            {formatNumber(entity.min)}–{formatNumber(entity.max)}
            {entity.unit ? ` ${entity.unit}` : ''}
          </p>
        )}
        {entity.type === 'update' && entity.state?.releaseSummary && (
          <p className="text-xs text-muted-foreground">{entity.state.releaseSummary}</p>
        )}
        {entity.secret ? (
          <p className="mt-1 text-xs text-muted-foreground">Never exposed to voice</p>
        ) : canExposeObjectId(allEntities, entity.objectId) ? (
          <div className="mt-1">
            <EntityExposeSwitch
              deviceId={device.id}
              objectId={entity.objectId}
              name={label}
              exposed={exposures[entity.objectId] === true}
            />
          </div>
        ) : (
          <p className="mt-1 text-xs text-muted-foreground">Not available to voice yet</p>
        )}
      </div>
      <dd className="flex min-w-0 flex-wrap items-center justify-start gap-2 text-sm sm:justify-end">
        {hidden ? (
          <>
            <span className="text-muted-foreground">Hidden</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={reveal.isPending}
              onClick={() =>
                reveal.mutate(entity.key, {
                  onSuccess: (result) => setShown(result.value),
                })
              }
            >
              {reveal.isPending ? 'Revealing…' : 'Show'}
            </Button>
          </>
        ) : shown !== null ? (
          <>
            <code className="max-w-56 truncate rounded bg-muted px-2 py-1 text-xs">{shown}</code>
            <Button type="button" size="sm" variant="outline" onClick={() => setShown(null)}>
              Hide
            </Button>
          </>
        ) : WRITABLE.has(entity.type) ? (
          <EntityControl entity={labelled} device={device} entities={allEntities} />
        ) : (
          <>
            {entity.type === 'light' && entity.state && (
              <span
                aria-hidden="true"
                className="size-3 rounded-full border"
                style={{
                  backgroundColor: `rgb(${Math.round(entity.state.red * 255)}, ${Math.round(
                    entity.state.green * 255,
                  )}, ${Math.round(entity.state.blue * 255)})`,
                }}
              />
            )}
            <span
              className={
                entity.type === 'button' || entity.type === 'service'
                  ? 'text-muted-foreground'
                  : 'font-medium'
              }
            >
              {stateText(entity)}
            </span>
          </>
        )}
      </dd>
      {reveal.isError && (
        <p role="alert" className="w-full text-right text-xs text-destructive">
          {reveal.error.message}
        </p>
      )}
    </div>
  );
}

export function EntityGroupSection({
  group,
  entities,
  allEntities,
  device,
  exposures,
}: {
  group: EntityGroup;
  entities: EchoEntity[];
  allEntities: EchoEntity[];
  device: DeviceStatus;
  exposures: Record<string, boolean>;
}) {
  return (
    <section aria-label={group} className="rounded-xl border bg-card p-4 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">{group}</h2>
        <Badge variant="outline">{entities.length}</Badge>
      </div>
      <dl className="mt-2">
        {entities.map((entity) => (
          <EntityRow
            key={entity.key}
            entity={entity}
            device={device}
            allEntities={allEntities}
            exposures={exposures}
          />
        ))}
      </dl>
    </section>
  );
}
