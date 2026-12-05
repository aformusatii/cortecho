import { type DeviceStatus, type EchoEntity, findMuteSwitch } from '@cortecho/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog.tsx';
import { Button } from '@/components/ui/button.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Switch } from '@/components/ui/switch.tsx';
import { devicesQueryOptions } from '../api/devices.queries.ts';
import {
  useDropIn,
  useEntityCommand,
  useInvalidateDeviceStatus,
  useSetRingLeds,
} from '../api/entities.queries.ts';
import { percent, stateText } from './entity-format.ts';

type CommandMutation = ReturnType<typeof useEntityCommand>;

/** The controls R3-R6 add. Read-only entities keep the M1 state line. */
export function EntityControl({
  entity,
  device,
  entities,
}: {
  entity: EchoEntity;
  device: DeviceStatus;
  entities: EchoEntity[];
}) {
  const command = useEntityCommand(device.id);
  const invalidate = useInvalidateDeviceStatus(device.id);
  const error = command.error?.message ?? null;

  return (
    <div className="flex w-full flex-col items-stretch gap-1 sm:w-auto sm:items-end">
      {entity.type === 'switch' && <SwitchControl entity={entity} command={command} />}
      {entity.type === 'number' && <NumberControl entity={entity} command={command} />}
      {entity.type === 'select' && <SelectControl entity={entity} command={command} />}
      {entity.type === 'light' && <LightControl entity={entity} command={command} />}
      {entity.type === 'media_player' && (
        <MediaControl entity={entity} entities={entities} command={command} />
      )}
      {entity.type === 'button' && (
        <ButtonControl entity={entity} device={device} command={command} onFactoryReset={invalidate} />
      )}
      {entity.type === 'update' && <UpdateControl entity={entity} device={device} command={command} />}
      {entity.type === 'service' && entity.objectId === 'drop_in' && (
        <DropInControl device={device} entities={entities} />
      )}
      {entity.type === 'service' && entity.objectId === 'light_ring_leds' && (
        <RingLedsControl entity={entity} device={device} entities={entities} />
      )}
      {entity.type === 'service' &&
        entity.objectId !== 'drop_in' &&
        entity.objectId !== 'light_ring_leds' && (
          <span className="text-sm text-muted-foreground">{stateText(entity)}</span>
        )}
      {error && (
        <p role="alert" className="text-right text-xs font-medium text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/** R3: what a control shows is always the Echo's reported state. */
function SwitchControl({
  entity,
  command,
}: {
  entity: Extract<EchoEntity, { type: 'switch' }>;
  command: CommandMutation;
}) {
  return (
    <Switch
      aria-label={entity.name}
      checked={entity.state === true}
      disabled={command.isPending || entity.state === null}
      onCheckedChange={(state) => command.mutate({ key: entity.key, command: { type: 'switch', state } })}
    />
  );
}

function NumberControl({
  entity,
  command,
}: {
  entity: Extract<EchoEntity, { type: 'number' }>;
  command: CommandMutation;
}) {
  return (
    <NumericField
      label={entity.name}
      value={entity.state}
      min={entity.min}
      max={entity.max}
      step={entity.step}
      unit={entity.unit}
      disabled={command.isPending}
      onCommit={(value) => command.mutate({ key: entity.key, command: { type: 'number', value } })}
    />
  );
}

function SelectControl({
  entity,
  command,
}: {
  entity: Extract<EchoEntity, { type: 'select' }>;
  command: CommandMutation;
}) {
  return (
    <select
      aria-label={entity.name}
      className="h-9 w-full min-w-40 rounded-md border bg-background px-2 text-sm disabled:opacity-60 sm:w-auto"
      value={entity.state ?? ''}
      disabled={command.isPending || entity.state === null}
      onChange={(event) =>
        command.mutate({
          key: entity.key,
          command: { type: 'select', option: event.target.value },
        })
      }
    >
      {entity.state === null && <option value="">Unknown</option>}
      {entity.options.map((option) => (
        <option key={option} value={option}>
          {option}
        </option>
      ))}
    </select>
  );
}

function LightControl({
  entity,
  command,
}: {
  entity: Extract<EchoEntity, { type: 'light' }>;
  command: CommandMutation;
}) {
  const state = entity.state;
  const disabled = command.isPending || state === null;
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
      <Switch
        aria-label={entity.name}
        checked={state?.on === true}
        disabled={disabled}
        onCheckedChange={(on) => command.mutate({ key: entity.key, command: { type: 'light', state: on } })}
      />
      <div className="flex items-center gap-2">
        <span className="text-xs text-muted-foreground">Brightness</span>
        <NumericField
          label={`${entity.name} brightness`}
          value={state === null ? null : Math.round(state.brightness * 100)}
          min={0}
          max={100}
          step={1}
          unit="%"
          disabled={disabled}
          onCommit={(value) =>
            command.mutate({
              key: entity.key,
              command: { type: 'light', state: true, brightness: value / 100 },
            })
          }
        />
      </div>
      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        <span>Colour</span>
        <input
          type="color"
          aria-label={`${entity.name} colour`}
          className="h-8 w-10 cursor-pointer rounded border bg-background p-0.5 disabled:opacity-50"
          value={state ? rgbHex(state) : '#ffffff'}
          disabled={disabled}
          onChange={(event) => {
            const rgb = hexRgb(event.target.value);
            command.mutate({
              key: entity.key,
              command: { type: 'light', state: true, rgb, colorMode: 35 },
            });
          }}
        />
      </label>
    </div>
  );
}

function MediaControl({
  entity,
  entities,
  command,
}: {
  entity: Extract<EchoEntity, { type: 'media_player' }>;
  entities: EchoEntity[];
  command: CommandMutation;
}) {
  const [mediaUrl, setMediaUrl] = useState('');
  const [announcement, setAnnouncement] = useState(false);
  const state = entity.state;
  const disabled = command.isPending || state === null;
  // Home Assistant writes the Echo's mute switch, which hassmic acts on; the
  // media player's own mute command only exists on newer hassmic builds. The
  // same lookup serves the R7 voice tool.
  const muteSwitch = findMuteSwitch(entities) ?? undefined;
  const muted = muteSwitch ? muteSwitch.state === true : (state?.muted ?? false);

  function setMuted(next: boolean) {
    if (muteSwitch) {
      command.mutate({ key: muteSwitch.key, command: { type: 'switch', state: next } });
      return;
    }
    command.mutate({
      key: entity.key,
      command: { type: 'media_player', command: next ? 'mute' : 'unmute' },
    });
  }

  function play() {
    const url = mediaUrl.trim();
    if (!url) return;
    command.mutate({
      key: entity.key,
      command: { type: 'media_player', mediaUrl: url, announcement },
    });
  }

  return (
    <div className="flex w-full flex-col items-stretch gap-2 sm:max-w-xl sm:items-end">
      <p className="text-xs text-muted-foreground" aria-live="off">
        {state
          ? `${state.state === 2 ? 'Playing' : 'Idle'} · ${percent(state.volume)}${muted ? ' · muted' : ''}`
          : 'Unknown'}
      </p>
      <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
        <NumericField
          label={`${entity.name} volume`}
          value={state === null ? null : Math.round(state.volume * 100)}
          min={0}
          max={100}
          step={1}
          unit="%"
          disabled={disabled}
          onCommit={(value) =>
            command.mutate({
              key: entity.key,
              command: { type: 'media_player', volume: value / 100 },
            })
          }
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => setMuted(!muted)}
        >
          {muted ? 'Unmute' : 'Mute'}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled || (state?.state ?? 1) === 1}
          onClick={() =>
            command.mutate({ key: entity.key, command: { type: 'media_player', command: 'stop' } })
          }
        >
          Stop
        </Button>
      </div>
      <div className="flex w-full flex-col gap-2 sm:flex-row sm:items-center">
        <Input
          type="url"
          inputMode="url"
          aria-label={`${entity.name} URL`}
          placeholder="http://…/audio.wav"
          className="h-9 min-w-0 flex-1"
          value={mediaUrl}
          disabled={command.isPending}
          onChange={(event) => setMediaUrl(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              play();
            }
          }}
        />
        <div className="flex items-center justify-end gap-2">
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={announcement}
              disabled={command.isPending}
              onChange={(event) => setAnnouncement(event.target.checked)}
            />
            Announcement
          </label>
          <Button
            type="button"
            size="sm"
            disabled={command.isPending || mediaUrl.trim() === ''}
            onClick={play}
          >
            Play
          </Button>
        </div>
      </div>
    </div>
  );
}

function ButtonControl({
  entity,
  device,
  command,
  onFactoryReset,
}: {
  entity: Extract<EchoEntity, { type: 'button' }>;
  device: DeviceStatus;
  command: CommandMutation;
  onFactoryReset: () => void;
}) {
  const send = (onSuccess?: () => void) =>
    command.mutate({ key: entity.key, command: { type: 'button' } }, onSuccess ? { onSuccess } : undefined);

  if (entity.objectId === 'restart' || entity.objectId === 'factory_reset') {
    const factory = entity.objectId === 'factory_reset';
    return (
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button
            type="button"
            size="sm"
            variant={factory ? 'destructive' : 'outline'}
            disabled={command.isPending}
          >
            {entity.name}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {factory ? `Factory reset ${device.name}?` : `Restart ${device.name}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {factory
                ? 'The Echo forgets everything, including its Wi-Fi networks and its key, and starts setup again. You will need to set it up again and then secure it here.'
                : 'The Echo restarts and drops its link for about a minute.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() =>
                send(() => {
                  if (factory) {
                    onFactoryReset();
                    toast.success('Factory reset sent. Set the Echo up again, then secure it here.');
                  } else {
                    toast.success(`Restarting ${device.name}…`);
                  }
                })
              }
              disabled={command.isPending}
            >
              {command.isPending ? 'Sending…' : factory ? 'Factory reset' : 'Restart'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  }

  return (
    <Button type="button" size="sm" variant="outline" disabled={command.isPending} onClick={() => send()}>
      {command.isPending ? 'Sending…' : entity.name}
    </Button>
  );
}

function UpdateControl({
  entity,
  device,
  command,
}: {
  entity: Extract<EchoEntity, { type: 'update' }>;
  device: DeviceStatus;
  command: CommandMutation;
}) {
  const state = entity.state;
  const plaintext = device.encryption !== 'noise';
  const upToDate = state !== null && state.currentVersion === state.latestVersion;
  const installDisabled = command.isPending || state === null || upToDate || plaintext;
  const reason = plaintext
    ? 'Installing firmware needs the encrypted link. Secure this Echo first.'
    : upToDate
      ? 'The Echo already runs the latest version.'
      : null;

  return (
    <div className="flex w-full flex-col items-stretch gap-2 text-left sm:max-w-xl">
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-sm">
        <dt className="text-muted-foreground">Installed</dt>
        <dd className="font-medium">{state?.currentVersion || '—'}</dd>
        <dt className="text-muted-foreground">Latest</dt>
        <dd className="font-medium">{state?.latestVersion || '—'}</dd>
        {state?.title && (
          <>
            <dt className="text-muted-foreground">Title</dt>
            <dd>{state.title}</dd>
          </>
        )}
      </dl>
      {state?.releaseSummary && <p className="text-xs text-muted-foreground">{state.releaseSummary}</p>}
      {state?.releaseUrl && (
        <a
          className="text-xs font-medium underline underline-offset-4"
          href={state.releaseUrl}
          target="_blank"
          rel="noreferrer"
        >
          Release notes
        </a>
      )}
      {state?.inProgress && (
        <div className="space-y-1" role="status" aria-live="polite">
          <div
            className="h-2 w-full overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(state.progress)}
            aria-label="Firmware install progress"
          >
            <div
              className="h-full bg-primary transition-all"
              style={{ width: `${Math.round(state.progress)}%` }}
            />
          </div>
          <p className="text-xs text-muted-foreground">Installing {Math.round(state.progress)}%</p>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={command.isPending || state === null}
          onClick={() => command.mutate({ key: entity.key, command: { type: 'update', action: 'check' } })}
        >
          Check for updates
        </Button>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button type="button" size="sm" disabled={installDisabled}>
              Install
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Install firmware {state?.latestVersion}?</AlertDialogTitle>
              <AlertDialogDescription>
                This installs {state?.latestVersion} on {device.name}, which now runs {state?.currentVersion}.
                The Echo restarts when the install finishes.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={() =>
                  command.mutate({
                    key: entity.key,
                    command: { type: 'update', action: 'install' },
                  })
                }
                disabled={command.isPending}
              >
                {command.isPending ? 'Starting…' : 'Install'}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
      {reason && <p className="text-right text-xs text-muted-foreground">{reason}</p>}
    </div>
  );
}

/**
 * R11: Drop In on another Echo, by its name. The manager sends the target's
 * node name over this Echo's keyed link; the state shown is the Echo's own
 * `drop_in`/`drop_in_with` report, never an optimistic one.
 */
function DropInControl({ device, entities }: { device: DeviceStatus; entities: EchoEntity[] }) {
  const devices = useQuery(devicesQueryOptions());
  const dropIn = useDropIn(device.id);
  const [target, setTarget] = useState('');
  const plaintext = device.encryption !== 'noise';
  const targets = (devices.data ?? []).filter(
    (candidate) => candidate.id !== device.id && candidate.enabled && candidate.nodeName !== null,
  );
  // `drop_in` is both a service and a text sensor: the state is the text sensor.
  const state = entities.find(
    (candidate) => candidate.objectId === 'drop_in' && candidate.type === 'text_sensor',
  );
  const peer = entities.find((candidate) => candidate.objectId === 'drop_in_with');
  const stateLabel =
    state?.type === 'text_sensor' && state.state
      ? state.state === 'connected' && peer?.type === 'text_sensor' && peer.state
        ? `Connected to ${peer.state}`
        : state.state
      : 'Idle';
  const disabled = dropIn.isPending || plaintext || targets.length === 0;

  return (
    <div className="flex w-full flex-col items-stretch gap-2 sm:w-auto sm:items-end">
      <p className="text-xs text-muted-foreground" aria-live="polite">
        {stateLabel}
      </p>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <select
          aria-label="Drop In target"
          className="h-9 min-w-40 rounded-md border bg-background px-2 text-sm disabled:opacity-60"
          value={target}
          disabled={dropIn.isPending || plaintext || targets.length === 0}
          onChange={(event) => setTarget(event.target.value)}
        >
          <option value="">{targets.length === 0 ? 'No other Echo' : 'Choose an Echo'}</option>
          {targets.map((candidate) => (
            <option key={candidate.id} value={candidate.name}>
              {candidate.name}
            </option>
          ))}
        </select>
        <Button
          type="button"
          size="sm"
          disabled={disabled || target === ''}
          onClick={() =>
            dropIn.mutate(
              { target },
              {
                onSuccess: (result) => toast.success(`Calling ${result.target}…`),
                onError: (error) => toast.error(error.message),
              },
            )
          }
        >
          {dropIn.isPending ? 'Calling…' : 'Call'}
        </Button>
      </div>
      {plaintext ? (
        <p className="text-right text-xs text-muted-foreground">
          Drop In needs the encrypted link. Secure this Echo first.
        </p>
      ) : targets.length === 0 ? (
        <p className="text-right text-xs text-muted-foreground">Add another Echo to call it.</p>
      ) : null}
      {dropIn.isError && (
        <p role="alert" className="text-right text-xs text-destructive">
          {dropIn.error.message}
        </p>
      )}
    </div>
  );
}

/** R11: one colour per LED, from the fill's start; the per-LED feature lists the service. */
function RingLedsControl({
  entity,
  device,
  entities,
}: {
  entity: Extract<EchoEntity, { type: 'service' }>;
  device: DeviceStatus;
  entities: EchoEntity[];
}) {
  const setLeds = useSetRingLeds(device.id);
  const rotation = entities.find((candidate) => candidate.objectId === 'light_ring_rotation');
  const count = rotation?.type === 'number' ? Math.max(1, Math.min(24, Math.round(rotation.max + 1))) : 12;
  const light = entities.find((candidate) => candidate.objectId === 'light_ring');
  const initial = light?.type === 'light' && light.state ? rgbHex(light.state) : '#ffffff';
  const [open, setOpen] = useState(false);
  const [colors, setColors] = useState<string[]>(() => Array.from({ length: count }, () => initial));

  useEffect(() => {
    if (open) setColors(Array.from({ length: count }, () => initial));
  }, [open, count, initial]);

  function apply() {
    setLeds.mutate(
      { colors },
      {
        onSuccess: () => {
          setOpen(false);
          toast.success('Ring colours sent.');
        },
        onError: (error) => toast.error(error.message),
      },
    );
  }

  return (
    <>
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
        Set LEDs
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{entity.name}</DialogTitle>
            <DialogDescription>
              One colour per LED, from where the fill starts. Dark LEDs stay off.
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
            {colors.map((color, index) => (
              // LED order is the identity here; the list never reorders.
              // biome-ignore lint/suspicious/noArrayIndexKey: LED position is the key
              <div key={index} className="flex flex-col items-center gap-1">
                <input
                  type="color"
                  aria-label={`LED ${index + 1}`}
                  className="h-9 w-full cursor-pointer rounded border bg-background p-0.5 disabled:opacity-50"
                  value={color === '' ? '#000000' : color}
                  disabled={setLeds.isPending}
                  onChange={(event) =>
                    setColors((previous) =>
                      previous.map((value, position) => (position === index ? event.target.value : value)),
                    )
                  }
                />
                <button
                  type="button"
                  aria-label={`LED ${index + 1} dark`}
                  className="text-[10px] text-muted-foreground underline-offset-2 hover:underline"
                  disabled={setLeds.isPending}
                  onClick={() =>
                    setColors((previous) =>
                      previous.map((value, position) => (position === index ? '' : value)),
                    )
                  }
                >
                  Off
                </button>
              </div>
            ))}
          </div>
          {setLeds.error && (
            <p role="alert" className="text-sm text-destructive">
              {setLeds.error.message}
            </p>
          )}
          <DialogFooter className="flex-wrap">
            <Button
              type="button"
              variant="outline"
              disabled={setLeds.isPending}
              onClick={() => setColors(Array.from({ length: count }, () => ''))}
            >
              All dark
            </Button>
            <Button type="button" disabled={setLeds.isPending} onClick={apply}>
              {setLeds.isPending ? 'Sending…' : 'Apply'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * A range plus a numeric field, both in the Echo's own bounds. Only the value
 * the Echo reports is shown once a write returns; while dragging, a local
 * draft keeps the thumb under the finger.
 */
function NumericField({
  label,
  value,
  min,
  max,
  step,
  unit,
  disabled,
  onCommit,
}: {
  label: string;
  value: number | null;
  min: number;
  max: number;
  step: number;
  unit: string | null;
  disabled: boolean;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState(value === null ? '' : String(value));
  useEffect(() => {
    setDraft(value === null ? '' : String(value));
  }, [value]);

  const parsed = draft.trim() === '' ? Number.NaN : Number(draft);
  const shown = Number.isFinite(parsed) ? parsed : null;

  function reset() {
    setDraft(value === null ? '' : String(value));
  }

  function commit() {
    if (value === null) return;
    if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
      reset();
      return;
    }
    if (Math.abs(parsed - value) < 1e-9) return;
    onCommit(parsed);
  }

  return (
    <div className="flex items-center justify-end gap-2">
      <input
        type="range"
        aria-label={label}
        className="w-28 accent-primary sm:w-40"
        min={min}
        max={max}
        step={step}
        value={shown ?? min}
        disabled={disabled || value === null}
        onChange={(event) => setDraft(event.target.value)}
        onPointerUp={commit}
        onKeyUp={commit}
      />
      <Input
        type="number"
        aria-label={`${label} value`}
        className="h-9 w-20 text-right tabular-nums"
        min={min}
        max={max}
        step={step}
        value={draft}
        disabled={disabled || value === null}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit();
        }}
      />
      <span className="w-8 text-xs text-muted-foreground">{unit ?? ''}</span>
    </div>
  );
}

function rgbHex(state: { red: number; green: number; blue: number }): string {
  const channel = (value: number) =>
    Math.max(0, Math.min(255, Math.round(value * 255)))
      .toString(16)
      .padStart(2, '0');
  return `#${channel(state.red)}${channel(state.green)}${channel(state.blue)}`;
}

function hexRgb(hex: string): { r: number; g: number; b: number } {
  return {
    r: Number.parseInt(hex.slice(1, 3), 16) / 255,
    g: Number.parseInt(hex.slice(3, 5), 16) / 255,
    b: Number.parseInt(hex.slice(5, 7), 16) / 255,
  };
}
