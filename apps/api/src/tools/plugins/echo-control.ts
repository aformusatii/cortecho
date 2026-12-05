import {
  canExposeObjectId,
  type EchoEntity,
  type EchoEntityCommand,
  entityDisplayName,
  findMuteSwitch,
  WAKE_WORD_SELECT_OBJECT_IDS,
  type WakeWordDocument,
  type WakeWordInfo,
} from '@cortecho/shared';
import { createConfirmGate } from '../../mcp/confirmations.ts';
import type { JsonSchema, ToolEntry, ToolSnapshotInput, ToolSource } from '../registry.ts';

/** One Echo as the tool needs it; DeviceManager satisfies this structurally. */
export type EchoControlDevices = {
  listDevices(): { id: number; name: string; enabled: boolean }[];
  runtime(deviceId: number): {
    client: { isConnected: boolean };
    entities: { listed: boolean; list(): EchoEntity[] };
  } | null;
  commandEntity(deviceId: number, key: number, body: EchoEntityCommand): Promise<EchoEntity>;
  wakeWordDocument(deviceId: number): WakeWordDocument;
  setWakeWord(deviceId: number, active: string[]): Promise<WakeWordDocument>;
  /** R11: call another Echo by its Cortecho name (the manager sends its node name). */
  dropIn(deviceId: number, targetName: string): { target: string };
};

/** The owner's Expose list, read from memory only during a turn. */
export type EchoControlExposures = {
  isExposed(
    deviceId: number,
    entity: {
      objectId: string;
      type: EchoEntity['type'];
      secret: boolean;
      entityCategory: EchoEntity['entityCategory'];
    },
  ): boolean;
  isExposedObject(deviceId: number, objectId: string, fallback: boolean): boolean;
};

export type EchoControlOptions = {
  devices: EchoControlDevices;
  exposures: EchoControlExposures;
};

type Action =
  | 'get'
  | 'turn_on'
  | 'turn_off'
  | 'set_number'
  | 'select_option'
  | 'press'
  | 'set_brightness'
  | 'set_color'
  | 'set_volume'
  | 'mute'
  | 'unmute'
  | 'stop'
  | 'check_update'
  | 'install_update'
  | 'drop_in';

const ACTIONS: Action[] = [
  'get',
  'turn_on',
  'turn_off',
  'set_number',
  'select_option',
  'press',
  'set_brightness',
  'set_color',
  'set_volume',
  'mute',
  'unmute',
  'stop',
  'check_update',
  'install_update',
  'drop_in',
];

const PARAMETERS: JsonSchema = {
  type: 'object',
  properties: {
    device: {
      type: 'string',
      description: 'The Echo name, when the request names one. Omit for the Echo that heard the request.',
    },
    entity: { type: 'string', description: 'The entity object id from the list.' },
    action: { type: 'string', enum: ACTIONS },
    value: {
      type: 'number',
      description: 'The number, or the brightness/volume percent from 0 to 100.',
    },
    option: { type: 'string', description: 'The select option label.' },
    color: { type: 'string', description: 'The light colour as #rrggbb.' },
    target: {
      type: 'string',
      description: 'For drop_in: the Echo to call, by its name (for example "the kitchen").',
    },
  },
  required: ['entity', 'action'],
  additionalProperties: false,
};

const ACTIONS_BY_TYPE: Record<string, Action[]> = {
  switch: ['get', 'turn_on', 'turn_off'],
  number: ['get', 'set_number'],
  select: ['get', 'select_option'],
  button: ['press'],
  light: ['get', 'turn_on', 'turn_off', 'set_brightness', 'set_color'],
  media_player: ['get', 'set_volume', 'mute', 'unmute', 'stop'],
  update: ['get', 'check_update', 'install_update'],
  sensor: ['get'],
  binary_sensor: ['get'],
  text_sensor: ['get'],
  event: ['get'],
  service: ['get', 'drop_in'],
};

type WakeSelects = {
  doc: WakeWordDocument;
  first: boolean;
  second: boolean;
};

type Target = {
  id: number;
  name: string;
  entities: EchoEntity[];
  wake: WakeSelects | null;
  allowed: Set<string>;
};

/**
 * R7: the voice agent's control of the Echo entities the owner exposed. Built
 * once per turn from the live entity list and the in-memory Expose list; the
 * Echo page and this tool send through the same DeviceManager command path.
 * The Expose list is the gate (as Home Assistant's Assist), and restart,
 * factory reset and a firmware install additionally wait for a spoken yes
 * through the same confirm barrier as a connector tool, so the tool is not
 * destructive and no environment allow-list is involved.
 */
export function echoControlSource({ devices, exposures }: EchoControlOptions): ToolSource {
  return {
    id: 'plugins',
    snapshot({ settings, deviceId }: ToolSnapshotInput): ToolEntry[] {
      const targets: Target[] = [];
      for (const device of devices.listDevices()) {
        if (!device.enabled) continue;
        const runtime = devices.runtime(device.id);
        if (!runtime?.client.isConnected || !runtime.entities.listed) continue;
        const live = runtime.entities.list();
        const entities = live.filter(
          (entity) => canExposeObjectId(live, entity.objectId) && exposures.isExposed(device.id, entity),
        );
        const wake = exposedWakeWordSelects(device.id, devices, exposures);
        if (entities.length === 0 && wake === null) continue;
        const allowed = new Set(entities.map((entity) => entity.objectId));
        if (wake) {
          if (wake.first) allowed.add(WAKE_WORD_SELECT_OBJECT_IDS.first);
          if (wake.second) allowed.add(WAKE_WORD_SELECT_OBJECT_IDS.second);
        }
        targets.push({ id: device.id, name: device.name, entities, wake, allowed });
      }
      if (targets.length === 0) return [];

      const speakingId = deviceId ?? null;
      const description = buildDescription(targets);
      return [
        {
          name: 'echo_control',
          description,
          parameters: PARAMETERS,
          source: 'plugins',
          // A call that needs a spoken yes is never run in the turn that asked
          // for it (the registry's confirm-by-voice barrier).
          policy: 'confirm',
          gate: confirmationGate(targets, speakingId, devices, settings.connectors.confirmWindowS),
          handler: async (args) => handle(args, { devices, speakingId, targets }),
        },
      ];
    },
  };
}

/** The risky-call barrier: the shared confirm gate, applied only to the effects that need a yes. */
function confirmationGate(
  targets: Target[],
  speakingId: number | null,
  devices: EchoControlDevices,
  confirmWindowS: number,
): NonNullable<ToolEntry['gate']> {
  const confirm = createConfirmGate({
    connectorName: 'echo_control',
    exposedName: 'echo_control',
    confirmWindowS,
  });
  return async (args, argumentsJson, context) => {
    const risk = riskyCall(args, targets);
    const question = risk === null ? null : spokenQuestion(risk, args, targets, speakingId, devices);
    // Not risky, or a target that cannot be resolved (the handler reports why).
    if (question === null) return { allow: true };
    const result = await confirm(args, argumentsJson, context);
    if (result.allow) return result;
    // No conversation to confirm in (a direct tool call): keep the gate's error.
    if (result.ok === false) return result;
    return {
      ...result,
      output:
        `pending: not done yet. Say exactly: "${question}" ` +
        "Wait for the user's yes; when they say yes, call this tool again with exactly the same arguments. " +
        'If they say no, do not run it.',
    };
  };
}

type Risk = 'restart' | 'factory_reset' | 'install_update';

/** Only these three calls restart the Echo or change it irreversibly. */
function riskyCall(args: Record<string, unknown>, targets: Target[]): Risk | null {
  const action = String(args.action ?? '').trim();
  if (action !== 'press' && action !== 'install_update') return null;
  const wanted = fold(String(args.entity ?? ''));
  for (const target of targets) {
    for (const entity of target.entities) {
      if (fold(entity.objectId) !== wanted && fold(entity.name) !== wanted) continue;
      if (action === 'install_update' && entity.type === 'update') return 'install_update';
      if (action === 'press' && entity.type === 'button') {
        if (entity.objectId === 'factory_reset') return 'factory_reset';
        if (entity.objectId === 'restart') return 'restart';
      }
    }
  }
  return null;
}

/** The short spoken question the model must read, naming the effect and the Echo. */
function spokenQuestion(
  risk: Risk,
  args: Record<string, unknown>,
  targets: Target[],
  speakingId: number | null,
  devices: EchoControlDevices,
): string | null {
  let name: string;
  try {
    name = resolveTarget(args.device, speakingId, devices, targets).name;
  } catch {
    // The handler reports the real problem (unknown or unexposed Echo).
    return null;
  }
  if (risk === 'install_update') return `This installs firmware on ${name} and restarts it. Should I?`;
  if (risk === 'factory_reset') {
    return `This factory-resets ${name} and forgets its Wi-Fi and key. Should I?`;
  }
  return `This restarts ${name}. Should I?`;
}

function exposedWakeWordSelects(
  deviceId: number,
  devices: EchoControlDevices,
  exposures: EchoControlExposures,
): WakeSelects | null {
  const doc = devices.wakeWordDocument(deviceId);
  if (!doc.connected || !doc.loaded || doc.available.length === 0) return null;
  const first = exposures.isExposedObject(deviceId, WAKE_WORD_SELECT_OBJECT_IDS.first, false);
  const second =
    doc.maxActive > 1 && exposures.isExposedObject(deviceId, WAKE_WORD_SELECT_OBJECT_IDS.second, false);
  return first || second ? { doc, first, second } : null;
}

function buildDescription(targets: Target[]): string {
  const lines = [
    'Controls the Echo entities the owner exposed to voice. Omit "device" for the Echo that heard the request; name an Echo to use another one, and if several match ask which one.',
    'Use the entity object id. "value" is the number, or the brightness/volume percent from 0 to 100; "option" is a select option; "color" is #rrggbb.',
    'Actions that restart the Echo or change it irreversibly (a press of restart or factory_reset, install_update) need a spoken yes: the first call only prepares them, you then say exactly what will happen and ask, and call again with the same arguments when the user agrees.',
  ];
  for (const target of targets) {
    lines.push('', `${target.name}:`);
    for (const entity of target.entities) lines.push(describeEntity(entity));
    if (target.wake) lines.push(...describeWakeWordSelects(target.wake.doc, target.allowed));
  }
  return lines.join('\n');
}

function describeEntity(entity: EchoEntity): string {
  const actions = ACTIONS_BY_TYPE[entity.type]?.join(', ') ?? 'get';
  // Services report no name (only the object id): use the readable label.
  const label = entityDisplayName(entity);
  switch (entity.type) {
    case 'switch':
      return `- ${entity.objectId} (switch): ${onOff(entity.state)}. Actions: ${actions}.`;
    case 'number':
      return `- ${entity.objectId} (number, ${entity.min} to ${entity.max}${entity.unit ? ` ${entity.unit}` : ''}): ${entity.state ?? 'unknown'}. Actions: ${actions}.`;
    case 'select':
      return `- ${entity.objectId} (select): ${entity.state ?? 'unknown'}. Options: ${entity.options.join(', ')}. Actions: ${actions}.`;
    case 'button':
      return `- ${entity.objectId} (button "${label}"). Actions: ${actions}.`;
    case 'light':
      return `- ${entity.objectId} (light): ${lightText(entity.state)}. Actions: ${actions}.`;
    case 'media_player':
      return `- ${entity.objectId} (media player): ${mediaText(entity.state)}. Actions: ${actions}.`;
    case 'update':
      return `- ${entity.objectId} (update): ${updateText(entity.state)}. Actions: ${actions}.`;
    case 'sensor':
      return `- ${entity.objectId} (sensor${entity.unit ? `, ${entity.unit}` : ''}): ${entity.state ?? 'unknown'}. Actions: get.`;
    case 'binary_sensor':
      return `- ${entity.objectId} (binary sensor): ${onOff(entity.state)}. Actions: get.`;
    case 'text_sensor':
      return `- ${entity.objectId} (text sensor): "${truncate(entity.state ?? 'unknown', 80)}". Actions: get.`;
    case 'event':
      return `- ${entity.objectId} (event "${label}"): last ${entity.state ?? 'none'}. Actions: get.`;
    case 'service':
      return `- ${entity.objectId} (service "${label}"): ${entity.description ?? ''}. Actions: ${actions}.`;
    default:
      // Every current type is handled above; a future one stays unreadable.
      return '- an entity type the tool does not know. Actions: get.';
  }
}

function describeWakeWordSelects(wake: WakeWordDocument, allowed: Set<string>): string[] {
  const first = wake.active[0] ?? '';
  const lines: string[] = [];
  if (allowed.has(WAKE_WORD_SELECT_OBJECT_IDS.first)) {
    lines.push(
      `- ${WAKE_WORD_SELECT_OBJECT_IDS.first} (select): ${wakeLabelById(wake, first) ?? 'none'}. Options: ${wake.available.map((word) => wakeLabel(word, wake.available)).join(', ')}. Actions: select_option.`,
    );
  }
  if (wake.maxActive > 1 && allowed.has(WAKE_WORD_SELECT_OBJECT_IDS.second)) {
    const options = [
      'No wake word',
      ...wake.available.filter((word) => word.id !== first).map((word) => wakeLabel(word, wake.available)),
    ];
    lines.push(
      `- ${WAKE_WORD_SELECT_OBJECT_IDS.second} (select): ${wakeLabelById(wake, wake.active[1] ?? '') ?? 'No wake word'}. Options: ${options.join(', ')}. Actions: select_option.`,
    );
  }
  return lines;
}

async function handle(
  args: Record<string, unknown>,
  context: { devices: EchoControlDevices; speakingId: number | null; targets: Target[] },
): Promise<unknown> {
  const entityArg = String(args.entity ?? '').trim();
  const action = String(args.action ?? '').trim() as Action;
  if (!entityArg) throw new Error('Name the entity to control.');
  if (!ACTIONS.includes(action)) throw new Error(`Unknown action "${action}".`);

  const target = resolveTarget(args.device, context.speakingId, context.devices, context.targets);
  const runtime = context.devices.runtime(target.id);
  if (!runtime?.client.isConnected) throw new Error(`${target.name} is not connected.`);

  const wakeObject = wakeWordObjectId(entityArg, target.wake?.doc ?? null);
  if (wakeObject !== null) {
    if (!target.allowed.has(wakeObject)) throw notExposed(wakeObject);
    return setWakeWord(target, wakeObject, args.option, context.devices);
  }

  const live = runtime.entities.list();
  const selected = selectEntity(live, target.allowed, entityArg, action);
  if (!selected) throw new Error(`${target.name} does not list "${entityArg}".`);
  if (!target.allowed.has(selected.objectId)) throw notExposed(entityArg);

  const allowedActions = ACTIONS_BY_TYPE[selected.type] ?? ['get'];
  if (!allowedActions.includes(action)) {
    throw new Error(`"${action}" does not apply to ${selected.objectId}; use ${allowedActions.join(', ')}.`);
  }

  if (action === 'get') {
    return { device: target.name, entity: selected.objectId, state: entityState(selected) };
  }
  if (action === 'mute' || action === 'unmute') {
    return setMuted(target, selected, action === 'mute', live, context.devices);
  }
  if (action === 'drop_in') {
    if (selected.type !== 'service' || selected.objectId !== 'drop_in') {
      throw new Error('"drop_in" applies only to the Drop In service.');
    }
    const called = resolveEchoName(args.target, context.devices, target.id);
    const result = context.devices.dropIn(target.id, called.name);
    return { device: target.name, entity: selected.objectId, calling: result.target };
  }

  const command = commandFor(selected, action, args);
  const confirmed = await context.devices.commandEntity(target.id, selected.key, command);
  return {
    device: target.name,
    entity: confirmed.objectId,
    ...(selected.type === 'button'
      ? { pressed: true }
      : selected.type === 'update'
        ? { sent: true, action: action === 'install_update' ? 'install' : 'check' }
        : { state: entityState(confirmed) }),
  };
}

function resolveTarget(
  raw: unknown,
  speakingId: number | null,
  devices: EchoControlDevices,
  targets: Target[],
): Target {
  const requested = typeof raw === 'string' ? raw.trim() : '';
  if (requested === '') {
    if (speakingId === null) throw new Error('Name the Echo to control, for example "the kitchen Echo".');
    const target = targets.find((candidate) => candidate.id === speakingId);
    if (target) return target;
    const known = devices.listDevices().find((candidate) => candidate.id === speakingId);
    if (known) throw new Error(`Nothing on ${known.name} is exposed to voice.`);
    throw new Error('That Echo is not available.');
  }

  const folded = fold(requested);
  const all = devices.listDevices();
  const exact = all.filter((device) => fold(device.name) === folded);
  const matches =
    exact.length > 0
      ? exact
      : all.filter((device) => {
          const name = fold(device.name);
          return name.includes(folded) || folded.includes(name);
        });
  if (matches.length === 0) {
    throw new Error(`No Echo named "${requested}". Echos: ${all.map((device) => device.name).join(', ')}.`);
  }
  if (matches.length > 1) {
    throw new Error(
      `Several Echos match "${requested}": ${matches.map((device) => device.name).join(', ')}. Ask which one.`,
    );
  }
  const match = matches[0];
  if (!match) throw new Error(`No Echo named "${requested}".`);
  const target = targets.find((candidate) => candidate.id === match.id);
  if (!target) throw new Error(`Nothing on ${match.name} is exposed to voice.`);
  return target;
}

/**
 * R11: the Echo a "drop in on the kitchen" request names. It is not required
 * to expose anything (only the calling Echo's Drop In service is), and the
 * speaking Echo cannot call itself.
 */
function resolveEchoName(raw: unknown, devices: EchoControlDevices, speakingId: number) {
  const requested = typeof raw === 'string' ? raw.trim() : '';
  if (!requested) throw new Error('Name the Echo to drop in on, for example "the kitchen".');
  const folded = fold(requested);
  const all = devices.listDevices().filter((device) => device.id !== speakingId);
  const exact = all.filter((device) => fold(device.name) === folded);
  const matches =
    exact.length > 0
      ? exact
      : all.filter((device) => {
          const name = fold(device.name);
          return name.includes(folded) || folded.includes(name);
        });
  if (matches.length === 0) {
    throw new Error(`No Echo named "${requested}". Echos: ${all.map((device) => device.name).join(', ')}.`);
  }
  if (matches.length > 1) {
    throw new Error(
      `Several Echos match "${requested}": ${matches.map((device) => device.name).join(', ')}. Ask which one.`,
    );
  }
  const match = matches[0];
  if (!match) throw new Error(`No Echo named "${requested}".`);
  return match;
}

function selectEntity(
  entities: EchoEntity[],
  allowed: Set<string>,
  query: string,
  action: Action,
): EchoEntity | null {
  const folded = fold(query);
  let matches = entities.filter((entity) => fold(entity.objectId) === folded);
  if (matches.length === 0) {
    matches = entities.filter(
      (entity) =>
        fold(entity.name) === folded ||
        fold(entity.objectId) === folded ||
        fold(entityDisplayName(entity)) === folded,
    );
  }
  if (matches.length === 0) return null;
  if (matches.length > 1) {
    const compatible = matches.filter((entity) => (ACTIONS_BY_TYPE[entity.type] ?? ['get']).includes(action));
    if (compatible.length === 1) return compatible[0] ?? null;
  }
  if (matches.length > 1) {
    throw new Error(
      `The Echo lists more than one "${query}": ${matches.map((entity) => entity.objectId).join(', ')}. Ask which one.`,
    );
  }
  const only = matches[0];
  if (only && allowed.has(only.objectId)) return only;
  return only ?? null;
}

function commandFor(entity: EchoEntity, action: Action, args: Record<string, unknown>): EchoEntityCommand {
  switch (entity.type) {
    case 'switch':
      if (action === 'turn_on') return { type: 'switch', state: true };
      if (action === 'turn_off') return { type: 'switch', state: false };
      break;
    case 'number': {
      const value = numberArg(args.value);
      if (action === 'set_number') return { type: 'number', value };
      break;
    }
    case 'select': {
      const option = String(args.option ?? '').trim();
      if (!option) throw new Error('Name the option to choose.');
      if (action === 'select_option') return { type: 'select', option };
      break;
    }
    case 'button':
      if (action === 'press') return { type: 'button' };
      break;
    case 'light': {
      if (action === 'turn_on') return { type: 'light', state: true };
      if (action === 'turn_off') return { type: 'light', state: false };
      if (action === 'set_brightness') {
        const percent = numberArg(args.value);
        if (percent < 0 || percent > 100) throw new Error('Brightness is a percent from 0 to 100.');
        return { type: 'light', state: true, brightness: percent / 100, colorMode: 35 };
      }
      if (action === 'set_color') {
        const rgb = colorArg(args.color);
        return { type: 'light', state: true, rgb, colorMode: 35 };
      }
      break;
    }
    case 'media_player': {
      if (action === 'set_volume') {
        const percent = numberArg(args.value);
        if (percent < 0 || percent > 100) throw new Error('Volume is a percent from 0 to 100.');
        return { type: 'media_player', volume: percent / 100 };
      }
      if (action === 'stop') return { type: 'media_player', command: 'stop' };
      break;
    }
    case 'update':
      if (action === 'check_update') return { type: 'update', action: 'check' };
      if (action === 'install_update') return { type: 'update', action: 'install' };
      break;
    default:
      break;
  }
  throw new Error(`"${action}" does not apply to ${entity.objectId}.`);
}

/**
 * Muting is part of the media player the owner exposed, so it always goes
 * through the Echo's own `mute` switch when that is listed (hassmic acts on
 * the switch; its media command ignores mute/unmute). The media command is
 * only the fallback for a build that lists no mute switch.
 */
async function setMuted(
  target: Target,
  media: EchoEntity,
  muted: boolean,
  live: EchoEntity[],
  devices: EchoControlDevices,
): Promise<unknown> {
  const muteSwitch = findMuteSwitch(live);
  if (muteSwitch) {
    const confirmed = await devices.commandEntity(target.id, muteSwitch.key, {
      type: 'switch',
      state: muted,
    });
    return { device: target.name, entity: confirmed.objectId, state: entityState(confirmed) };
  }
  const confirmed = await devices.commandEntity(target.id, media.key, {
    type: 'media_player',
    command: muted ? 'mute' : 'unmute',
  });
  return { device: target.name, entity: confirmed.objectId, state: entityState(confirmed) };
}

async function setWakeWord(
  target: Target,
  objectId: string,
  rawOption: unknown,
  devices: EchoControlDevices,
): Promise<unknown> {
  const wake = target.wake?.doc;
  if (!wake) throw new Error('The Echo has no wake words Cortecho can choose.');
  const option = String(rawOption ?? '').trim();
  if (!option) throw new Error('Name the wake word to choose.');
  const first = wake.active[0];
  if (!first) throw new Error('The Echo has no active wake word.');

  let active: string[];
  if (objectId === WAKE_WORD_SELECT_OBJECT_IDS.second) {
    if (fold(option) === 'no wake word') {
      active = [first];
    } else {
      const word = matchWakeWord(wake, option);
      active = word.id === first ? [first] : [first, word.id];
    }
  } else {
    active = [matchWakeWord(wake, option).id];
  }
  const updated = await devices.setWakeWord(target.id, active);
  return {
    device: target.name,
    entity: objectId,
    state: { active: updated.active.map((id) => wakeLabelById(updated, id) ?? id) },
  };
}

function wakeWordObjectId(query: string, wake: WakeWordDocument | null): string | null {
  if (!wake) return null;
  const folded = fold(query);
  if (folded === WAKE_WORD_SELECT_OBJECT_IDS.first || folded === 'wake word') {
    return WAKE_WORD_SELECT_OBJECT_IDS.first;
  }
  if (folded === WAKE_WORD_SELECT_OBJECT_IDS.second || folded === 'wake word 2') {
    return wake.maxActive > 1 ? WAKE_WORD_SELECT_OBJECT_IDS.second : null;
  }
  return null;
}

function matchWakeWord(wake: WakeWordDocument, option: string): WakeWordInfo {
  const folded = fold(option);
  const matches = wake.available.filter(
    (word) =>
      fold(word.id) === folded ||
      fold(word.wakeWord) === folded ||
      fold(wakeLabel(word, wake.available)) === folded,
  );
  if (matches.length === 0) {
    throw new Error(
      `The Echo does not offer the wake word "${option}". Options: ${wake.available.map((word) => wakeLabel(word, wake.available)).join(', ')}.`,
    );
  }
  if (matches.length > 1) {
    throw new Error(
      `Several wake words match "${option}": ${matches.map((word) => wakeLabel(word, wake.available)).join(', ')}. Ask which one.`,
    );
  }
  const word = matches[0];
  if (!word) throw new Error(`The Echo does not offer the wake word "${option}".`);
  return word;
}

function wakeLabel(word: WakeWordInfo, available: WakeWordInfo[]): string {
  const sameName = available.filter((candidate) => candidate.wakeWord === word.wakeWord).length;
  if (sameName < 2 || word.languages.length === 0) return word.wakeWord;
  return `${word.wakeWord} (${word.languages.join(', ')})`;
}

function wakeLabelById(wake: WakeWordDocument, id: string): string | null {
  const word = wake.available.find((candidate) => candidate.id === id);
  return word ? wakeLabel(word, wake.available) : null;
}

function entityState(entity: EchoEntity): unknown {
  switch (entity.type) {
    case 'switch':
    case 'binary_sensor':
      return { state: entity.state };
    case 'sensor':
      return { state: entity.state, unit: entity.unit };
    case 'text_sensor':
      return { state: entity.state };
    case 'number':
      return { state: entity.state, unit: entity.unit };
    case 'select':
      return { state: entity.state };
    case 'light':
      return { state: entity.state };
    case 'media_player':
      return {
        state: entity.state
          ? { playing: entity.state.state === 2, volume: entity.state.volume, muted: entity.state.muted }
          : null,
      };
    case 'update':
      return {
        state: entity.state
          ? {
              currentVersion: entity.state.currentVersion,
              latestVersion: entity.state.latestVersion,
              inProgress: entity.state.inProgress,
              progress: entity.state.progress,
            }
          : null,
      };
    case 'button':
      return { pressed: true };
    case 'event':
      return { lastEvent: entity.state };
    case 'service':
      return { callable: true };
    default:
      return { state: null };
  }
}

function lightText(state: Extract<EchoEntity, { type: 'light' }>['state']): string {
  if (!state) return 'unknown';
  return `${state.on ? 'on' : 'off'}, brightness ${Math.round(state.brightness * 100)}%`;
}

function mediaText(state: Extract<EchoEntity, { type: 'media_player' }>['state']): string {
  if (!state) return 'unknown';
  return `${state.state === 2 ? 'playing' : 'stopped'}, volume ${Math.round(state.volume * 100)}%${state.muted ? ', muted' : ''}`;
}

function updateText(state: Extract<EchoEntity, { type: 'update' }>['state']): string {
  if (!state) return 'unknown';
  return `${state.currentVersion} installed, ${state.latestVersion} latest${state.inProgress ? `, installing ${Math.round(state.progress)}%` : ''}`;
}

function onOff(state: boolean | null): string {
  return state === null ? 'unknown' : state ? 'on' : 'off';
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function fold(text: string): string {
  return text.trim().toLowerCase();
}

function numberArg(value: unknown): number {
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number)) throw new Error('Give a number for "value".');
  return number;
}

function colorArg(value: unknown): { r: number; g: number; b: number } {
  const text = String(value ?? '').trim();
  if (!/^#[0-9a-f]{6}$/i.test(text)) throw new Error('Give the colour as #rrggbb.');
  return {
    r: Number.parseInt(text.slice(1, 3), 16) / 255,
    g: Number.parseInt(text.slice(3, 5), 16) / 255,
    b: Number.parseInt(text.slice(5, 7), 16) / 255,
  };
}

function notExposed(entity: string): Error {
  return new Error(`"${entity}" is not exposed to voice. Ask the owner to turn on "Expose to voice" for it.`);
}
