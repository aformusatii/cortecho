import {
  type EchoTimer,
  type EchoTimersDocument,
  TIMER_LIMITS,
  type TimerCommand,
  type TimerCommandAction,
  type TimerStart,
} from '@cortecho/shared';
import { AppError } from '../../lib/errors.ts';
import type { JsonSchema, ToolEntry, ToolSnapshotInput, ToolSource } from '../registry.ts';

/** One Echo as the timer tool needs it; DeviceManager satisfies this structurally. */
export type TimerDevices = {
  listDevices(): { id: number; name: string }[];
  timerDocument(deviceId: number): EchoTimersDocument;
  startTimer(deviceId: number, input: TimerStart): EchoTimer;
  timerCommand(deviceId: number, timerId: string, command: TimerCommand): EchoTimer | null;
  stopTimerRinging(deviceId: number): Promise<{ ringing: boolean }>;
};

export type TimerToolOptions = { devices: TimerDevices };

const ACTIONS = [
  'start',
  'cancel',
  'cancel_all',
  'pause',
  'resume',
  'add_time',
  'remove_time',
  'status',
  'stop_ringing',
] as const;

const PARAMETERS: JsonSchema = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ACTIONS },
    duration_seconds: {
      type: 'number',
      description: 'For start: the timer length in seconds (1 to 86400).',
    },
    name: {
      type: 'string',
      description:
        'For start: an optional name. For other actions: the name (or id) of the timer; omit when only one exists.',
    },
    seconds: {
      type: 'number',
      description: 'For add_time or remove_time: how many seconds to add or remove.',
    },
  },
  required: ['action'],
  additionalProperties: false,
};

type Snapshot = { document: EchoTimersDocument; deviceName: string };

/**
 * R8: the voice agent's timers, as Home Assistant's Assist has them. The
 * timers themselves live in Cortecho's memory, so they are not an Echo entity
 * and no Expose switch applies; the tool is offered to the speaking Echo, the
 * one whose link rings. A bare "stop" is hassmic's own stop word and never
 * reaches this tool.
 */
export function timerSource({ devices }: TimerToolOptions): ToolSource {
  return {
    id: 'plugins',
    snapshot({ deviceId }: ToolSnapshotInput): ToolEntry[] {
      if (deviceId === null) return [];
      const document = devices.timerDocument(deviceId);
      if (!document.supported || !document.connected) return [];
      const deviceName = devices.listDevices().find((device) => device.id === deviceId)?.name ?? 'this Echo';
      const snapshot: Snapshot = { document, deviceName };
      return [
        {
          name: 'timer',
          description: buildDescription(snapshot),
          parameters: PARAMETERS,
          source: 'plugins',
          handler: async (args) => handle(args, devices, deviceId, snapshot),
        },
      ];
    },
  };
}

async function handle(
  args: Record<string, unknown>,
  devices: TimerDevices,
  deviceId: number,
  snapshot: Snapshot,
): Promise<unknown> {
  const { document, deviceName } = snapshot;
  const action = String(args.action ?? '');
  if (!(ACTIONS as readonly string[]).includes(action)) {
    throw new Error(`Unknown action "${action}". Use one of: ${ACTIONS.join(', ')}.`);
  }
  const query = args.name === undefined || args.name === null ? undefined : args.name;
  if (action === 'status') {
    const timers = query === undefined ? document.timers : [oneTimer(document.timers, query, deviceName)];
    return { device: deviceName, timers, ringing: document.ringing };
  }
  if (action === 'cancel_all') {
    const cancelled: EchoTimer[] = [];
    for (const timer of document.timers) {
      try {
        devices.timerCommand(deviceId, timer.id, { action: 'cancel' });
        cancelled.push(timer);
      } catch (error) {
        // A timer that finished meanwhile is already gone, not a failure.
        if (!(error instanceof AppError && error.code === 'NOT_FOUND')) throw error;
      }
    }
    return { device: deviceName, cancelled };
  }
  if (action === 'stop_ringing') {
    // Always press the Echo's stop button: the ring may have started after
    // this turn's snapshot; the button is harmless when nothing rings.
    const result = await devices.stopTimerRinging(deviceId);
    return { device: deviceName, ringing: false, stopped: result.ringing === false };
  }
  if (action === 'start') {
    const seconds = integerArg(args.duration_seconds, 'duration_seconds', deviceName);
    const name = nameArg(args.name);
    return {
      device: deviceName,
      timer: devices.startTimer(deviceId, { seconds, ...(name === undefined ? {} : { name }) }),
    };
  }

  const timer = oneTimer(document.timers, query, deviceName);
  if ((action === 'add_time' || action === 'remove_time') && args.seconds === undefined) {
    throw new Error('Say how many seconds to add or remove.');
  }
  const seconds = args.seconds === undefined ? undefined : integerArg(args.seconds, 'seconds', deviceName);
  const command: TimerCommand = {
    action: action as TimerCommandAction,
    ...(seconds === undefined ? {} : { seconds }),
  };
  const updated = devices.timerCommand(deviceId, timer.id, command);
  if (action === 'cancel') return { device: deviceName, cancelled: timer };
  return { device: deviceName, timer: updated };
}

function buildDescription({ document, deviceName }: Snapshot): string {
  const lines = [
    `Controls the timers on ${deviceName}. Cortecho runs them in memory: a restart loses them.`,
    'Start with duration_seconds (1 to 86400) and an optional name. Address a timer by name (or id); omit it when only one exists. "seconds" is the time to add or remove. An unnamed timer is addressed by its length ("5 minutes"). stop_ringing silences a ringing timer; cancel_all cancels every timer. When several timers match and none is named, ask which one.',
    `Now: ${document.timers.length === 0 ? 'none' : document.timers.map(timerLabel).join('; ')}.`,
    `Ringing: ${document.ringing.active ? document.ringing.names.join(', ') || 'a timer' : 'none'}.`,
  ];
  return lines.join('\n');
}

function timerLabel(timer: EchoTimer): string {
  const name = timer.name ? `"${timer.name}"` : `the ${formatSeconds(timer.createdSeconds)} timer`;
  const left = timer.active
    ? `${formatSeconds(timer.remainingSeconds)} left`
    : `paused at ${formatSeconds(timer.remainingSeconds)}`;
  return `${name} (${left}, set for ${formatSeconds(timer.createdSeconds)})`;
}

function listTimers(timers: EchoTimer[]): string {
  if (timers.length === 0) return 'none';
  return timers.map((timer) => timer.name || `the ${formatSeconds(timer.createdSeconds)} timer`).join(', ');
}

/** Exactly one filter match, or a message the model can turn into a question. */
function oneTimer(timers: EchoTimer[], query: unknown, deviceName: string): EchoTimer {
  if (timers.length === 0) throw new Error(`No timers are running on ${deviceName}.`);
  if (query === undefined) {
    if (timers.length === 1) return timers[0] as EchoTimer;
    throw new Error(`Several timers are running on ${deviceName}: ${listTimers(timers)}. Say which one.`);
  }
  const text = String(query);
  const matches = matchTimers(timers, text);
  if (matches.length === 1) return matches[0] as EchoTimer;
  if (matches.length === 0) {
    throw new Error(`No timer matches "${text}". Running: ${listTimers(timers)}.`);
  }
  throw new Error(`Several timers match "${text}": ${listTimers(matches)}. Say which one.`);
}

function matchTimers(timers: EchoTimer[], query: string): EchoTimer[] {
  const wanted = normalize(query);
  if (!wanted) return [];
  const byId = timers.filter((timer) => {
    const id = timer.id.toLowerCase();
    return id === wanted || id.startsWith(wanted);
  });
  if (byId.length > 0) return byId;
  const byName = timers.filter((timer) => normalize(timer.name) === wanted);
  if (byName.length > 0) return byName;
  const seconds = parseSecondsPhrase(query);
  if (seconds !== null) {
    const byDuration = timers.filter(
      (timer) => timer.createdSeconds === seconds || timer.totalSeconds === seconds,
    );
    if (byDuration.length > 0) return byDuration;
  }
  return timers.filter((timer) => {
    const name = normalize(timer.name);
    return name.length > 0 && (name.includes(wanted) || wanted.includes(name));
  });
}

/** "pasta timer" addresses "pasta"; the suffix is how people ask, not a name. */
function normalize(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/\s+timer$/, '');
}

/** "5 minutes", "90 s", a bare "300"; null when it is not a duration phrase. */
function parseSecondsPhrase(value: string): number | null {
  const text = value.trim().toLowerCase();
  if (/^\d+$/.test(text)) return Number(text);
  const pattern = /(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/g;
  const parts = [...text.matchAll(pattern)];
  if (parts.length === 0) return null;
  const leftover = text.replace(pattern, '').replace(/[\s,and]+/g, '');
  if (leftover.length > 0) return null;
  let total = 0;
  for (const part of parts) {
    const amount = Number(part[1]);
    const unit = part[2] ?? '';
    total += amount * (unit.startsWith('h') ? 3600 : unit.startsWith('m') ? 60 : 1);
  }
  return Math.round(total);
}

function integerArg(value: unknown, field: string, deviceName: string): number {
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(number) || number < TIMER_LIMITS.minSeconds || number > TIMER_LIMITS.maxSeconds) {
    throw new Error(
      `${field} must be a whole number of seconds on ${deviceName} (${TIMER_LIMITS.minSeconds} to ${TIMER_LIMITS.maxSeconds}).`,
    );
  }
  return number;
}

function nameArg(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  const name = String(value).trim();
  if (name.length === 0) return undefined;
  if (name.length > TIMER_LIMITS.maxName) {
    throw new Error(`A timer name can be at most ${TIMER_LIMITS.maxName} characters.`);
  }
  return name;
}

function formatSeconds(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  if (hours > 0) return `${hours} h ${minutes} min`;
  if (minutes > 0) return rest > 0 ? `${minutes} min ${rest} s` : `${minutes} min`;
  return `${rest} s`;
}
