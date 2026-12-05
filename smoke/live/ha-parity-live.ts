/**
 * Live Home Assistant parity check against the real Echos on stage.
 *
 *   node smoke/live/ha-parity-live.ts --base http://192.168.100.3:8063
 *
 * This is NOT part of `npm test` and never runs in CI. It talks to the Echos
 * only through Cortecho's HTTP API and only performs the writes the owner
 * allowed, each restored to its original value right after:
 *
 *   wake word (and slot 2), do_not_disturb, mute, media volume,
 *   equalizer_bass, light_ring, led_brightness, identify, Assist timers,
 *   one exposure toggle, a firmware check.
 *
 * `restart`, `factory_reset`, firmware `install`, Drop In, `arbitration_key`,
 * `light_ring_leds`, Bluetooth pairing/search/play and media URLs are never
 * sent. The allow-list below is the code barrier.
 *
 * Exit code: 0 when every step passed, 1 otherwise. A write that does not come
 * back to its original value stops the run.
 */
import type { EchoEntitiesDocument, EchoEntity, EchoTimer, EchoTimersDocument } from '@cortecho/shared';
import { FakeEntities } from '../../apps/api/src/esphome/fake-echo-entities.ts';
import { CortechoApi, SmokeApiError } from '../harness/cortecho-api.ts';

const DEFAULT_BASE = 'http://192.168.100.3:8063';

/** The only object ids this script may write, and the only actions it may send. */
const ALLOWED = {
  switches: new Set(['do_not_disturb', 'mute']),
  numbers: new Set(['equalizer_bass', 'led_brightness']),
  lights: new Set(['light_ring']),
  buttons: new Set(['identify']),
  mediaPlayers: new Set(['media_player']),
  updates: new Set(['firmware']),
  exposures: new Set(['wake_sound']),
} as const;

const FORBIDDEN_ACTIONS = new Set([
  'restart',
  'factory_reset',
  'install',
  'drop_in',
  'arbitration_key',
  'light_ring_leds',
  'bluetooth_pairing',
  'bluetooth_speaker_search',
  'play_on_bluetooth_speaker',
]);

type Result = { ok: boolean; name: string; sent: string; reported: string; ms: number };

class StopRun extends Error {}

const results: Result[] = [];
let stopping = false;

function oneLine(value: unknown, max = 180): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text === undefined ? 'undefined' : text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function record(ok: boolean, name: string, sent: string, reported: string, ms: number): void {
  results.push({ ok, name, sent, reported, ms });
  const status = ok ? 'PASS' : 'FAIL';
  console.log(
    `${status} ${name} | sent=${oneLine(sent)} | reported=${oneLine(reported)} | ${Math.round(ms)}ms`,
  );
}

function detail(message: string): void {
  console.log(`     ${message}`);
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readStep(name: string, sent: string, run: () => Promise<string>): Promise<boolean> {
  const started = performance.now();
  try {
    const reported = await run();
    record(true, name, sent, reported, performance.now() - started);
    return true;
  } catch (error) {
    record(false, name, sent, errorText(error), performance.now() - started);
    return false;
  }
}

/** A step that also returns a value (a started timer, a fresh document). */
async function valueStep<T>(
  name: string,
  sent: string,
  run: () => Promise<{ reported: string; value: T }>,
): Promise<T> {
  const started = performance.now();
  try {
    const { reported, value } = await run();
    record(true, name, sent, reported, performance.now() - started);
    return value;
  } catch (error) {
    record(false, name, sent, errorText(error), performance.now() - started);
    throw error;
  }
}

function errorText(error: unknown): string {
  if (error instanceof SmokeApiError) return `${error.status} ${oneLine(error.body)}`;
  return error instanceof Error ? error.message : String(error);
}

function parseBase(): string {
  const args = process.argv.slice(2);
  const index = args.indexOf('--base');
  if (index >= 0 && args[index + 1]) return args[index + 1] as string;
  return DEFAULT_BASE;
}

function byObjectId(
  document: EchoEntitiesDocument,
  objectId: string,
  type?: EchoEntity['type'],
): EchoEntity | null {
  return (
    document.entities.find((entity) => entity.objectId === objectId && (!type || entity.type === type)) ??
    null
  );
}

function groupCounts(entities: EchoEntity[]): string {
  const byType = new Map<string, number>();
  const byCategory = new Map<string, number>();
  for (const entity of entities) {
    byType.set(entity.type, (byType.get(entity.type) ?? 0) + 1);
    byCategory.set(entity.entityCategory, (byCategory.get(entity.entityCategory) ?? 0) + 1);
  }
  return `${entities.length} entities | types ${oneLine(Object.fromEntries(byType), 300)} | categories ${oneLine(
    Object.fromEntries(byCategory),
  )}`;
}

// ---------------------------------------------------------------------------
// Read checks
// ---------------------------------------------------------------------------

/** Field-by-field comparison with the simulator's catalogue (state and key are per-Echo). */
function compareCatalogue(real: EchoEntitiesDocument): string[] {
  const fake = new FakeEntities().list();
  const differences: string[] = [];
  const key = (entity: EchoEntity) => `${entity.objectId}:${entity.type}`;
  const fakeByKey = new Map(fake.map((entity) => [key(entity), entity]));
  const realByKey = new Map(real.entities.map((entity) => [key(entity), entity]));

  for (const [id, entity] of realByKey) {
    if (!fakeByKey.has(id)) differences.push(`real only: ${id} (${entity.name})`);
  }
  for (const [id, entity] of fakeByKey) {
    if (!realByKey.has(id)) differences.push(`FakeEcho only: ${id} (${entity.name})`);
  }
  for (const [id, realEntity] of realByKey) {
    const fakeEntity = fakeByKey.get(id);
    if (!fakeEntity) continue;
    const fields: Record<string, unknown> = {
      name: fakeEntity.name,
      icon: fakeEntity.icon,
      entityCategory: fakeEntity.entityCategory,
      deviceClass: fakeEntity.deviceClass,
      disabledByDefault: fakeEntity.disabledByDefault,
      secret: fakeEntity.secret,
    };
    if (realEntity.type === 'number' && fakeEntity.type === 'number') {
      Object.assign(fields, {
        unit: fakeEntity.unit,
        min: fakeEntity.min,
        max: fakeEntity.max,
        step: fakeEntity.step,
        mode: fakeEntity.mode,
      });
    }
    if (realEntity.type === 'sensor' && fakeEntity.type === 'sensor') fields.unit = fakeEntity.unit;
    if (realEntity.type === 'select' && fakeEntity.type === 'select') fields.options = fakeEntity.options;
    if (realEntity.type === 'light' && fakeEntity.type === 'light') {
      fields.colorModes = fakeEntity.colorModes;
      fields.effects = fakeEntity.effects;
    }
    if (realEntity.type === 'event' && fakeEntity.type === 'event') fields.eventTypes = fakeEntity.eventTypes;
    if (realEntity.type === 'service' && fakeEntity.type === 'service') {
      fields.args = fakeEntity.args;
      fields.description = fakeEntity.description;
    }
    for (const [field, fakeValue] of Object.entries(fields)) {
      const realValue = (realEntity as unknown as Record<string, unknown>)[field];
      if (JSON.stringify(fakeValue) !== JSON.stringify(realValue)) {
        differences.push(
          `${id}.${field}: FakeEcho=${oneLine(fakeValue, 120)} real=${oneLine(realValue, 120)}`,
        );
      }
    }
  }
  return differences;
}

async function readEntityCatalogue(api: CortechoApi, deviceId: number, name: string): Promise<void> {
  let document: EchoEntitiesDocument | null = null;
  const ok = await readStep(`entities ${name}`, 'GET /entities', async () => {
    document = await api.entities(deviceId);
    assert(document.connected, 'the Echo is not connected');
    assert(document.listed, 'the Echo has not finished listing entities');
    assert(document.entities.length > 0, 'the entity list is empty');
    const services = document.entities.filter((entity) => entity.type === 'service');
    assert(!services.some((entity) => entity.secret), 'a service is marked secret');
    return groupCounts(document.entities);
  });
  if (!ok || !document) return;

  await readStep(`catalogue ${name} vs FakeEcho`, 'compare entity fields', async () => {
    const differences = compareCatalogue(document as EchoEntitiesDocument);
    if (differences.length > 0) {
      for (const difference of differences) detail(difference);
      throw new Error(`${differences.length} difference(s) from FakeEcho`);
    }
    return 'identical to FakeEcho';
  });
}

async function readWakeWord(api: CortechoApi, deviceId: number, name: string): Promise<void> {
  await readStep(`wake word ${name}`, 'GET /wake-word', async () => {
    const document = await api.wakeWord(deviceId);
    assert(document.connected, 'the Echo is not connected');
    assert(document.loaded, 'no VoiceAssistantConfigurationResponse arrived');
    assert(document.available.length > 0, 'no wake words offered');
    assert(document.active.length > 0, 'no active wake word reported');
    assert(document.maxActive >= document.active.length, 'maxActive is smaller than the active list');
    const ids = new Set(document.available.map((word) => word.id));
    for (const active of document.active) assert(ids.has(active), `active "${active}" is not offered`);
    const available = document.available.map((word) => `${word.wakeWord} (${word.id})`).join(', ');
    return `available=[${available}] active=[${document.active.join(', ')}] max=${document.maxActive}`;
  });
}

async function readTimersSupported(api: CortechoApi, deviceId: number, name: string): Promise<void> {
  await readStep(`TIMERS ${name}`, 'GET /timers', async () => {
    const document = await api.timers(deviceId);
    assert(document.connected, 'the Echo is not connected');
    assert(document.supported, 'the Echo does not advertise the TIMERS feature');
    return `supported=true timers=${document.timers.length} ringing=${document.ringing.active}`;
  });
}

async function readEvents(api: CortechoApi, deviceId: number, name: string): Promise<void> {
  await readStep(`events ${name}`, 'GET /events', async () => {
    const document = await api.events(deviceId);
    assert(Array.isArray(document.events), 'events is not an array');
    for (const event of document.events) {
      assert(typeof event.key === 'number', 'an event has no key');
      assert(typeof event.objectId === 'string' && event.objectId.length > 0, 'an event has no objectId');
      assert(typeof event.eventType === 'string' && event.eventType.length > 0, 'an event has no eventType');
      assert(!Number.isNaN(Date.parse(event.at)), 'an event has no timestamp');
    }
    return `${document.events.length} event(s)${document.events[0] ? `, newest ${document.events[0].objectId}=${document.events[0].eventType}` : ''}`;
  });
}

// ---------------------------------------------------------------------------
// Allowed writes, each restored
// ---------------------------------------------------------------------------

function commandGuard(entity: EchoEntity): void {
  const objectId = entity.objectId;
  if (FORBIDDEN_ACTIONS.has(objectId)) throw new StopRun(`refusing a write to forbidden ${objectId}`);
  const allowed =
    (entity.type === 'switch' && ALLOWED.switches.has(objectId)) ||
    (entity.type === 'number' && ALLOWED.numbers.has(objectId)) ||
    (entity.type === 'light' && ALLOWED.lights.has(objectId)) ||
    (entity.type === 'button' && ALLOWED.buttons.has(objectId)) ||
    (entity.type === 'media_player' && ALLOWED.mediaPlayers.has(objectId)) ||
    (entity.type === 'update' && ALLOWED.updates.has(objectId));
  if (!allowed) throw new StopRun(`refusing a write to ${entity.type} ${objectId}: not in the allow-list`);
}

async function refreshEntity(
  api: CortechoApi,
  deviceId: number,
  objectId: string,
  type: EchoEntity['type'],
): Promise<EchoEntity> {
  const document = await api.entities(deviceId);
  const entity = byObjectId(document, objectId, type);
  assert(entity, `the Echo no longer lists ${type} ${objectId}`);
  return entity;
}

/**
 * Run one write and always attempt to restore it. If the restore does not
 * verify, try exactly once more and then stop the whole run.
 */
async function writeAndRestore(
  name: string,
  sent: string,
  change: () => Promise<string>,
  restore: () => Promise<void>,
): Promise<void> {
  const started = performance.now();
  let changeError: unknown = null;
  let reported = '';
  try {
    reported = await change();
  } catch (error) {
    changeError = error;
    reported = `change failed: ${errorText(error)}`;
  }

  let restoreError: unknown = null;
  try {
    await restore();
  } catch (error) {
    restoreError = error;
    try {
      await restore();
      restoreError = null;
    } catch (second) {
      restoreError = second;
    }
  }

  if (restoreError) {
    record(
      false,
      `${name} (restore)`,
      sent,
      `RESTORE FAILED: ${errorText(restoreError)}`,
      performance.now() - started,
    );
    stopping = true;
    throw new StopRun(`${name} did not return to its original value; stopping`);
  }
  record(changeError === null, name, sent, reported, performance.now() - started);
}

async function writeSwitch(
  api: CortechoApi,
  deviceId: number,
  name: string,
  objectId: string,
): Promise<void> {
  const before = await refreshEntity(api, deviceId, objectId, 'switch');
  assert(before.type === 'switch', `${objectId} is not a switch`);
  const original = before.state;
  assert(typeof original === 'boolean', `${objectId} has no boolean state`);
  commandGuard(before);
  const next = !original;
  await writeAndRestore(
    `${name} ${objectId}`,
    `POST switch ${original} -> ${next}`,
    async () => {
      const result = await api.commandEntity(deviceId, before.key, { type: 'switch', state: next });
      assert(result.entity.type === 'switch', 'the Echo returned another entity');
      assert(result.entity.state === next, `the Echo reported ${String(result.entity.state)}`);
      return `reported ${String(result.entity.state)}`;
    },
    async () => {
      const current = await refreshEntity(api, deviceId, objectId, 'switch');
      if (current.type === 'switch' && current.state === original) return;
      const result = await api.commandEntity(deviceId, current.key, { type: 'switch', state: original });
      assert(result.entity.type === 'switch' && result.entity.state === original, 'restore not confirmed');
    },
  );
}

async function writeNumber(
  api: CortechoApi,
  deviceId: number,
  name: string,
  objectId: string,
  next: number,
): Promise<void> {
  const before = await refreshEntity(api, deviceId, objectId, 'number');
  assert(before.type === 'number', `${objectId} is not a number`);
  const original = before.state;
  assert(typeof original === 'number', `${objectId} has no numeric state`);
  commandGuard(before);
  const target = Math.min(before.max, Math.max(before.min, next));
  await writeAndRestore(
    `${name} ${objectId}`,
    `POST number ${original} -> ${target}`,
    async () => {
      const result = await api.commandEntity(deviceId, before.key, { type: 'number', value: target });
      assert(result.entity.type === 'number', 'the Echo returned another entity');
      assert(result.entity.state === target, `the Echo reported ${String(result.entity.state)}`);
      return `reported ${String(result.entity.state)}`;
    },
    async () => {
      const current = await refreshEntity(api, deviceId, objectId, 'number');
      if (current.type === 'number' && current.state === original) return;
      const result = await api.commandEntity(deviceId, current.key, { type: 'number', value: original });
      assert(result.entity.type === 'number' && result.entity.state === original, 'restore not confirmed');
    },
  );
}

async function writeVolume(api: CortechoApi, deviceId: number): Promise<void> {
  const before = await refreshEntity(api, deviceId, 'media_player', 'media_player');
  assert(before.type === 'media_player' && before.state, 'the media player has no state');
  commandGuard(before);
  const original = before.state.volume;
  const target = Math.abs(original - 0.3) > 0.05 ? 0.3 : 0.6;
  await writeAndRestore(
    'media volume media_player',
    `POST media_player volume ${original} -> ${target}`,
    async () => {
      const result = await api.commandEntity(deviceId, before.key, { type: 'media_player', volume: target });
      assert(
        result.entity.type === 'media_player' && result.entity.state,
        'the Echo returned no media state',
      );
      assert(
        Math.abs(result.entity.state.volume - target) <= 0.01,
        `the Echo reported ${result.entity.state.volume}`,
      );
      return `reported volume ${result.entity.state.volume}`;
    },
    async () => {
      const current = await refreshEntity(api, deviceId, 'media_player', 'media_player');
      if (current.type !== 'media_player' || !current.state) throw new Error('no media state');
      if (Math.abs(current.state.volume - original) <= 0.01) return;
      const result = await api.commandEntity(deviceId, current.key, {
        type: 'media_player',
        volume: original,
      });
      assert(
        result.entity.type === 'media_player' &&
          result.entity.state &&
          Math.abs(result.entity.state.volume - original) <= 0.01,
        'restore not confirmed',
      );
    },
  );
}

async function writeLight(api: CortechoApi, deviceId: number): Promise<void> {
  const before = await refreshEntity(api, deviceId, 'light_ring', 'light');
  assert(before.type === 'light' && before.state, 'the light ring has no state');
  commandGuard(before);
  const original = before.state;
  const next = { on: true, brightness: 0.4, rgb: { r: 1, g: 0, b: 0 } };
  await writeAndRestore(
    'light_ring light_ring',
    `POST light on=true brightness=0.4 rgb=#ff0000 (was on=${original.on} brightness=${original.brightness})`,
    async () => {
      const result = await api.commandEntity(deviceId, before.key, {
        type: 'light',
        state: next.on,
        brightness: next.brightness,
        rgb: next.rgb,
      });
      assert(result.entity.type === 'light' && result.entity.state, 'the Echo returned no light state');
      const state = result.entity.state;
      assert(state.on === next.on, `on reported ${state.on}`);
      assert(Math.abs(state.brightness - next.brightness) <= 0.01, `brightness reported ${state.brightness}`);
      assert(
        Math.abs(state.red - next.rgb.r) <= 0.01 &&
          Math.abs(state.green - next.rgb.g) <= 0.01 &&
          Math.abs(state.blue - next.rgb.b) <= 0.01,
        `rgb reported ${state.red},${state.green},${state.blue}`,
      );
      return `on=${state.on} brightness=${state.brightness} rgb=${state.red},${state.green},${state.blue} effect=${state.effect}`;
    },
    async () => {
      const current = await refreshEntity(api, deviceId, 'light_ring', 'light');
      if (current.type !== 'light' || !current.state) throw new Error('no light state');
      const state = current.state;
      if (
        state.on === original.on &&
        Math.abs(state.brightness - original.brightness) <= 0.01 &&
        Math.abs(state.red - original.red) <= 0.01 &&
        Math.abs(state.green - original.green) <= 0.01 &&
        Math.abs(state.blue - original.blue) <= 0.01
      ) {
        return;
      }
      const result = await api.commandEntity(deviceId, current.key, {
        type: 'light',
        state: original.on,
        brightness: original.brightness,
        rgb: { r: original.red, g: original.green, b: original.blue },
      });
      assert(
        result.entity.type === 'light' && result.entity.state?.on === original.on,
        'restore not confirmed',
      );
    },
  );
}

async function writeWakeWord(api: CortechoApi, deviceId: number): Promise<void> {
  const before = await api.wakeWord(deviceId);
  assert(before.available.length > 0, 'no wake words offered');
  const original = [...before.active];
  const offered = before.available.map((word) => word.id);
  const target = offered.find((id) => !original.includes(id));
  assert(target, 'no other wake word to switch to');

  await writeAndRestore(
    'wake word',
    `PUT wake-word ${original.join(',')} -> ${target}`,
    async () => {
      const document = await api.setWakeWord(deviceId, [target]);
      assert(document.active.includes(target), `the Echo reported [${document.active.join(', ')}]`);
      return `active=[${document.active.join(', ')}]`;
    },
    async () => {
      const current = await api.wakeWord(deviceId);
      if (current.active.length === original.length && original.every((id) => current.active.includes(id)))
        return;
      const document = await api.setWakeWord(deviceId, original);
      assert(
        document.active.length === original.length && original.every((id) => document.active.includes(id)),
        'restore not confirmed',
      );
    },
  );

  // Wake word 2: only while the Echo offers a second active slot.
  if (before.maxActive < 2 || offered.length < 2) {
    record(true, 'wake word 2', 'not offered', `maxActive=${before.maxActive}`, 0);
    return;
  }
  const second = offered.find((id) => id !== original[0]);
  if (!second) {
    record(true, 'wake word 2', 'not offered', 'no second word', 0);
    return;
  }
  const next = [original[0] as string, second];
  await writeAndRestore(
    'wake word 2',
    `PUT wake-word ${original.join(',')} -> ${next.join(',')}`,
    async () => {
      const document = await api.setWakeWord(deviceId, next);
      assert(
        next.every((id) => document.active.includes(id)),
        `the Echo reported [${document.active.join(', ')}]`,
      );
      return `active=[${document.active.join(', ')}] max=${document.maxActive}`;
    },
    async () => {
      const current = await api.wakeWord(deviceId);
      if (current.active.length === original.length && original.every((id) => current.active.includes(id)))
        return;
      const document = await api.setWakeWord(deviceId, original);
      assert(
        document.active.length === original.length && original.every((id) => document.active.includes(id)),
        'restore not confirmed',
      );
    },
  );
}

async function writeExposure(api: CortechoApi, deviceId: number): Promise<void> {
  const document = await api.entities(deviceId);
  for (const objectId of ALLOWED.exposures) {
    const entity = byObjectId(document, objectId);
    if (!entity) continue;
    const original = document.exposures[objectId] ?? false;
    const next = !original;
    await writeAndRestore(
      `exposure ${objectId}`,
      `PUT exposure exposed=${original} -> ${next}`,
      async () => {
        const result = await api.putExposure(deviceId, objectId, next);
        assert(result.exposed === next, `the API reported exposed=${result.exposed}`);
        const after = await api.entities(deviceId);
        assert(
          after.exposures[objectId] === next,
          `the document reported ${String(after.exposures[objectId])}`,
        );
        return `exposed=${result.exposed}`;
      },
      async () => {
        const current = await api.entities(deviceId);
        if ((current.exposures[objectId] ?? false) === original) return;
        await api.putExposure(deviceId, objectId, original);
        const after = await api.entities(deviceId);
        assert((after.exposures[objectId] ?? false) === original, 'restore not confirmed');
      },
    );
    return;
  }
  record(false, 'exposure', 'PUT exposure', 'the Echo lists none of the allow-listed entities', 0);
}

async function writeFirmwareCheck(api: CortechoApi, deviceId: number): Promise<void> {
  const before = await refreshEntity(api, deviceId, 'firmware', 'update');
  commandGuard(before);
  await readStep('firmware check', 'POST update check', async () => {
    const result = await api.commandEntity(deviceId, before.key, { type: 'update', action: 'check' });
    assert(result.entity.type === 'update', 'the Echo returned another entity');
    return `current=${result.entity.state?.currentVersion ?? '?'} latest=${result.entity.state?.latestVersion ?? '?'}`;
  });
}

async function writeIdentifyAndEvents(api: CortechoApi, deviceId: number, name: string): Promise<void> {
  const before = await api.events(deviceId);
  const beforeCount = before.events.length;
  const identify = await refreshEntity(api, deviceId, 'identify', 'button');
  commandGuard(identify);
  const started = performance.now();
  try {
    await api.commandEntity(deviceId, identify.key, { type: 'button' });
    await sleep(800);
    const after = await api.events(deviceId);
    for (const event of after.events) {
      assert(typeof event.eventType === 'string' && event.eventType.length > 0, 'an event has no eventType');
    }
    const added = after.events.length - beforeCount;
    record(
      true,
      `identify + events ${name}`,
      'POST button identify, then GET /events',
      `identify sent; ${after.events.length} event(s), ${added > 0 ? `${added} new` : 'no new event entity'}`,
      performance.now() - started,
    );
  } catch (error) {
    record(
      false,
      `identify + events ${name}`,
      'POST button identify',
      errorText(error),
      performance.now() - started,
    );
  }
}

async function poll<T>(
  label: string,
  run: () => Promise<T>,
  done: (value: T) => boolean,
  timeoutMs: number,
): Promise<T> {
  const started = Date.now();
  let last: T | undefined;
  while (Date.now() - started < timeoutMs) {
    last = await run();
    if (done(last)) return last;
    await sleep(250);
  }
  throw new Error(`${label} timed out: ${oneLine(last)}`);
}

async function writeTimers(api: CortechoApi, deviceId: number): Promise<void> {
  let running: EchoTimer | null = null;
  try {
    running = await valueStep('timer 60 s start', 'POST timer live test 60 s', async () => {
      const { timer } = await api.startTimer(deviceId, { seconds: 60, name: 'live test' });
      assert(timer.name === 'live test', `name reported "${timer.name}"`);
      assert(timer.createdSeconds === 60, `createdSeconds reported ${timer.createdSeconds}`);
      assert(timer.active, 'the timer started paused');
      return {
        value: timer,
        reported: `id=${timer.id} name=${timer.name} remaining=${timer.remainingSeconds}`,
      };
    });
    const started = running;

    await readStep('timer 60 s read back', 'GET /timers', async () => {
      const document = await api.timers(deviceId);
      const found = document.timers.find((timer) => timer.id === started.id);
      assert(found, 'the timer is not in the list');
      assert(
        found.remainingSeconds > 0 && found.remainingSeconds <= 60,
        `remaining ${found.remainingSeconds}`,
      );
      return `remaining=${found.remainingSeconds} active=${found.active}`;
    });

    running = await valueStep('timer 60 s pause', 'POST timer pause', async () => {
      const { timer } = await api.timerCommand(deviceId, started.id, { action: 'pause' });
      assert(timer && !timer.active, 'the timer did not pause');
      return { value: timer, reported: `active=${timer.active} remaining=${timer.remainingSeconds}` };
    });
    const paused = running;

    running = await valueStep('timer 60 s resume', 'POST timer resume', async () => {
      const { timer } = await api.timerCommand(deviceId, paused.id, { action: 'resume' });
      assert(timer?.active, 'the timer did not resume');
      return { value: timer, reported: `active=${timer.active} remaining=${timer.remainingSeconds}` };
    });
    const resumed = running;

    await readStep('timer 60 s cancel', 'POST timer cancel', async () => {
      const { timer } = await api.timerCommand(deviceId, resumed.id, { action: 'cancel' });
      assert(timer === null, 'cancel returned a timer');
      const document = await api.timers(deviceId);
      assert(!document.timers.some((item) => item.id === resumed.id), 'the timer is still listed');
      return 'cancelled, not listed';
    });
    running = null;
  } finally {
    if (running) {
      try {
        await api.timerCommand(deviceId, running.id, { action: 'cancel' });
      } catch {
        // Best effort: the run is already failing.
      }
    }
  }

  let short: EchoTimer | null = null;
  try {
    short = await valueStep('timer 5 s start', 'POST timer live test short 5 s', async () => {
      const { timer } = await api.startTimer(deviceId, { seconds: 5, name: 'live test short' });
      assert(timer.active, 'the timer started paused');
      return {
        value: timer,
        reported: `id=${timer.id} name=${timer.name} remaining=${timer.remainingSeconds}`,
      };
    });
    const shortTimer = short;

    const ringing = await poll(
      'timer ringing',
      () => api.timers(deviceId),
      (document: EchoTimersDocument) => document.ringing.active,
      20_000,
    );
    await readStep('timer 5 s rings', 'GET /timers until ringing', async () => {
      assert(
        ringing.ringing.names.includes('live test short'),
        `ringing names ${oneLine(ringing.ringing.names)}`,
      );
      const entities = await api.entities(deviceId);
      const sensor = byObjectId(entities, 'timer_ringing', 'binary_sensor');
      assert(sensor?.type === 'binary_sensor' && sensor.state === true, 'timer_ringing did not go on');
      return `ringing=[${ringing.ringing.names.join(', ')}] timer_ringing=true`;
    });

    await readStep('timer 5 s stop ringing', 'POST /timers/stop-ringing', async () => {
      const result = await api.stopTimerRinging(deviceId);
      assert(result.ringing === false, `the API reported ringing=${result.ringing}`);
      const quiet = await poll(
        'timer_ringing off',
        () => api.entities(deviceId),
        (document: EchoEntitiesDocument) => {
          const sensor = byObjectId(document, 'timer_ringing', 'binary_sensor');
          return sensor?.type === 'binary_sensor' && sensor.state === false;
        },
        10_000,
      );
      const sensor = byObjectId(quiet, 'timer_ringing', 'binary_sensor');
      assert(sensor?.type === 'binary_sensor' && sensor.state === false, 'timer_ringing stayed on');
      return 'timer_ringing=false';
    });
    short = null;

    // The finished timer is removed by Cortecho; make sure it is gone.
    const document = await api.timers(deviceId);
    assert(!document.timers.some((timer) => timer.id === shortTimer.id), 'the short timer is still listed');
  } finally {
    if (short) {
      try {
        await api.timerCommand(deviceId, short.id, { action: 'cancel' });
      } catch {
        // Best effort.
      }
    }
  }
}

async function runDevice(api: CortechoApi, deviceId: number, name: string): Promise<void> {
  console.log(`\n# ${name} (device ${deviceId})`);
  await readEntityCatalogue(api, deviceId, name);
  await readWakeWord(api, deviceId, name);
  await readTimersSupported(api, deviceId, name);
  await readEvents(api, deviceId, name);

  await writeSwitch(api, deviceId, name, 'do_not_disturb');
  await writeSwitch(api, deviceId, name, 'mute');
  await writeVolume(api, deviceId);
  const bass = await refreshEntity(api, deviceId, 'equalizer_bass', 'number');
  assert(bass.type === 'number', 'equalizer_bass is not a number');
  const bassValue = bass.state ?? 0;
  await writeNumber(
    api,
    deviceId,
    name,
    'equalizer_bass',
    bassValue >= bass.max ? bassValue - 1 : bassValue + 1,
  );
  await writeLight(api, deviceId);
  const led = await refreshEntity(api, deviceId, 'led_brightness', 'number');
  assert(led.type === 'number', 'led_brightness is not a number');
  await writeNumber(api, deviceId, name, 'led_brightness', (led.state ?? 0) >= 50 ? 0 : 50);
  await writeWakeWord(api, deviceId);
  await writeExposure(api, deviceId);
  await writeFirmwareCheck(api, deviceId);
  await writeTimers(api, deviceId);
  await writeIdentifyAndEvents(api, deviceId, name);
}

async function main(): Promise<void> {
  const api = new CortechoApi(parseBase());
  const devices = await api.listDevices();
  const real = devices.filter(
    (device) => device.kind === 'echo' && device.enabled && device.state === 'connected',
  );
  if (real.length === 0) throw new Error('no enabled, connected Echo on this Cortecho');
  console.log(`Cortecho ${api.baseUrl}: ${real.length} connected Echo(s)`);

  for (const device of real) {
    if (stopping) break;
    try {
      await runDevice(api, device.id, device.name);
    } catch (error) {
      if (error instanceof StopRun) break;
      record(false, `${device.name} aborted`, 'run device', errorText(error), 0);
    }
  }

  const failed = results.filter((result) => !result.ok);
  console.log(`\n${results.length - failed.length}/${results.length} steps passed`);
  if (failed.length > 0) {
    for (const result of failed) console.log(`FAILED: ${result.name} — ${result.reported}`);
  }
  if (stopping) console.log('STOPPED: a value did not return to its original state.');
  process.exitCode = failed.length === 0 && !stopping ? 0 : 1;
}

main().catch((error) => {
  console.error(`FAIL run | ${errorText(error)}`);
  process.exitCode = 1;
});
