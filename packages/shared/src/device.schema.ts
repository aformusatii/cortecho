import { z } from 'zod';
import type {
  EchoConnectionState,
  EchoEncryption,
  EchoInfo,
  EchoProblem,
  PipelineState,
} from './voice.schema.ts';

// ---------------------------------------------------------------------------
// The contract for the devices API (features/devices/devices.routes.ts).
// A device key is write-only: no response contains it, only `hasKey`.
// ---------------------------------------------------------------------------

export const DEVICE_KINDS = ['echo', 'test'] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

/** The longest prompt an Echo may carry (spec §8.3). */
export const MAX_DEVICE_PROMPT_LENGTH = 4000;

const nameField = z.string().trim().min(1, 'Enter a name.').max(80, 'Use at most 80 characters.');
const hostField = z.string().trim().min(1, 'Enter an address.').max(253, 'Use at most 253 characters.');
const portField = z.number().int().min(1, 'Use a port between 1 and 65535.').max(65535);
const apiKeyField = z.string().trim().min(1).max(200);
const promptField = z
  .string()
  .max(MAX_DEVICE_PROMPT_LENGTH, `Use at most ${MAX_DEVICE_PROMPT_LENGTH} characters.`);

export const deviceCreateSchema = z.object({
  name: nameField,
  kind: z.enum(DEVICE_KINDS).default('echo'),
  host: hostField,
  port: portField.default(26053),
  /** Absent or null = a plaintext link. */
  apiKey: apiKeyField.nullish(),
  enabled: z.boolean().default(true),
  prompt: promptField.default(''),
});
export type DeviceCreate = z.input<typeof deviceCreateSchema>;

/** Every field optional. `apiKey: null` clears the key; absent keeps it. */
export const deviceUpdateSchema = z.object({
  name: nameField.optional(),
  kind: z.enum(DEVICE_KINDS).optional(),
  host: hostField.optional(),
  port: portField.optional(),
  apiKey: apiKeyField.nullable().optional(),
  enabled: z.boolean().optional(),
  prompt: promptField.optional(),
  /** R10: may this Echo ask Cortecho to perform the Home Assistant actions it sends? */
  allowHomeAssistantActions: z.boolean().optional(),
});
export type DeviceUpdate = z.infer<typeof deviceUpdateSchema>;

/** POST /api/devices/probe: what answers at this address, and what key state it is in. */
export const deviceProbeSchema = z.object({
  host: hostField,
  port: portField.default(26053),
  /** A pasted key, to check it against an Echo someone else secured. */
  apiKey: apiKeyField.optional(),
});
export type DeviceProbe = z.infer<typeof deviceProbeSchema>;

/** POST /api/devices/adopt: connect, secure with a generated key, and add the Echo. */
export const deviceAdoptSchema = z.object({
  host: hostField,
  port: portField.default(26053),
  /** Absent: the Echo's friendly name, made unique. */
  name: nameField.optional(),
  kind: z.enum(DEVICE_KINDS).default('echo'),
  /** Only for an Echo that already has a key (set by another app): use this one instead of SetKey. */
  apiKey: apiKeyField.optional(),
});
export type DeviceAdopt = z.infer<typeof deviceAdoptSchema>;

/**
 * 'none'   the Echo has no key (plaintext works, or the zero-PSK handshake does)
 * 'set'    the Echo has a key and we could not prove it is the one we were given
 * 'matches' the given key completed the Noise handshake
 */
export const ECHO_KEY_STATES = ['none', 'set', 'matches'] as const;
export type EchoKeyState = (typeof ECHO_KEY_STATES)[number];

export type EchoProbeFailureCode = 'unreachable' | 'not-esphome' | 'timeout';

export type EchoProbeSuccess = {
  reachable: true;
  /** null = the feature flags were needed but are unreadable without the Echo's key. */
  isVoiceAssistant: boolean | null;
  nodeName: string | null;
  /** 12 lower-case hex (the Echo's identity, spec §1.2 S3). */
  mac: string | null;
  friendlyName: string | null;
  model: string | null;
  keyState: EchoKeyState;
};

export type EchoProbeFailure = { reachable: false; code: EchoProbeFailureCode };

/** The result of a probe never contains the key it was given. */
export type EchoProbeResult = EchoProbeSuccess | EchoProbeFailure;

export const deviceSettingsPatchSchema = z.object({
  /** The settings version the form was loaded with; a stale value gets 409. */
  version: z.number().int().min(0),
  /** key → new value, or null to inherit the global value again. */
  changes: z.record(z.string(), z.unknown()),
});
export type DeviceSettingsPatch = z.infer<typeof deviceSettingsPatchSchema>;

/** One Echo as the UI sees it: no key, plus its live connection state. */
export type DeviceStatus = {
  id: number;
  name: string;
  kind: DeviceKind;
  host: string;
  port: number;
  enabled: boolean;
  prompt: string;
  /** hassmic's node name, learned at the first connect. */
  nodeName: string | null;
  /** R10: may this Echo ask Cortecho to perform the Home Assistant actions it sends? Off by default. */
  allowHomeAssistantActions: boolean;
  /** hassmic's DeviceInfo MAC as 12 lower-case hex, learned at the first connect. */
  mac: string | null;
  hasKey: boolean;
  /** 'disabled' when the device is disabled. */
  state: EchoConnectionState;
  /** From hasKey: a Noise link needs the key. */
  encryption: EchoEncryption;
  /** The manager's problem wins over the client's. */
  problem: EchoProblem | null;
  connectedSince: string | null;
  lastPongAt: string | null;
  reconnects: number;
  lastTimeSyncAt: string | null;
  info: EchoInfo | null;
  pipeline: { state: PipelineState };
  /** True when the Echo has a live conversation (memory, possibly a pending confirm). */
  hasSession: boolean;
  /** How many setting keys this Echo overrides. */
  overrideCount: number;
};

/** GET /api/devices/:id/settings: the overlays and the resolved values (no secrets). */
export type DeviceSettingsDocument = {
  version: number;
  overrides: Record<string, unknown>;
  effective: Record<string, unknown>;
};

/** POST /api/devices/:id/test-sound (spec §7.5): the chime the Echo was given. */
export type TestSoundResult = {
  /** The Echo fetched the chime from the reply endpoint. */
  downloaded: boolean;
  /** The Echo sent AnnounceFinished{success:true}. */
  finished: boolean;
  /** The URL the Echo was given (a current reply id). */
  url: string;
};

// ---------------------------------------------------------------------------
// The Echo's own entities (R1): live from hassmic, never stored in SQLite.
// One discriminated union so later milestones can add commands by type.
// ---------------------------------------------------------------------------

export const ECHO_ENTITY_CATEGORIES = ['none', 'config', 'diagnostic'] as const;
export type EchoEntityCategory = (typeof ECHO_ENTITY_CATEGORIES)[number];

export const ECHO_ENTITY_TYPES = [
  'binary_sensor',
  'sensor',
  'text_sensor',
  'switch',
  'number',
  'select',
  'button',
  'light',
  'media_player',
  'update',
  'event',
  'service',
] as const;
export type EchoEntityType = (typeof ECHO_ENTITY_TYPES)[number];

/** Fields every entity carries. `key` is the ESPHome key (identity, even for duplicate object ids). */
const entityBase = {
  key: z.number().int().nonnegative(),
  objectId: z.string(),
  name: z.string(),
  icon: z.string().nullable(),
  entityCategory: z.enum(ECHO_ENTITY_CATEGORIES),
  deviceClass: z.string().nullable(),
  disabledByDefault: z.boolean(),
  /** `sendspin_pairing_token`: the state is null in the list until explicitly revealed. */
  secret: z.boolean(),
};

export const echoLightStateSchema = z.object({
  on: z.boolean(),
  brightness: z.number(),
  colorMode: z.number().int(),
  colorBrightness: z.number(),
  red: z.number(),
  green: z.number(),
  blue: z.number(),
  effect: z.string(),
});
export type EchoLightState = z.infer<typeof echoLightStateSchema>;

export const echoMediaPlayerStateSchema = z.object({
  state: z.number().int(),
  volume: z.number(),
  muted: z.boolean(),
});
export type EchoMediaPlayerState = z.infer<typeof echoMediaPlayerStateSchema>;

export const echoUpdateStateSchema = z.object({
  inProgress: z.boolean(),
  hasProgress: z.boolean(),
  progress: z.number(),
  currentVersion: z.string(),
  latestVersion: z.string(),
  title: z.string(),
  releaseSummary: z.string(),
  releaseUrl: z.string(),
});
export type EchoUpdateState = z.infer<typeof echoUpdateStateSchema>;

export const echoBinarySensorEntitySchema = z.object({
  ...entityBase,
  type: z.literal('binary_sensor'),
  state: z.boolean().nullable(),
});

export const echoSensorEntitySchema = z.object({
  ...entityBase,
  type: z.literal('sensor'),
  unit: z.string().nullable(),
  state: z.number().nullable(),
});

export const echoTextSensorEntitySchema = z.object({
  ...entityBase,
  type: z.literal('text_sensor'),
  state: z.string().nullable(),
});

export const echoSwitchEntitySchema = z.object({
  ...entityBase,
  type: z.literal('switch'),
  state: z.boolean().nullable(),
});

export const echoNumberEntitySchema = z.object({
  ...entityBase,
  type: z.literal('number'),
  unit: z.string().nullable(),
  min: z.number(),
  max: z.number(),
  step: z.number(),
  mode: z.number().int(),
  state: z.number().nullable(),
});

export const echoSelectEntitySchema = z.object({
  ...entityBase,
  type: z.literal('select'),
  options: z.array(z.string()),
  state: z.string().nullable(),
});

export const echoButtonEntitySchema = z.object({
  ...entityBase,
  type: z.literal('button'),
});

export const echoLightEntitySchema = z.object({
  ...entityBase,
  type: z.literal('light'),
  colorModes: z.array(z.number().int()),
  effects: z.array(z.string()),
  state: echoLightStateSchema.nullable(),
});

export const echoMediaPlayerEntitySchema = z.object({
  ...entityBase,
  type: z.literal('media_player'),
  state: echoMediaPlayerStateSchema.nullable(),
});

export const echoUpdateEntitySchema = z.object({
  ...entityBase,
  type: z.literal('update'),
  state: echoUpdateStateSchema.nullable(),
});

export const echoEventEntitySchema = z.object({
  ...entityBase,
  type: z.literal('event'),
  eventTypes: z.array(z.string()),
  state: z.string().nullable(),
});

export const echoServiceArgumentSchema = z.object({
  name: z.string(),
  type: z.number().int(),
});
export type EchoServiceArgument = z.infer<typeof echoServiceArgumentSchema>;

export const echoServiceEntitySchema = z.object({
  ...entityBase,
  type: z.literal('service'),
  args: z.array(echoServiceArgumentSchema),
  description: z.string().nullable(),
});

export const echoEntitySchema = z.discriminatedUnion('type', [
  echoBinarySensorEntitySchema,
  echoSensorEntitySchema,
  echoTextSensorEntitySchema,
  echoSwitchEntitySchema,
  echoNumberEntitySchema,
  echoSelectEntitySchema,
  echoButtonEntitySchema,
  echoLightEntitySchema,
  echoMediaPlayerEntitySchema,
  echoUpdateEntitySchema,
  echoEventEntitySchema,
  echoServiceEntitySchema,
]);
export type EchoEntity = z.infer<typeof echoEntitySchema>;

/** GET /api/devices/:id/entities: what the Echo reported on this link. */
export type EchoEntitiesDocument = {
  connected: boolean;
  /** True once ListEntitiesDoneResponse arrived on this link. */
  listed: boolean;
  updatedAt: string | null;
  /** Secrets (`sendspin_pairing_token`) have `state: null` and `secret: true`. */
  entities: EchoEntity[];
  /**
   * The effective "Expose to voice" value for every listed object id. The
   * synthetic wake-word select ids appear while the Echo offers wake words.
   */
  exposures: Record<string, boolean>;
};

/**
 * The Echo's own mute switch, which hassmic acts on; the media player's own
 * mute command only exists on newer builds. Home Assistant writes this switch
 * too, so the Echo page and the voice tool share this one lookup.
 */
export function findMuteSwitch(
  entities: readonly EchoEntity[],
): Extract<EchoEntity, { type: 'switch' }> | null {
  for (const entity of entities) {
    if (entity.objectId === 'mute' && entity.type === 'switch') return entity;
  }
  return null;
}

/** GET /api/devices/:id/entities/:key/secret: one explicit reveal, never cached. */
export type SecretEntityValue = {
  value: string;
};

/**
 * POST /api/devices/:id/entities/:key/command (R3-R6): one write to the Echo.
 * The key is in the path; the body names the type so it can be checked against
 * the live entity before anything is sent.
 */
export const echoEntityCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('switch'), state: z.boolean() }),
  z.object({ type: z.literal('number'), value: z.number().finite() }),
  z.object({ type: z.literal('select'), option: z.string().trim().min(1) }),
  z.object({ type: z.literal('button') }),
  z.object({
    type: z.literal('light'),
    state: z.boolean().optional(),
    brightness: z.number().min(0).max(1).optional(),
    rgb: z
      .object({
        r: z.number().min(0).max(1),
        g: z.number().min(0).max(1),
        b: z.number().min(0).max(1),
      })
      .optional(),
    colorBrightness: z.number().min(0).max(1).optional(),
    /** 35 = RGB (hassmic's only mode). */
    colorMode: z.number().int().optional(),
    effect: z.string().trim().min(1).optional(),
  }),
  z.object({
    type: z.literal('media_player'),
    command: z.enum(['stop', 'mute', 'unmute']).optional(),
    volume: z.number().min(0).max(1).optional(),
    mediaUrl: z.string().trim().min(1).max(2000).optional(),
    announcement: z.boolean().optional(),
  }),
  z.object({ type: z.literal('update'), action: z.enum(['check', 'install']) }),
]);
export type EchoEntityCommand = z.infer<typeof echoEntityCommandSchema>;

/** What POST .../command returns: the state the Echo reported (never an optimistic one). */
export type EchoEntityCommandResult = {
  entity: EchoEntity;
};

/**
 * R7: the app-side object ids of the wake-word selects. They are not Echo
 * entities (the Echo offers them through VoiceAssistantConfiguration), so they
 * use their own ids in the same exposure table.
 */
export const WAKE_WORD_SELECT_OBJECT_IDS = {
  first: 'wake_word_select',
  second: 'wake_word_select_2',
} as const;
export type WakeWordSelectObjectId =
  (typeof WAKE_WORD_SELECT_OBJECT_IDS)[keyof typeof WAKE_WORD_SELECT_OBJECT_IDS];

/** PUT /api/devices/:id/exposures/:objectId. */
export const entityExposureSchema = z.object({ exposed: z.boolean() });
export type EntityExposureUpdate = z.infer<typeof entityExposureSchema>;

export type EntityExposureResult = {
  objectId: string;
  exposed: boolean;
};

/**
 * R7/R9/R11: what the voice tool can handle. The owner may expose any entity
 * (strict Home Assistant parity), except secrets. Events are read-only (`get`
 * returns the last event type). Among services only `drop_in` is
 * controllable: `arbitration_key` hands a network key around and
 * `light_ring_leds` takes a per-LED array with no spoken form.
 */
export const VOICE_EXPOSABLE_ENTITY_TYPES = [
  'switch',
  'number',
  'select',
  'button',
  'light',
  'media_player',
  'update',
  'sensor',
  'binary_sensor',
  'text_sensor',
  'event',
  'service',
] as const;
export type VoiceExposableEntityType = (typeof VOICE_EXPOSABLE_ENTITY_TYPES)[number];

/** The one service the voice tool can call (R11: "drop in on the kitchen"). */
export const VOICE_CONTROLLABLE_SERVICES = ['drop_in'] as const;
const VOICE_CONTROLLABLE_SERVICES_SET: ReadonlySet<string> = new Set(VOICE_CONTROLLABLE_SERVICES);

const VOICE_EXPOSABLE: ReadonlySet<EchoEntityType> = new Set(VOICE_EXPOSABLE_ENTITY_TYPES);

export function canExposeEntity(entity: Pick<EchoEntity, 'type' | 'secret' | 'objectId'>): boolean {
  if (entity.secret || !VOICE_EXPOSABLE.has(entity.type)) return false;
  if (entity.type === 'service') return VOICE_CONTROLLABLE_SERVICES_SET.has(entity.objectId);
  return true;
}

/**
 * The Expose list is keyed by object id, and hassmic lists a couple of ids
 * twice (the Drop In service and its text sensor). An id is exposable only
 * when every entity sharing it is: exposing half of a duplicate would make
 * the voice tool's lookup ambiguous.
 */
export function canExposeObjectId(
  entities: readonly Pick<EchoEntity, 'objectId' | 'type' | 'secret'>[],
  objectId: string,
): boolean {
  const matches = entities.filter((entity) => entity.objectId === objectId);
  return matches.length > 0 && matches.every(canExposeEntity);
}

/**
 * hassmic's service entries carry no name (field 3 of a ListEntitiesServices
 * response is the argument list), so their `name` is just the object id. The
 * known services get a real label; anything else is humanised
 * ("some_thing" -> "Some thing"). An entity that reports a name keeps it.
 */
const SERVICE_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  light_ring_leds: 'Light ring LEDs',
  drop_in: 'Drop In',
  arbitration_key: 'Arbitration key',
};

export function entityDisplayName(entity: Pick<EchoEntity, 'objectId' | 'name'>): string {
  const name = entity.name.trim();
  if (name !== '' && name !== entity.objectId) return name;
  return SERVICE_DISPLAY_NAMES[entity.objectId] ?? humaniseObjectId(entity.objectId);
}

function humaniseObjectId(objectId: string): string {
  const words = objectId.replace(/[_-]+/g, ' ').trim();
  if (words === '') return objectId;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// ---------------------------------------------------------------------------
// Wake word (R2): the Echo's VoiceAssistantConfigurationResponse, kept live.
// ---------------------------------------------------------------------------

export const wakeWordInfoSchema = z.object({
  id: z.string(),
  wakeWord: z.string(),
  languages: z.array(z.string()),
});
export type WakeWordInfo = z.infer<typeof wakeWordInfoSchema>;

export const wakeWordDocumentSchema = z.object({
  available: z.array(wakeWordInfoSchema),
  active: z.array(z.string()),
  /** As reported (hassmic sends at least 1 with a local engine); 0 when none was sent. */
  maxActive: z.number().int().min(0),
  connected: z.boolean(),
  /** True once a configuration response arrived on this link. */
  loaded: z.boolean(),
  /** The `web_ui_address` entity, for the Echo's own settings page. */
  webUiAddress: z.string().nullable(),
});
export type WakeWordDocument = z.infer<typeof wakeWordDocumentSchema>;

/** PUT /api/devices/:id/wake-word. Hassmic ignores an empty list, so it is refused. */
export const wakeWordSetSchema = z.object({
  active: z.array(z.string().trim().min(1)).min(1).max(2),
});
export type WakeWordSet = z.infer<typeof wakeWordSetSchema>;

// ---------------------------------------------------------------------------
// Assist timers (R8): Cortecho runs them in memory per Echo, like Home
// Assistant's intent timers. hassmic rings when one finishes.
// ---------------------------------------------------------------------------

/** One timer as Cortecho runs it. */
export type EchoTimer = {
  id: string;
  /** '' for an unnamed timer ("a timer for 5 minutes"). */
  name: string;
  /** The length it was created with; never changes (voice disambiguation). */
  createdSeconds: number;
  /** Longest it has ever had left; raised by added time, never lowered. */
  totalSeconds: number;
  /** ceil(seconds left); 0 while ringing. */
  remainingSeconds: number;
  active: boolean;
};

export type EchoTimerRinging = { active: boolean; names: string[] };

/** GET /api/devices/:id/timers. */
export type EchoTimersDocument = {
  /** The Echo advertises TIMERS (DeviceInfo voice assistant feature bit 8). */
  supported: boolean;
  connected: boolean;
  timers: EchoTimer[];
  /** The Echo's own timer_ringing / ringing_timers, not a second copy. */
  ringing: EchoTimerRinging;
};

/**
 * hassmic keeps 8 running timers and names up to 64 bytes; a day is the
 * practical ceiling for a spoken timer.
 */
export const TIMER_LIMITS = {
  maxTimers: 8,
  minSeconds: 1,
  maxSeconds: 24 * 3600,
  maxName: 60,
} as const;

export const timerStartSchema = z.object({
  seconds: z.number().int().min(TIMER_LIMITS.minSeconds).max(TIMER_LIMITS.maxSeconds),
  name: z.string().trim().min(1).max(TIMER_LIMITS.maxName).optional(),
});
export type TimerStart = z.infer<typeof timerStartSchema>;

export const TIMER_COMMANDS = ['pause', 'resume', 'add_time', 'remove_time', 'cancel'] as const;
export type TimerCommandAction = (typeof TIMER_COMMANDS)[number];

export const timerCommandSchema = z.object({
  action: z.enum(TIMER_COMMANDS),
  seconds: z.number().int().min(TIMER_LIMITS.minSeconds).max(TIMER_LIMITS.maxSeconds).optional(),
});
export type TimerCommand = z.infer<typeof timerCommandSchema>;

// ---------------------------------------------------------------------------
// R9: the Echo's events, recorded in a short in-memory log per Echo (never
// SQLite). hassmic sends one EVENT message per occurrence; we keep the time we
// received it, since the message carries no timestamp.
// ---------------------------------------------------------------------------

export type EchoEventRecord = {
  /** The ESPHome entity key of the event entity. */
  key: number;
  objectId: string;
  name: string;
  /** The event type hassmic reported (button: "single", wake word: "computer", ...). */
  eventType: string;
  /** When Cortecho received it (ISO 8601). */
  at: string;
};

/** GET /api/devices/:id/events: newest first, at most 50. */
export type EchoEventsDocument = {
  events: EchoEventRecord[];
};

// ---------------------------------------------------------------------------
// R11: services. Drop In calls another Echo; the light ring can be set LED by
// LED while the per-LED feature is on.
// ---------------------------------------------------------------------------

/** hassmic's RING_LEDS_MAX. */
export const RING_LEDS_MAX = 24;

export const dropInSchema = z.object({
  /** The target Echo's Cortecho name; the manager sends its learned node name. */
  target: z.string().trim().min(1, 'Name the Echo to call.').max(80),
});
export type DropInRequest = z.infer<typeof dropInSchema>;

export type DropInResult = {
  /** The Cortecho name of the Echo being called. */
  target: string;
};

export const ringLedsSchema = z.object({
  /** One entry per LED from the fill's start: '#rrggbb' or '' for dark. */
  colors: z
    .array(z.string().regex(/^(#[0-9a-fA-F]{6})?$/, 'Use #rrggbb or leave it empty.'))
    .min(1, 'Set at least one LED.')
    .max(RING_LEDS_MAX, `Set at most ${RING_LEDS_MAX} LEDs.`),
});
export type RingLedsSet = z.infer<typeof ringLedsSchema>;

export type RingLedsResult = {
  sent: true;
};
