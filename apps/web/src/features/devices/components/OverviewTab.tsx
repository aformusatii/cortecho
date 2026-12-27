import type { DeviceStatus } from '@cortecho/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { EraserIcon, RefreshCwIcon } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button.tsx';
import { Skeleton } from '@/components/ui/skeleton.tsx';
import { VoiceTestPhrase } from '@/features/settings/components/VoiceTestPhrase.tsx';
import { ProblemFix } from '@/features/setup/components/ProblemFix.tsx';
import { StatusDot } from '@/features/status/components/StatusDot.tsx';
import { TurnsList } from '@/features/status/components/TurnsList.tsx';
import { CONNECTION_LABELS, formatTime, PIPELINE_LABELS, PROBLEM_LABELS } from '@/lib/displays.ts';
import { useForgetConversation, useReconnectDevice, useSecureDevice } from '../api/devices.mutations.ts';
import { deviceTurnsQueryOptions } from '../api/devices.queries.ts';
import { entitiesQueryOptions, eventsQueryOptions } from '../api/entities.queries.ts';
import { stateText } from './entity-format.ts';

const CONNECTION_TONE = {
  connected: 'good',
  connecting: 'warn',
  disconnected: 'bad',
  disabled: 'off',
} as const;

const TURNS_SHOWN = 20;
const EVENTS_SHOWN = 10;

/** R9's read-only entities, in the order they are useful on the page. */
const REPORT_OBJECTS: { objectId: string; label: string }[] = [
  { objectId: 'last_heard', label: 'Last heard' },
  { objectId: 'last_reply', label: 'Last reply' },
  { objectId: 'last_request_whispered', label: 'Last request whispered' },
  { objectId: 'drop_in', label: 'Drop In' },
  { objectId: 'drop_in_with', label: 'Drop In with' },
  { objectId: 'arbitration_peers', label: 'Arbitration peers' },
  { objectId: 'illuminance', label: 'Illuminance' },
  { objectId: 'wifi_motion', label: 'Wi-Fi motion' },
  { objectId: 'bluetooth_speaker', label: 'Bluetooth speaker' },
];

/** Live state, what the Echo reported, its recent events, the latest turns, and the two test actions. */
export function OverviewTab({ device }: { device: DeviceStatus }) {
  const turns = useQuery(deviceTurnsQueryOptions(device.id, TURNS_SHOWN));
  const entities = useQuery(entitiesQueryOptions(device.id));
  const events = useQuery(eventsQueryOptions(device.id));
  const reconnect = useReconnectDevice();
  const forget = useForgetConversation(device.id);
  const secure = useSecureDevice();
  const listed = entities.data?.entities ?? [];
  const reports = REPORT_OBJECTS.flatMap(({ objectId, label }) => {
    const entity = listed.find(
      (candidate) => candidate.objectId === objectId && candidate.type !== 'service',
    );
    return entity ? [{ label, value: stateText(entity) }] : [];
  });

  return (
    <div className="space-y-4">
      <section aria-label="Live state" className="rounded-xl border bg-card p-4 shadow-xs">
        <p className="text-base font-semibold">
          <StatusDot tone={CONNECTION_TONE[device.state]}>{CONNECTION_LABELS[device.state]}</StatusDot>
        </p>
        {/* Always mounted: an open repair dialog must outlive the moment without a problem. */}
        <div className={device.problem ? 'mt-1 space-y-2' : 'hidden'}>
          {device.problem && (
            <p className="text-sm font-medium text-destructive">{PROBLEM_LABELS[device.problem]}</p>
          )}
          <ProblemFix device={device} />
        </div>
        <dl className="mt-3 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
          <Row label="Doing">{PIPELINE_LABELS[device.pipeline.state]}</Row>
          <Row label="Security">{device.encryption === 'noise' ? 'Secured' : 'Not secured'}</Row>
          <Row label="Address">{`${device.host}:${device.port}`}</Row>
          <Row label="Node name">{device.nodeName ?? '–'}</Row>
          <Row label="Echo name">{device.info?.friendlyName || device.info?.name || '–'}</Row>
          <Row label="hassmic">{device.info?.version ?? '–'}</Row>
          <Row label="Model">{device.info?.model ?? '–'}</Row>
          <Row label="Features">
            {device.info
              ? [
                  device.info.supportsAnnounce ? 'announcements' : null,
                  device.info.supportsFollowUp ? 'follow-ups' : null,
                ]
                  .filter(Boolean)
                  .join(', ') || '–'
              : '–'}
          </Row>
          <Row label="Connected since">{device.connectedSince ? formatTime(device.connectedSince) : '–'}</Row>
          <Row label="Clock sent">{device.lastTimeSyncAt ? formatTime(device.lastTimeSyncAt) : '–'}</Row>
          <Row label="Reconnects">{device.reconnects}</Row>
        </dl>
        <Button
          type="button"
          variant="outline"
          className="mt-4"
          disabled={reconnect.isPending || !device.enabled}
          onClick={() =>
            reconnect.mutate(device.id, {
              onSuccess: () => toast.success('Reconnecting…'),
              onError: (error) => toast.error(error.message),
            })
          }
        >
          <RefreshCwIcon aria-hidden="true" /> {reconnect.isPending ? 'Reconnecting…' : 'Reconnect'}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="mt-4 ml-2"
          disabled={forget.isPending || !device.hasSession}
          onClick={() =>
            forget.mutate(undefined, {
              onSuccess: () => toast.success('Conversation forgotten.'),
              onError: (error) => toast.error(error.message),
            })
          }
        >
          <EraserIcon aria-hidden="true" /> {forget.isPending ? 'Forgetting…' : 'Forget conversation'}
        </Button>
        {!device.hasKey && device.enabled && device.info?.provisionable && (
          <Button
            type="button"
            variant="outline"
            className="mt-4 ml-2"
            disabled={secure.isPending}
            onClick={() =>
              secure.mutate(device.id, {
                onSuccess: () => toast.success('The connection is secured.'),
                onError: (error) => toast.error(error.message),
              })
            }
          >
            {secure.isPending ? 'Securing…' : 'Secure now'}
          </Button>
        )}
      </section>

      <section aria-label="Echo reports" className="rounded-xl border bg-card p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">What the Echo reports</h2>
          <Link
            to="/echos/$id"
            params={{ id: String(device.id) }}
            search={{ tab: 'settings' }}
            className="text-xs font-medium underline underline-offset-4"
          >
            All settings
          </Link>
        </div>
        {entities.isPending ? (
          <div role="status" aria-busy="true" className="mt-3 space-y-2">
            <span className="sr-only">Loading the Echo’s report…</span>
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
          </div>
        ) : reports.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">
            This Echo does not list the events and sensors Cortecho shows here.
          </p>
        ) : (
          <dl className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            {reports.map((report) => (
              <Row key={report.label} label={report.label}>
                {report.value}
              </Row>
            ))}
          </dl>
        )}
      </section>

      <section aria-label="Recent events" className="rounded-xl border bg-card p-4 shadow-xs">
        <h2 className="font-semibold">Recent events</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Button presses, wake words, sounds and Drop In results, with the time Cortecho heard them. They are
          kept in memory and not stored.
        </p>
        {events.isPending ? (
          <div role="status" aria-busy="true" className="mt-3 space-y-2">
            <span className="sr-only">Loading the Echo’s events…</span>
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
          </div>
        ) : events.isError ? (
          <p role="alert" className="mt-2 text-sm text-destructive">
            Could not load the events: {events.error.message}
            <Button variant="outline" size="sm" className="ml-2" onClick={() => events.refetch()}>
              Try again
            </Button>
          </p>
        ) : (events.data?.events.length ?? 0) === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">No events yet.</p>
        ) : (
          <ul className="mt-2 divide-y text-sm" aria-label="Event log">
            {(events.data?.events ?? []).slice(0, EVENTS_SHOWN).map((event) => (
              <li
                key={`${event.at}-${event.key}`}
                className="flex flex-wrap items-baseline justify-between gap-x-3 py-1"
              >
                <span className="font-medium">{event.name}</span>
                <span className="text-muted-foreground">{event.eventType}</span>
                <span className="ml-auto text-xs text-muted-foreground">{formatTime(event.at)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Test phrase" className="rounded-xl border bg-card p-4 shadow-xs">
        <h2 className="font-semibold">Play a test phrase</h2>
        <div className="mt-2">
          <VoiceTestPhrase
            devices={[device]}
            deviceId={device.id}
            description="Speaks one phrase on this Echo. It saves nothing and needs the selected voice provider to be configured."
          />
        </div>
      </section>

      <section aria-label="Latest turns" className="overflow-hidden rounded-xl border bg-card shadow-xs">
        <h2 className="border-b px-4 py-3 font-semibold">Latest turns on this Echo</h2>
        {turns.isPending ? (
          <div role="status" aria-busy="true" className="space-y-3 p-4">
            <span className="sr-only">Loading turns…</span>
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
          </div>
        ) : turns.isError ? (
          <p role="alert" className="px-4 py-6 text-sm text-destructive">
            Could not load the turns: {turns.error.message}
          </p>
        ) : (
          <TurnsList turns={turns.data ?? []} />
        )}
      </section>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 border-b border-dashed py-1 last:border-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate text-right font-medium">{children}</dd>
    </div>
  );
}
