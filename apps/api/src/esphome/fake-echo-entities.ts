import type {
  EchoEntity,
  EchoEntityCategory,
  EchoLightState,
  EchoMediaPlayerState,
  EchoUpdateState,
} from '@cortecho/shared';
import {
  type EntityCommand,
  encodeEntityListMessage,
  encodeEntityStateMessage,
  type ServiceArg,
} from './entity-messages.ts';

/** hassmic's KEY_* enum (proto_esphome.c line 124): realistic keys for the simulator. */
export const HASSMIC_KEY = {
  MUTE: 5,
  WAKE_SOUND: 6,
  SENDSPIN_TOKEN: 7,
  BT_PAIRING: 10,
  DND: 12,
  EQ_BASS: 13,
  EQ_MID: 14,
  EQ_TREBLE: 15,
  ARB_PEERS: 18,
  ARB_SERVICE: 19,
  LUX: 23,
  LED_AUTO: 24,
  LED_BRIGHTNESS: 25,
  SOUND: 27,
  BT_OUT_SEARCH: 28,
  BT_OUT: 29,
  BT_OUT_STATUS: 30,
  BT_OUT_DELAY: 31,
  WIFI_MOTION: 33,
  WIFI_MOTION_SENS: 34,
  UPDATE: 36,
  WHISPERED: 37,
  WEB_URL: 39,
  IDENTIFY: 40,
  RESET: 41,
  TIMER_RINGING: 42,
  TIMER_NAMES: 43,
  DROPIN_SERVICE: 44,
  DROPIN_STATE: 45,
  DROPIN_PEER: 46,
  DROPIN_END: 47,
  RESTART: 48,
  DROPIN_RESULT: 49,
  TIMER_STOP: 50,
  BUTTON: 51,
  LIGHT: 52,
  ASSIST_VOLUME: 53,
  SOUNDS_VOLUME: 54,
  TIMER_VOLUME: 55,
  CALL_VOLUME: 56,
  WAKE: 57,
  RING_FILL: 58,
  RING_ROTATION: 59,
  RING_LEDS: 60,
  LAST_HEARD: 61,
  LAST_REPLY: 62,
  NEXT_TIMER: 63,
  NEXT_TIMER_NAME: 64,
  NEXT_TIMER_LENGTH: 65,
  SCR_AUTO: 66,
  SCR_LEVEL: 67,
  SCR_ADJUST: 68,
} as const;

type Entity<T extends EchoEntity['type']> = Extract<EchoEntity, { type: T }>;

type CommonOptions = {
  icon?: string;
  category?: EchoEntityCategory;
  deviceClass?: string;
  disabled?: boolean;
  /** The one secret hassmic lists (the Sendspin token). */
  secret?: boolean;
};

function common(key: number, objectId: string, name: string, options: CommonOptions = {}) {
  return {
    key,
    objectId,
    name,
    icon: options.icon ?? null,
    entityCategory: options.category ?? 'none',
    deviceClass: options.deviceClass ?? null,
    disabledByDefault: options.disabled ?? false,
    secret: options.secret ?? false,
  };
}

function binary(
  key: number,
  objectId: string,
  name: string,
  state: boolean | null,
  options: CommonOptions = {},
): Entity<'binary_sensor'> {
  return { ...common(key, objectId, name, options), type: 'binary_sensor', state };
}

function sensor(
  key: number,
  objectId: string,
  name: string,
  unit: string | null,
  state: number | null,
  options: CommonOptions = {},
): Entity<'sensor'> {
  return { ...common(key, objectId, name, options), type: 'sensor', unit, state };
}

function text(
  key: number,
  objectId: string,
  name: string,
  state: string | null,
  options: CommonOptions = {},
): Entity<'text_sensor'> {
  return { ...common(key, objectId, name, options), type: 'text_sensor', state };
}

function switchEntity(
  key: number,
  objectId: string,
  name: string,
  state: boolean,
  options: CommonOptions = {},
): Entity<'switch'> {
  return { ...common(key, objectId, name, options), type: 'switch', state };
}

function number(
  key: number,
  objectId: string,
  name: string,
  unit: string,
  min: number,
  max: number,
  step: number,
  state: number,
  options: CommonOptions & { mode?: number } = {},
): Entity<'number'> {
  return {
    ...common(key, objectId, name, options),
    type: 'number',
    unit,
    min,
    max,
    step,
    mode: options.mode ?? 2,
    state,
  };
}

function button(key: number, objectId: string, name: string, options: CommonOptions = {}): Entity<'button'> {
  return { ...common(key, objectId, name, options), type: 'button' };
}

function event(
  key: number,
  objectId: string,
  name: string,
  eventTypes: string[],
  options: CommonOptions = {},
): Entity<'event'> {
  return { ...common(key, objectId, name, options), type: 'event', eventTypes, state: null };
}

function service(
  key: number,
  objectId: string,
  args: { name: string; type: number }[],
  description: string,
): Entity<'service'> {
  return {
    ...common(key, objectId, objectId),
    type: 'service',
    args,
    description,
  };
}

/**
 * hassmic's feature gates for the entities it lists only when the owner turns
 * the feature on. The names follow the settings in proto_esphome.c. The real
 * Echos on stage have all of them off; `ALL_FAKE_ENTITY_FEATURES` is the
 * simulator's "every feature on" (the e2e Echo).
 */
export type FakeEntityFeatures = {
  /** The separate assistant/sounds/timer/call volume numbers. */
  separateVolumes?: boolean;
  /** The `wake_word` event entity. */
  wakeEvents?: boolean;
  /** The `sound` event entity (sound detection). */
  soundDetection?: boolean;
  /** `last_heard` and `last_reply` (the request/reply text sensors). */
  requestText?: boolean;
  /** The `illuminance` light sensor. */
  lightSensor?: boolean;
  /** Adaptive brightness, screen brightness and its adjustment. */
  screen?: boolean;
  /** The Bluetooth speaker switches, status and delay. */
  bluetoothSpeaker?: boolean;
  /** Wi-Fi motion and its sensitivity. */
  wifiMotion?: boolean;
};

export type ResolvedFakeEntityFeatures = Required<FakeEntityFeatures>;

export const ALL_FAKE_ENTITY_FEATURES: ResolvedFakeEntityFeatures = {
  separateVolumes: true,
  wakeEvents: true,
  soundDetection: true,
  requestText: true,
  lightSensor: true,
  screen: true,
  bluetoothSpeaker: true,
  wifiMotion: true,
};

function resolveFeatures(features: FakeEntityFeatures = {}): ResolvedFakeEntityFeatures {
  return {
    separateVolumes: features.separateVolumes ?? false,
    wakeEvents: features.wakeEvents ?? false,
    soundDetection: features.soundDetection ?? false,
    requestText: features.requestText ?? false,
    lightSensor: features.lightSensor ?? false,
    screen: features.screen ?? false,
    bluetoothSpeaker: features.bluetoothSpeaker ?? false,
    wifiMotion: features.wifiMotion ?? false,
  };
}

/**
 * The entities hassmic lists with every feature on, and their states. This is
 * the simulator's Echo: the app must never special-case these names.
 */
export type FakeEntitiesOptions = {
  /** The owner's hassmic feature gates (default: all off, as on the real Echos). */
  features?: FakeEntityFeatures;
  /** The firmware entity's initial state; the Echo's update thread changes it. */
  update?: {
    currentVersion: string;
    latestVersion: string;
    title: string;
    summary: string;
    releaseUrl: string;
  };
  /** Test-only entities (e.g. a select, which current hassmic does not list). */
  extra?: EchoEntity[];
};

export class FakeEntities {
  private readonly entities = new Map<number, EchoEntity>();
  private readonly options: FakeEntitiesOptions;
  /** Service calls the app sent (for tests). */
  readonly serviceCalls: { key: number; args: ServiceArg[] }[] = [];
  /** Buttons pressed (for tests). */
  readonly buttonPresses: number[] = [];
  /** Media URLs the app asked the Echo to play (for tests). */
  readonly mediaUrls: string[] = [];
  /** R11: the last colours sent to `light_ring_leds` (for tests). */
  ringLedColors: string[] = [];

  constructor(options: FakeEntitiesOptions = {}) {
    this.options = options;
    for (const entity of catalogue(options)) this.entities.set(entity.key, entity);
  }

  /** Put every state back, for the e2e control server between scenarios. */
  reset(): void {
    this.entities.clear();
    for (const entity of catalogue(this.options)) this.entities.set(entity.key, entity);
    this.serviceCalls.length = 0;
    this.buttonPresses.length = 0;
    this.mediaUrls.length = 0;
    this.ringLedColors = [];
  }

  get(key: number): EchoEntity | null {
    return this.entities.get(key) ?? null;
  }

  findByObjectId(objectId: string): EchoEntity | null {
    for (const entity of this.entities.values()) {
      if (entity.objectId === objectId) return entity;
    }
    return null;
  }

  list(): EchoEntity[] {
    return [...this.entities.values()];
  }

  /** The firmware entity, when the Echo lists one. */
  updateEntity(): Entity<'update'> | null {
    const entity = this.findByObjectId('firmware');
    return entity?.type === 'update' ? entity : null;
  }

  /** Replace the firmware state (the update thread's answers and progress). */
  setUpdateState(state: EchoUpdateState | null): Entity<'update'> | null {
    const entity = this.updateEntity();
    if (!entity) return null;
    entity.state = state;
    return entity;
  }

  listMessages(): { type: number; payload: Buffer }[] {
    return this.list().map((entity) => encodeEntityListMessage(entity));
  }

  stateMessages(entities: EchoEntity[] = this.list()): { type: number; payload: Buffer }[] {
    return entities
      .map((entity) => encodeEntityStateMessage(entity))
      .filter((message): message is { type: number; payload: Buffer } => message !== null);
  }

  /** Apply one command like hassmic would, returning the entities whose state changed. */
  applyCommand(command: EntityCommand): EchoEntity[] {
    const entity = this.entities.get(command.key);
    if (!entity) return [];
    switch (command.type) {
      case 'switch':
        if (entity.type !== 'switch') return [];
        entity.state = command.state;
        return [entity];
      case 'number':
        if (entity.type !== 'number') return [];
        entity.state = command.value;
        return [entity];
      case 'select':
        if (entity.type !== 'select') return [];
        entity.state = command.option;
        return [entity];
      case 'button':
        this.buttonPresses.push(command.key);
        return [];
      case 'light': {
        if (entity.type !== 'light') return [];
        const current = entity.state ?? defaultLight();
        entity.state = {
          ...current,
          ...(command.state === undefined ? {} : { on: command.state }),
          ...(command.brightness === undefined ? {} : { brightness: command.brightness }),
          ...(command.rgb ? { red: command.rgb.r, green: command.rgb.g, blue: command.rgb.b } : {}),
          ...(command.colorBrightness === undefined ? {} : { colorBrightness: command.colorBrightness }),
          ...(command.colorMode === undefined ? {} : { colorMode: command.colorMode }),
          ...(command.effect === undefined ? {} : { effect: command.effect }),
        };
        return [entity];
      }
      case 'media_player': {
        if (entity.type !== 'media_player') return [];
        if (command.mediaUrl !== undefined) this.mediaUrls.push(command.mediaUrl);
        // hassmic's on_mp_command: volume, stop and a media URL. Mute and
        // unmute are ignored (they are the Echo's own "mute" switch).
        const current = entity.state ?? defaultMedia();
        entity.state = {
          ...current,
          ...(command.command === 'stop' ? { state: 1 } : {}),
          ...(command.volume === undefined ? {} : { volume: command.volume }),
          // Playing a URL (announcements/play_media) reports "playing" until stopped.
          ...(command.mediaUrl === undefined ? {} : { state: 2 }),
        };
        return [entity];
      }
      case 'update': {
        if (entity.type !== 'update') return [];
        const current = entity.state;
        if (!current) return [];
        entity.state =
          command.action === 'install'
            ? { ...current, inProgress: true, hasProgress: true, progress: 0 }
            : { ...current, inProgress: false };
        return [entity];
      }
      case 'service': {
        this.serviceCalls.push({ key: command.key, args: command.args });
        // R11: the two services with a visible effect in the simulator.
        if (command.key === HASSMIC_KEY.DROPIN_SERVICE) {
          const target = command.args.find((arg) => arg.kind === 'string');
          const changed: EchoEntity[] = [];
          const peer = this.setTextState('drop_in_with', target?.kind === 'string' ? target.value : '');
          const state = this.setTextState('drop_in', 'connected');
          if (peer) changed.push(peer);
          if (state) changed.push(state);
          return changed;
        }
        if (command.key === HASSMIC_KEY.RING_LEDS) {
          const colors = command.args.find((arg) => arg.kind === 'string_array');
          this.ringLedColors = colors?.kind === 'string_array' ? [...colors.values] : [];
          const light = this.findByObjectId('light_ring');
          if (light?.type === 'light' && light.state) {
            light.state = { ...light.state, on: true };
            return [light];
          }
          return [];
        }
        if (command.key === HASSMIC_KEY.ARB_SERVICE) {
          const peers = this.findByObjectId('arbitration_peers');
          if (peers?.type === 'sensor') {
            peers.state = (peers.state ?? 0) + 1;
            return [peers];
          }
        }
        return [];
      }
    }
  }

  /**
   * R11: `drop_in` is both a service and a text sensor, so a lookup by object id
   * alone finds the wrong one. Set the text sensor explicitly.
   */
  setTextState(objectId: string, state: string | null): Entity<'text_sensor'> | null {
    for (const entity of this.entities.values()) {
      if (entity.objectId === objectId && entity.type === 'text_sensor') {
        entity.state = state;
        return entity;
      }
    }
    return null;
  }

  /** The e2e control server's knob, so a test can prove live state polling. */
  setByObjectId(objectId: string, state: boolean | number | string): EchoEntity | null {
    const entity = this.findByObjectId(objectId);
    if (!entity) return null;
    switch (entity.type) {
      case 'switch':
      case 'binary_sensor':
        if (typeof state === 'boolean') entity.state = state;
        break;
      case 'sensor':
      case 'number':
        if (typeof state === 'number') entity.state = state;
        break;
      case 'text_sensor':
      case 'select':
        if (typeof state === 'string') entity.state = state;
        break;
      case 'event':
        if (typeof state === 'string') entity.state = state;
        break;
      default:
        return null;
    }
    return entity;
  }

  /**
   * R8: the timer entities need "no state" (the "Next timer" sensors while no
   * timer runs), which the e2e knob above cannot express. Types are checked.
   */
  setNullableState(objectId: string, state: boolean | number | string | null): EchoEntity | null {
    const entity = this.findByObjectId(objectId);
    if (!entity) return null;
    switch (entity.type) {
      case 'binary_sensor':
        if (state === null || typeof state === 'boolean') entity.state = state;
        break;
      case 'sensor':
        if (state === null || typeof state === 'number') entity.state = state;
        break;
      case 'text_sensor':
        if (state === null || typeof state === 'string') entity.state = state;
        break;
      default:
        return null;
    }
    return entity;
  }
}

function defaultLight(): EchoLightState {
  return {
    on: false,
    brightness: 1,
    colorMode: 35,
    colorBrightness: 1,
    red: 1,
    green: 1,
    blue: 1,
    effect: 'None',
  };
}

function defaultMedia(): EchoMediaPlayerState {
  return { state: 1, volume: 0.4, muted: false };
}

function catalogue(options: FakeEntitiesOptions = {}): EchoEntity[] {
  const update = options.update;
  const features = resolveFeatures(options.features);
  const entities: EchoEntity[] = [
    {
      ...common(1, 'media_player', 'Media Player'),
      type: 'media_player',
      state: defaultMedia(),
    },
    number(HASSMIC_KEY.EQ_BASS, 'equalizer_bass', 'Equalizer bass', 'dB', -6, 6, 1, 0, {
      icon: 'mdi:tune-vertical',
    }),
    number(HASSMIC_KEY.EQ_MID, 'equalizer_mid', 'Equalizer mid', 'dB', -6, 6, 1, 0, {
      icon: 'mdi:tune-vertical',
    }),
    number(HASSMIC_KEY.EQ_TREBLE, 'equalizer_treble', 'Equalizer treble', 'dB', -6, 6, 1, 0, {
      icon: 'mdi:tune-vertical',
    }),
    switchEntity(HASSMIC_KEY.MUTE, 'mute', 'Mute', false, { icon: 'mdi:microphone-off' }),
    switchEntity(HASSMIC_KEY.DND, 'do_not_disturb', 'Do not disturb', false, {
      icon: 'mdi:minus-circle',
    }),
    text(
      HASSMIC_KEY.SENDSPIN_TOKEN,
      'sendspin_pairing_token',
      'Sendspin pairing token',
      'fake-pairing-token-123',
      {
        icon: 'mdi:key-link',
        category: 'diagnostic',
        disabled: true,
        secret: true,
      },
    ),
    switchEntity(HASSMIC_KEY.WAKE_SOUND, 'wake_sound', 'Wake sound', true, {
      icon: 'mdi:bell-ring',
      category: 'config',
    }),
    ...(features.soundDetection
      ? [event(HASSMIC_KEY.SOUND, 'sound', 'Sound', ['speech', 'alarm', 'dog'], { icon: 'mdi:waveform' })]
      : []),
    ...(features.wakeEvents
      ? [
          event(HASSMIC_KEY.WAKE, 'wake_word', 'Wake word', ['computer', 'alexa'], {
            icon: 'mdi:account-voice',
          }),
        ]
      : []),
    event(
      HASSMIC_KEY.BUTTON,
      'button',
      'Button',
      ['action', 'action_hold', 'volume_up', 'volume_up_hold', 'volume_down', 'volume_down_hold'],
      {
        icon: 'mdi:gesture-tap-button',
        deviceClass: 'button',
      },
    ),
    switchEntity(HASSMIC_KEY.BT_PAIRING, 'bluetooth_pairing', 'Bluetooth pairing', false, {
      icon: 'mdi:bluetooth-connect',
    }),
    ...(features.bluetoothSpeaker
      ? [
          switchEntity(
            HASSMIC_KEY.BT_OUT_SEARCH,
            'bluetooth_speaker_search',
            'Bluetooth speaker search',
            false,
            {
              icon: 'mdi:speaker-wireless',
            },
          ),
          switchEntity(HASSMIC_KEY.BT_OUT, 'play_on_bluetooth_speaker', 'Play on Bluetooth speaker', false, {
            icon: 'mdi:speaker-bluetooth',
          }),
          text(HASSMIC_KEY.BT_OUT_STATUS, 'bluetooth_speaker', 'Bluetooth speaker', 'No speaker', {
            icon: 'mdi:speaker',
          }),
          number(
            HASSMIC_KEY.BT_OUT_DELAY,
            'bluetooth_speaker_delay',
            'Bluetooth speaker delay',
            'ms',
            0,
            1000,
            10,
            0,
            { icon: 'mdi:timer-sand', category: 'config' },
          ),
        ]
      : []),
    service(
      HASSMIC_KEY.ARB_SERVICE,
      'arbitration_key',
      [
        { name: 'network', type: 3 },
        { name: 'key', type: 3 },
      ],
      'Used by other Echos (wake word arbitration), not by people',
    ),
    sensor(HASSMIC_KEY.ARB_PEERS, 'arbitration_peers', 'Arbitration peers', null, 2, {
      icon: 'mdi:access-point-network',
      category: 'diagnostic',
    }),
    binary(HASSMIC_KEY.WHISPERED, 'last_request_whispered', 'Last request whispered', null, {
      icon: 'mdi:account-voice',
    }),
    ...(features.requestText
      ? [
          text(HASSMIC_KEY.LAST_HEARD, 'last_heard', 'Last heard', '', { icon: 'mdi:account-voice' }),
          text(HASSMIC_KEY.LAST_REPLY, 'last_reply', 'Last reply', '', { icon: 'mdi:message-reply-text' }),
        ]
      : []),
    ...(features.wifiMotion
      ? [
          binary(HASSMIC_KEY.WIFI_MOTION, 'wifi_motion', 'Wi-Fi motion (experimental)', false, {
            icon: 'motion',
          }),
          number(
            HASSMIC_KEY.WIFI_MOTION_SENS,
            'wifi_motion_sensitivity',
            'Wi-Fi motion sensitivity (experimental)',
            '',
            0,
            100,
            1,
            50,
            { icon: 'mdi:tune', category: 'config' },
          ),
        ]
      : []),
    binary(HASSMIC_KEY.TIMER_RINGING, 'timer_ringing', 'Timer ringing', false, {
      icon: 'mdi:timer-alert',
    }),
    text(HASSMIC_KEY.TIMER_NAMES, 'ringing_timers', 'Ringing timers', '', {
      icon: 'mdi:timer-outline',
      category: 'diagnostic',
    }),
    text(HASSMIC_KEY.NEXT_TIMER_NAME, 'next_timer_name', 'Next timer name', '', {
      icon: 'mdi:timer-outline',
    }),
    sensor(HASSMIC_KEY.NEXT_TIMER_LENGTH, 'next_timer_length', 'Next timer length', 's', null, {
      icon: 'mdi:timer-cog-outline',
      deviceClass: 'duration',
    }),
    text(HASSMIC_KEY.NEXT_TIMER, 'next_timer', 'Next timer', '', {
      icon: 'mdi:timer-sand',
      deviceClass: 'timestamp',
    }),
    button(HASSMIC_KEY.TIMER_STOP, 'stop_ringing', 'Stop ringing', {
      icon: 'mdi:timer-off-outline',
    }),
    service(
      HASSMIC_KEY.DROPIN_SERVICE,
      'drop_in',
      [{ name: 'target', type: 3 }],
      'Drop in on another Echo: its name ("Echo Dot 3 5695c4", as the device was first named) or node',
    ),
    text(HASSMIC_KEY.DROPIN_PEER, 'drop_in_with', 'Drop In with', '', {
      icon: 'mdi:account-voice',
    }),
    text(HASSMIC_KEY.DROPIN_STATE, 'drop_in', 'Drop In', 'idle', {
      icon: 'mdi:phone-in-talk',
    }),
    button(HASSMIC_KEY.DROPIN_END, 'end_drop_in', 'End Drop In', {
      icon: 'mdi:phone-hangup',
    }),
    event(
      HASSMIC_KEY.DROPIN_RESULT,
      'drop_in_result',
      'Drop In result',
      [
        'connected',
        'ringing',
        'busy',
        'do_not_disturb',
        'microphones_off',
        'drop_in_off',
        'declined',
        'not_answered',
        'no_answer',
        'not_found',
        'busy_here',
        'microphones_off_here',
        'cancelled',
        'failed',
      ],
      { icon: 'mdi:phone-check' },
    ),
    text(HASSMIC_KEY.WEB_URL, 'web_ui_address', 'Web UI address', 'http://127.0.0.1:28931', {
      icon: 'mdi:web',
      category: 'diagnostic',
    }),
    {
      ...common(HASSMIC_KEY.UPDATE, 'firmware', 'Firmware', {
        category: 'config',
        deviceClass: 'firmware',
      }),
      type: 'update',
      state: {
        inProgress: false,
        hasProgress: false,
        progress: 0,
        currentVersion: '2026.11.08',
        latestVersion: '2026.11.08',
        title: 'hassmic',
        releaseSummary: 'Up to date',
        releaseUrl: '',
      },
    },
    button(HASSMIC_KEY.IDENTIFY, 'identify', 'Identify', {
      category: 'diagnostic',
      deviceClass: 'identify',
    }),
    button(HASSMIC_KEY.RESET, 'factory_reset', 'Factory reset', {
      category: 'config',
      deviceClass: 'restart',
      icon: 'mdi:restart-alert',
    }),
    button(HASSMIC_KEY.RESTART, 'restart', 'Restart', {
      category: 'config',
      deviceClass: 'restart',
    }),
    {
      ...common(HASSMIC_KEY.LIGHT, 'light_ring', 'Light ring', { icon: 'mdi:circle-slice-8' }),
      type: 'light',
      colorModes: [35],
      effects: ['None', 'Pulse', 'Spin', 'Blink', 'Rainbow'],
      state: defaultLight(),
    },
    number(HASSMIC_KEY.RING_FILL, 'light_ring_fill', 'Light ring fill', '%', 0, 100, 1, 100, {
      icon: 'mdi:circle-slice-5',
    }),
    number(HASSMIC_KEY.RING_ROTATION, 'light_ring_rotation', 'Light ring rotation', 'LEDs', 0, 11, 1, 0, {
      icon: 'mdi:rotate-right',
      category: 'config',
      mode: 1,
    }),
    service(
      HASSMIC_KEY.RING_LEDS,
      'light_ring_leds',
      [{ name: 'colors', type: 7 }],
      'The light ring LED by LED: "#rrggbb" each, "" for dark, from where its fill starts',
    ),
    ...(features.lightSensor
      ? [sensor(HASSMIC_KEY.LUX, 'illuminance', 'Illuminance', 'lx', 120, { deviceClass: 'illuminance' })]
      : []),
    switchEntity(HASSMIC_KEY.LED_AUTO, 'led_auto_brightness', 'LED auto brightness', true, {
      icon: 'mdi:brightness-auto',
      category: 'config',
    }),
    number(HASSMIC_KEY.LED_BRIGHTNESS, 'led_brightness', 'LED brightness', '%', 0, 100, 1, 0, {
      icon: 'mdi:brightness-6',
      category: 'config',
    }),
    ...(features.screen
      ? [
          switchEntity(HASSMIC_KEY.SCR_AUTO, 'adaptive_brightness', 'Adaptive brightness', true, {
            icon: 'mdi:brightness-auto',
            category: 'config',
          }),
          number(HASSMIC_KEY.SCR_LEVEL, 'screen_brightness', 'Screen brightness', '%', 1, 100, 1, 70, {
            icon: 'mdi:brightness-6',
            category: 'config',
          }),
          number(
            HASSMIC_KEY.SCR_ADJUST,
            'adaptive_brightness_adjustment',
            'Adaptive brightness adjustment',
            '',
            -100,
            100,
            1,
            0,
            { icon: 'mdi:brightness-percent', category: 'config' },
          ),
        ]
      : []),
    ...(features.separateVolumes
      ? [
          number(HASSMIC_KEY.ASSIST_VOLUME, 'assistant_volume', 'Assistant volume', '%', 0, 100, 1, 60, {
            icon: 'mdi:account-voice',
          }),
          number(HASSMIC_KEY.SOUNDS_VOLUME, 'sounds_volume', 'Sounds volume', '%', 0, 100, 1, 80, {
            icon: 'mdi:bell-ring-outline',
          }),
          number(HASSMIC_KEY.TIMER_VOLUME, 'timer_volume', 'Timer volume', '%', 0, 100, 1, 70, {
            icon: 'mdi:timer-outline',
          }),
          number(HASSMIC_KEY.CALL_VOLUME, 'call_volume', 'Call volume', '%', 0, 100, 1, 50, {
            icon: 'mdi:phone-in-talk',
          }),
        ]
      : []),
  ];
  if (update) {
    const firmware = entities.find((entity) => entity.objectId === 'firmware');
    if (firmware?.type === 'update') {
      firmware.state = {
        inProgress: false,
        hasProgress: false,
        progress: 0,
        currentVersion: update.currentVersion,
        latestVersion: update.latestVersion,
        title: update.title,
        releaseSummary: update.summary,
        releaseUrl: update.releaseUrl,
      };
    }
  }
  for (const extra of options.extra ?? []) entities.push(extra);
  return entities;
}
