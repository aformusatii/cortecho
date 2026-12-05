import type { EchoEntity } from '@cortecho/shared';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import { useRevealEntitySecret } from '../api/entities.queries.ts';
import type { EntityGroup } from '../entity-groups.ts';

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function stateText(entity: EchoEntity): string {
  switch (entity.type) {
    case 'binary_sensor':
    case 'switch':
      return entity.state === null ? 'Unknown' : entity.state ? 'On' : 'Off';
    case 'sensor':
    case 'number':
      return entity.state === null
        ? 'Unknown'
        : `${formatNumber(entity.state)}${entity.unit ? ` ${entity.unit}` : ''}`;
    case 'text_sensor':
      return entity.state === null ? '—' : entity.state || '—';
    case 'select':
      return entity.state ?? '—';
    case 'button':
    case 'service':
      return 'Action';
    case 'light':
      return entity.state
        ? `${entity.state.on ? 'On' : 'Off'} · ${percent(entity.state.brightness)}`
        : 'Unknown';
    case 'media_player':
      return entity.state
        ? `${entity.state.state === 2 ? 'Playing' : 'Idle'} · ${percent(entity.state.volume)}${
            entity.state.muted ? ' · muted' : ''
          }`
        : 'Unknown';
    case 'update':
      return entity.state
        ? entity.state.inProgress
          ? `Installing ${Math.round(entity.state.progress * 100)}%`
          : `${entity.state.currentVersion || '—'} → ${entity.state.latestVersion || '—'}`
        : 'Unknown';
    case 'event':
      return entity.state ? `Last event: ${entity.state}` : 'No events yet';
  }
}

/** One read-only state line. Controls become interactive in M3; this PR only reports. */
function EntityRow({ entity, deviceId }: { entity: EchoEntity; deviceId: number }) {
  const reveal = useRevealEntitySecret(deviceId);
  const [shown, setShown] = useState<string | null>(null);
  const hidden = entity.secret && (!('state' in entity) || entity.state === null) && shown === null;

  return (
    <div
      data-entity={entity.objectId}
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-dashed py-2 last:border-0"
    >
      <div className="min-w-0">
        <dt className="truncate text-sm font-medium">{entity.name}</dt>
        {entity.type === 'number' && (
          <p className="text-xs text-muted-foreground">
            {formatNumber(entity.min)}–{formatNumber(entity.max)}
            {entity.unit ? ` ${entity.unit}` : ''}
          </p>
        )}
        {entity.type === 'update' && entity.state?.releaseSummary && (
          <p className="text-xs text-muted-foreground">{entity.state.releaseSummary}</p>
        )}
      </div>
      <dd className="flex min-w-0 items-center gap-2 text-sm">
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
  deviceId,
}: {
  group: EntityGroup;
  entities: EchoEntity[];
  deviceId: number;
}) {
  return (
    <section aria-label={group} className="rounded-xl border bg-card p-4 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">{group}</h2>
        <Badge variant="outline">{entities.length}</Badge>
      </div>
      <dl className="mt-2">
        {entities.map((entity) => (
          <EntityRow key={entity.key} entity={entity} deviceId={deviceId} />
        ))}
      </dl>
    </section>
  );
}
