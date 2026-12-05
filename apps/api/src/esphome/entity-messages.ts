import type {
  EchoEntity,
  EchoEntityCategory,
  EchoLightState,
  EchoMediaPlayerState,
  EchoUpdateState,
} from '@cortecho/shared';
import { MSG } from './messages.ts';
import { ProtoMessage, ProtoWriter } from './protobuf.ts';

/**
 * The ESPHome entity protocol (hassmic's send_setting_entities,
 * send_light_entities, the media player, and the state/command handlers).
 * Both halves live here so the app and FakeEcho cannot drift: field numbers
 * follow api.proto and the C writes in proto_esphome.c.
 */

/** Every ESPHome ListEntities*Response id. Unknown ones are ignored, once, at debug. */
export const ENTITY_LIST_MESSAGE_IDS: ReadonlySet<number> = new Set([
  MSG.LIST_BINARY_SENSOR,
  MSG.LIST_LIGHT,
  MSG.LIST_SENSOR,
  MSG.LIST_SWITCH,
  MSG.LIST_TEXT_SENSOR,
  MSG.LIST_SERVICE,
  13, // cover
  14, // fan
  43, // camera
  46, // climate
  49, // number
  52, // select
  55, // siren
  58, // lock
  61, // button
  63, // media_player
  94, // alarm_control_panel
  97, // text
  100, // date
  103, // time
  107, // event
  109, // valve
  112, // datetime
  116, // update
  132, // water_heater
  135, // infrared
  148, // radio_frequency
]);

export function isEntityListMessageId(type: number): boolean {
  return ENTITY_LIST_MESSAGE_IDS.has(type);
}

const STATE_MESSAGE_IDS: ReadonlySet<number> = new Set([
  MSG.BINARY_SENSOR_STATE,
  MSG.LIGHT_STATE,
  MSG.SENSOR_STATE,
  MSG.SWITCH_STATE,
  MSG.TEXT_SENSOR_STATE,
  MSG.NUMBER_STATE,
  MSG.SELECT_STATE,
  MSG.MEDIA_PLAYER_STATE,
  MSG.EVENT,
  MSG.UPDATE_STATE,
]);

export function isEntityStateMessageId(type: number): boolean {
  return STATE_MESSAGE_IDS.has(type);
}

function category(value: number): EchoEntityCategory {
  if (value === 1) return 'config';
  if (value === 2) return 'diagnostic';
  return 'none';
}

function nullable(value: string): string | null {
  return value === '' ? null : value;
}

function base(
  message: ProtoMessage,
): Pick<
  EchoEntity,
  'key' | 'objectId' | 'name' | 'icon' | 'entityCategory' | 'deviceClass' | 'disabledByDefault' | 'secret'
> {
  return {
    key: message.fixed32(2),
    objectId: message.string(1),
    name: message.string(3),
    icon: null,
    entityCategory: 'none',
    deviceClass: null,
    disabledByDefault: false,
    secret: false,
  };
}

/** One ListEntities*Response, or null for a type the app does not model. */
export function decodeEntityListMessage(type: number, data: Buffer): EchoEntity | null {
  const m = new ProtoMessage(data);
  switch (type) {
    case MSG.LIST_BINARY_SENSOR: {
      const entity = base(m);
      return {
        ...entity,
        type: 'binary_sensor',
        icon: nullable(m.string(8)),
        entityCategory: category(m.uint(9)),
        deviceClass: nullable(m.string(5)),
        disabledByDefault: m.bool(7),
        state: null,
      };
    }
    case MSG.LIST_SENSOR: {
      const entity = base(m);
      return {
        ...entity,
        type: 'sensor',
        icon: nullable(m.string(5)),
        entityCategory: category(m.uint(13)),
        deviceClass: nullable(m.string(9)),
        disabledByDefault: m.bool(12),
        unit: nullable(m.string(6)),
        state: null,
      };
    }
    case MSG.LIST_TEXT_SENSOR: {
      const entity = base(m);
      return {
        ...entity,
        type: 'text_sensor',
        icon: nullable(m.string(5)),
        entityCategory: category(m.uint(7)),
        deviceClass: nullable(m.string(8)),
        disabledByDefault: m.bool(6),
        state: null,
      };
    }
    case MSG.LIST_SWITCH: {
      const entity = base(m);
      return {
        ...entity,
        type: 'switch',
        icon: nullable(m.string(5)),
        entityCategory: category(m.uint(8)),
        deviceClass: nullable(m.string(9)),
        disabledByDefault: m.bool(7),
        state: null,
      };
    }
    case MSG.LIST_NUMBER: {
      const entity = base(m);
      return {
        ...entity,
        type: 'number',
        icon: nullable(m.string(5)),
        entityCategory: category(m.uint(10)),
        deviceClass: nullable(m.string(13)),
        disabledByDefault: m.bool(9),
        unit: nullable(m.string(11)),
        min: m.float(6),
        max: m.float(7),
        step: m.float(8),
        mode: m.uint(12),
        state: null,
      };
    }
    case MSG.LIST_SELECT: {
      const entity = base(m);
      return {
        ...entity,
        type: 'select',
        icon: nullable(m.string(5)),
        entityCategory: category(m.uint(8)),
        deviceClass: null,
        disabledByDefault: m.bool(7),
        options: m.repeated(6).map((option) => option.toString('utf8')),
        state: null,
      };
    }
    case MSG.LIST_BUTTON: {
      const entity = base(m);
      return {
        ...entity,
        type: 'button',
        icon: nullable(m.string(5)),
        entityCategory: category(m.uint(7)),
        deviceClass: nullable(m.string(8)),
        disabledByDefault: m.bool(6),
      };
    }
    case MSG.LIST_LIGHT: {
      const entity = base(m);
      return {
        ...entity,
        type: 'light',
        icon: nullable(m.string(14)),
        entityCategory: category(m.uint(15)),
        deviceClass: null,
        disabledByDefault: m.bool(13),
        colorModes: m.repeatedUint(12),
        effects: m.repeated(11).map((effect) => effect.toString('utf8')),
        state: null,
      };
    }
    case MSG.LIST_MEDIA_PLAYER: {
      const entity = base(m);
      return {
        ...entity,
        type: 'media_player',
        icon: nullable(m.string(5)),
        entityCategory: category(m.uint(7)),
        deviceClass: null,
        disabledByDefault: m.bool(6),
        state: null,
      };
    }
    case MSG.LIST_UPDATE: {
      const entity = base(m);
      return {
        ...entity,
        type: 'update',
        icon: nullable(m.string(5)),
        entityCategory: category(m.uint(7)),
        deviceClass: nullable(m.string(8)),
        disabledByDefault: m.bool(6),
        state: null,
      };
    }
    case MSG.LIST_EVENT: {
      const entity = base(m);
      return {
        ...entity,
        type: 'event',
        icon: nullable(m.string(5)),
        entityCategory: category(m.uint(7)),
        deviceClass: nullable(m.string(8)),
        disabledByDefault: m.bool(6),
        eventTypes: m.repeated(9).map((event) => event.toString('utf8')),
        state: null,
      };
    }
    case MSG.LIST_SERVICE: {
      const objectId = m.string(1);
      return {
        ...base(m),
        type: 'service',
        objectId,
        name: objectId,
        description: nullable(m.string(5)),
        args: m.repeated(3).map((item) => {
          const arg = new ProtoMessage(item);
          return { name: arg.string(1), type: arg.uint(2) };
        }),
      };
    }
    default:
      return null;
  }
}

export type EntityStateUpdate =
  | { key: number; type: 'binary_sensor'; state: boolean | null }
  | { key: number; type: 'sensor'; state: number | null }
  | { key: number; type: 'text_sensor'; state: string | null }
  | { key: number; type: 'switch'; state: boolean | null }
  | { key: number; type: 'number'; state: number | null }
  | { key: number; type: 'select'; state: string | null }
  | { key: number; type: 'light'; state: EchoLightState | null }
  | { key: number; type: 'media_player'; state: EchoMediaPlayerState | null }
  | { key: number; type: 'update'; state: EchoUpdateState | null }
  | { key: number; type: 'event'; state: string | null };

/** One entity state message, or null for a state type the app does not model. */
export function decodeEntityStateMessage(type: number, data: Buffer): EntityStateUpdate | null {
  const m = new ProtoMessage(data);
  const key = m.fixed32(1);
  switch (type) {
    case MSG.BINARY_SENSOR_STATE:
      return { key, type: 'binary_sensor', state: m.bool(3) ? null : m.bool(2) };
    case MSG.SENSOR_STATE:
      return { key, type: 'sensor', state: m.bool(3) ? null : m.float(2) };
    case MSG.TEXT_SENSOR_STATE:
      return { key, type: 'text_sensor', state: m.bool(3) ? null : m.string(2) };
    case MSG.SWITCH_STATE:
      return { key, type: 'switch', state: m.bool(4) ? null : m.bool(2) };
    case MSG.NUMBER_STATE:
      return { key, type: 'number', state: m.bool(3) ? null : m.float(2) };
    case MSG.SELECT_STATE:
      return { key, type: 'select', state: m.bool(3) ? null : m.string(2) };
    case MSG.LIGHT_STATE:
      return {
        key,
        type: 'light',
        state: {
          on: m.bool(2),
          brightness: m.float(3),
          red: m.float(4),
          green: m.float(5),
          blue: m.float(6),
          effect: m.string(9),
          colorBrightness: m.float(10),
          colorMode: m.uint(11),
        },
      };
    case MSG.MEDIA_PLAYER_STATE:
      return {
        key,
        type: 'media_player',
        state: { state: m.uint(2), volume: m.float(3), muted: m.bool(4) },
      };
    case MSG.UPDATE_STATE:
      return {
        key,
        type: 'update',
        state: m.bool(2)
          ? null
          : {
              inProgress: m.bool(3),
              hasProgress: m.bool(4),
              progress: m.float(5),
              currentVersion: m.string(6),
              latestVersion: m.string(7),
              title: m.string(8),
              releaseSummary: m.string(9),
              releaseUrl: m.string(10),
            },
      };
    case MSG.EVENT:
      return { key, type: 'event', state: m.string(2) };
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Commands (the generic path the manager uses from M3 on)
// ---------------------------------------------------------------------------

export type ServiceArg =
  | { kind: 'string'; value: string }
  | { kind: 'string_array'; values: string[] }
  | { kind: 'bool'; value: boolean }
  | { kind: 'int'; value: number }
  | { kind: 'float'; value: number };

export type EntityCommand =
  | { type: 'switch'; key: number; state: boolean }
  | { type: 'number'; key: number; value: number }
  | { type: 'select'; key: number; option: string }
  | { type: 'button'; key: number }
  | {
      type: 'light';
      key: number;
      state?: boolean;
      brightness?: number;
      rgb?: { r: number; g: number; b: number };
      colorBrightness?: number;
      colorMode?: number;
      effect?: string;
    }
  | {
      type: 'media_player';
      key: number;
      command?: 'stop' | 'mute' | 'unmute';
      volume?: number;
      mediaUrl?: string;
      announcement?: boolean;
    }
  | { type: 'update'; key: number; action: 'check' | 'install' }
  | { type: 'service'; key: number; args: ServiceArg[] };

const COMMAND_IDS = {
  switch: MSG.SWITCH_COMMAND,
  number: MSG.NUMBER_COMMAND,
  select: MSG.SELECT_COMMAND,
  button: MSG.BUTTON_COMMAND,
  light: MSG.LIGHT_COMMAND,
  media_player: MSG.MEDIA_PLAYER_COMMAND,
  update: MSG.UPDATE_COMMAND,
  service: MSG.EXECUTE_SERVICE,
} as const;

const MEDIA_COMMAND = { stop: 2, mute: 3, unmute: 4 } as const;

function serviceArg(arg: ServiceArg): Buffer {
  const w = new ProtoWriter();
  if (arg.kind === 'string') w.stringAlways(4, arg.value);
  else if (arg.kind === 'string_array') for (const value of arg.values) w.stringAlways(9, value);
  else if (arg.kind === 'bool') w.bool(1, arg.value);
  else if (arg.kind === 'int') w.sint(5, arg.value);
  else w.float(3, arg.value);
  return w.finish();
}

export function encodeEntityCommand(command: EntityCommand): { type: number; payload: Buffer } {
  const type = COMMAND_IDS[command.type];
  const w = new ProtoWriter().fixed32(1, command.key);
  switch (command.type) {
    case 'switch':
      w.bool(2, command.state);
      break;
    case 'number':
      w.float(2, command.value);
      break;
    case 'select':
      w.string(2, command.option);
      break;
    case 'button':
      break;
    case 'light':
      if (command.state !== undefined) w.bool(2, true).bool(3, command.state);
      if (command.brightness !== undefined) w.bool(4, true).float(5, command.brightness);
      if (command.rgb) {
        w.bool(6, true).float(7, command.rgb.r).float(8, command.rgb.g).float(9, command.rgb.b);
      }
      if (command.effect !== undefined) w.bool(18, true).string(19, command.effect);
      if (command.colorBrightness !== undefined) {
        w.bool(20, true).float(21, command.colorBrightness);
      }
      if (command.colorMode !== undefined) w.bool(22, true).uint(23, command.colorMode);
      break;
    case 'media_player':
      if (command.command) w.bool(2, true).uint(3, MEDIA_COMMAND[command.command]);
      if (command.volume !== undefined) w.bool(4, true).float(5, command.volume);
      if (command.mediaUrl !== undefined) w.bool(6, true).string(7, command.mediaUrl);
      if (command.announcement !== undefined) w.bool(8, true).bool(9, command.announcement);
      break;
    case 'update':
      w.uint(2, command.action === 'install' ? 1 : 2);
      break;
    case 'service':
      for (const arg of command.args) w.message(2, serviceArg(arg));
      break;
  }
  return { type, payload: w.finish() };
}

/** The Echo half: one command as FakeEcho receives it. */
export function decodeEntityCommand(type: number, data: Buffer): EntityCommand | null {
  const m = new ProtoMessage(data);
  const key = m.fixed32(1);
  switch (type) {
    case MSG.SWITCH_COMMAND:
      return { type: 'switch', key, state: m.bool(2) };
    case MSG.NUMBER_COMMAND:
      return { type: 'number', key, value: m.float(2) };
    case MSG.SELECT_COMMAND:
      return { type: 'select', key, option: m.string(2) };
    case MSG.BUTTON_COMMAND:
      return { type: 'button', key };
    case MSG.LIGHT_COMMAND:
      return {
        type: 'light',
        key,
        ...(m.bool(2) ? { state: m.bool(3) } : {}),
        ...(m.bool(4) ? { brightness: m.float(5) } : {}),
        ...(m.bool(6) ? { rgb: { r: m.float(7), g: m.float(8), b: m.float(9) } } : {}),
        ...(m.bool(18) ? { effect: m.string(19) } : {}),
        ...(m.bool(20) ? { colorBrightness: m.float(21) } : {}),
        ...(m.bool(22) ? { colorMode: m.uint(23) } : {}),
      };
    case MSG.MEDIA_PLAYER_COMMAND: {
      const command = m.uint(3);
      return {
        type: 'media_player',
        key,
        ...(m.bool(2)
          ? {
              command:
                command === MEDIA_COMMAND.stop
                  ? ('stop' as const)
                  : command === MEDIA_COMMAND.mute
                    ? ('mute' as const)
                    : ('unmute' as const),
            }
          : {}),
        ...(m.bool(4) ? { volume: m.float(5) } : {}),
        ...(m.bool(6) ? { mediaUrl: m.string(7) } : {}),
        ...(m.bool(8) ? { announcement: m.bool(9) } : {}),
      };
    }
    case MSG.UPDATE_COMMAND:
      return { type: 'update', key, action: m.uint(2) === 1 ? 'install' : 'check' };
    case MSG.EXECUTE_SERVICE:
      return {
        type: 'service',
        key,
        args: m.repeated(2).map((item) => decodeServiceArg(new ProtoMessage(item))),
      };
    default:
      return null;
  }
}

function decodeServiceArg(arg: ProtoMessage): ServiceArg {
  const strings = arg.repeated(9).map((value) => value.toString('utf8'));
  if (strings.length > 0) return { kind: 'string_array', values: strings };
  if (arg.has(5)) return { kind: 'int', value: arg.sint(5) };
  if (arg.has(3)) return { kind: 'float', value: arg.float(3) };
  if (arg.has(1)) return { kind: 'bool', value: arg.bool(1) };
  return { kind: 'string', value: arg.string(4) };
}

// ---------------------------------------------------------------------------
// The Echo half: list and state responses, for FakeEcho and the field tests
// ---------------------------------------------------------------------------

export function encodeEntityListMessage(entity: EchoEntity): { type: number; payload: Buffer } {
  const w = new ProtoWriter().string(1, entity.objectId).fixed32(2, entity.key);
  // A service has no name field; field 3 is its repeated argument list.
  if (entity.type !== 'service') w.string(3, entity.name);
  const icon = entity.icon ?? '';
  let type: number;
  switch (entity.type) {
    case 'binary_sensor':
      type = MSG.LIST_BINARY_SENSOR;
      w.string(5, entity.deviceClass ?? '')
        .bool(6, false)
        .bool(7, entity.disabledByDefault)
        .string(8, icon)
        .uint(9, categoryValue(entity.entityCategory));
      break;
    case 'sensor':
      type = MSG.LIST_SENSOR;
      w.string(5, icon)
        .string(6, entity.unit ?? '')
        .uint(7, 1)
        .string(9, entity.deviceClass ?? '')
        .uint(10, 1)
        .bool(12, entity.disabledByDefault)
        .uint(13, categoryValue(entity.entityCategory));
      break;
    case 'text_sensor':
      type = MSG.LIST_TEXT_SENSOR;
      w.string(5, icon)
        .bool(6, entity.disabledByDefault)
        .uint(7, categoryValue(entity.entityCategory))
        .string(8, entity.deviceClass ?? '');
      break;
    case 'switch':
      type = MSG.LIST_SWITCH;
      w.string(5, icon)
        .bool(7, entity.disabledByDefault)
        .uint(8, categoryValue(entity.entityCategory))
        .string(9, entity.deviceClass ?? '');
      break;
    case 'number':
      type = MSG.LIST_NUMBER;
      w.string(5, icon)
        .float(6, entity.min)
        .float(7, entity.max)
        .float(8, entity.step)
        .bool(9, entity.disabledByDefault)
        .uint(10, categoryValue(entity.entityCategory))
        .string(11, entity.unit ?? '')
        .uint(12, entity.mode)
        .string(13, entity.deviceClass ?? '');
      break;
    case 'select':
      type = MSG.LIST_SELECT;
      w.string(5, icon).bool(7, entity.disabledByDefault).uint(8, categoryValue(entity.entityCategory));
      for (const option of entity.options) w.string(6, option);
      break;
    case 'button':
      type = MSG.LIST_BUTTON;
      w.string(5, icon)
        .bool(6, entity.disabledByDefault)
        .uint(7, categoryValue(entity.entityCategory))
        .string(8, entity.deviceClass ?? '');
      break;
    case 'light':
      type = MSG.LIST_LIGHT;
      w.bool(5, true).bool(6, true);
      for (const effect of entity.effects) w.string(11, effect);
      for (const mode of entity.colorModes) w.uint(12, mode);
      w.bool(13, entity.disabledByDefault).string(14, icon).uint(15, categoryValue(entity.entityCategory));
      break;
    case 'media_player':
      type = MSG.LIST_MEDIA_PLAYER;
      w.string(5, icon).bool(6, entity.disabledByDefault).uint(7, categoryValue(entity.entityCategory));
      break;
    case 'update':
      type = MSG.LIST_UPDATE;
      w.string(5, icon)
        .bool(6, entity.disabledByDefault)
        .uint(7, categoryValue(entity.entityCategory))
        .string(8, entity.deviceClass ?? '');
      break;
    case 'event':
      type = MSG.LIST_EVENT;
      w.string(5, icon).bool(6, entity.disabledByDefault).uint(7, categoryValue(entity.entityCategory));
      w.string(8, entity.deviceClass ?? '');
      for (const event of entity.eventTypes) w.string(9, event);
      break;
    case 'service':
      type = MSG.LIST_SERVICE;
      // A service has no name field: its object id is the Home Assistant name.
      for (const arg of entity.args) {
        w.message(3, new ProtoWriter().string(1, arg.name).uint(2, arg.type).finish());
      }
      w.string(5, entity.description ?? '');
      break;
  }
  return { type, payload: w.finish() };
}

function categoryValue(value: EchoEntityCategory): number {
  return value === 'config' ? 1 : value === 'diagnostic' ? 2 : 0;
}

export function encodeEntityStateMessage(entity: EchoEntity): { type: number; payload: Buffer } | null {
  const w = new ProtoWriter().fixed32(1, entity.key);
  switch (entity.type) {
    case 'binary_sensor':
      w.bool(2, entity.state === true).bool(3, entity.state === null);
      return { type: MSG.BINARY_SENSOR_STATE, payload: w.finish() };
    case 'sensor':
      w.float(2, entity.state ?? 0).bool(3, entity.state === null);
      return { type: MSG.SENSOR_STATE, payload: w.finish() };
    case 'text_sensor':
      w.string(2, entity.state ?? '').bool(3, entity.state === null);
      return { type: MSG.TEXT_SENSOR_STATE, payload: w.finish() };
    case 'switch':
      w.bool(2, entity.state === true).bool(4, entity.state === null);
      return { type: MSG.SWITCH_STATE, payload: w.finish() };
    case 'number':
      w.float(2, entity.state ?? 0).bool(3, entity.state === null);
      return { type: MSG.NUMBER_STATE, payload: w.finish() };
    case 'select':
      w.string(2, entity.state ?? '').bool(3, entity.state === null);
      return { type: MSG.SELECT_STATE, payload: w.finish() };
    case 'light': {
      const state = entity.state;
      if (!state) return null;
      w.bool(2, state.on)
        .float(3, state.brightness)
        .float(4, state.red)
        .float(5, state.green)
        .float(6, state.blue)
        .string(9, state.effect)
        .float(10, state.colorBrightness)
        .uint(11, state.colorMode);
      return { type: MSG.LIGHT_STATE, payload: w.finish() };
    }
    case 'media_player': {
      const state = entity.state;
      if (!state) return null;
      w.uint(2, state.state).float(3, state.volume).bool(4, state.muted);
      return { type: MSG.MEDIA_PLAYER_STATE, payload: w.finish() };
    }
    case 'update': {
      const state = entity.state;
      if (!state) {
        w.bool(2, true);
        return { type: MSG.UPDATE_STATE, payload: w.finish() };
      }
      w.bool(2, false)
        .bool(3, state.inProgress)
        .bool(4, state.hasProgress)
        .float(5, state.progress)
        .string(6, state.currentVersion)
        .string(7, state.latestVersion)
        .string(8, state.title)
        .string(9, state.releaseSummary)
        .string(10, state.releaseUrl);
      return { type: MSG.UPDATE_STATE, payload: w.finish() };
    }
    case 'event':
      if (entity.state === null) return null;
      w.string(2, entity.state);
      return { type: MSG.EVENT, payload: w.finish() };
    case 'button':
    case 'service':
      return null;
  }
}
