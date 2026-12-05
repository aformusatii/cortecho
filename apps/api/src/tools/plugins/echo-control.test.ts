import type { EchoEntity } from '@cortecho/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeEcho, type FakeEchoOptions } from '../../esphome/fake-echo.ts';
import { HASSMIC_KEY } from '../../esphome/fake-echo-entities.ts';
import { createTestRuntime, waitUntil } from '../../test-support.ts';

let ctx: ReturnType<typeof createTestRuntime> | null = null;
let echoes: FakeEcho[] = [];

afterEach(async () => {
  await ctx?.devices.stopAll();
  await Promise.all(echoes.map((echo) => echo.stop()));
  ctx?.sqlite.close();
  ctx = null;
  echoes = [];
});

const json = (value: string) => JSON.parse(value) as Record<string, unknown>;

async function oneEcho(options: FakeEchoOptions = {}) {
  const echo = new FakeEcho({ timing: 'fast', ...options });
  echoes.push(echo);
  const port = await echo.start();
  ctx = createTestRuntime({
    devices: [{ name: 'Kitchen', port }],
    confirmTimeoutMs: 1500,
  });
  await ctx.startDevices();
  await waitUntil(() => echo.isSubscribed && ctx?.client.isConnected === true);
  const id = ctx.created[0]?.id;
  if (id === undefined) throw new Error('expected a device');
  await waitUntil(() => ctx?.devices.entitiesDocument(id).listed === true);
  return { runtime: ctx, id, echo };
}

function snapshot(deviceId: number | null) {
  if (!ctx) throw new Error('not set up');
  return ctx.runtime.tools.snapshot({
    settings: ctx.settings.current().settings,
    deviceId,
  });
}

async function control(deviceId: number | null, args: Record<string, unknown>) {
  const set = snapshot(deviceId);
  return set.call('echo_control', JSON.stringify(args), { deviceId });
}

function description(deviceId: number | null): string {
  const definition = snapshot(deviceId)
    .definitions()
    .find((candidate) => candidate.name === 'echo_control');
  return definition?.description ?? '';
}

const testSelect: EchoEntity = {
  key: 999,
  objectId: 'test_select',
  name: 'Test select',
  icon: null,
  entityCategory: 'config',
  deviceClass: null,
  disabledByDefault: false,
  secret: false,
  type: 'select',
  options: ['one', 'two'],
  state: 'one',
};

describe('echo_control tool', () => {
  it('lists only exposed entities and is not gated by TOOLS_ALLOW_DESTRUCTIVE', async () => {
    const { id } = await oneEcho();
    const text = description(id);
    expect(text).toContain('do_not_disturb');
    expect(text).toContain('light_ring');
    expect(text).toContain('media_player');
    expect(text).not.toContain('equalizer_bass');
    expect(text).not.toContain('restart (button');
    expect(text).not.toContain('firmware (update');
    expect(text).not.toContain('sendspin_pairing_token');
    expect(text).not.toContain('wake_word_select');

    const result = await control(id, { entity: 'do_not_disturb', action: 'turn_on' });
    expect(result.ok).toBe(true);
    expect(json(result.output)).toMatchObject({ entity: 'do_not_disturb', state: { state: true } });
    expect(echoes[0]?.entities.findByObjectId('do_not_disturb')).toMatchObject({ state: true });

    const off = await control(id, { entity: 'do_not_disturb', action: 'turn_off' });
    expect(off.ok).toBe(true);
    expect(echoes[0]?.entities.findByObjectId('do_not_disturb')).toMatchObject({ state: false });
  });

  it('writes numbers, selects, lights, media and buttons, and refuses bad values', async () => {
    const { runtime, id, echo } = await oneEcho({ extraEntities: [testSelect] });
    for (const objectId of [
      'equalizer_bass',
      'test_select',
      'light_ring',
      'media_player',
      'identify',
      'firmware',
    ]) {
      runtime.exposures.set(id, objectId, true);
    }

    const number = await control(id, { entity: 'equalizer_bass', action: 'set_number', value: 3 });
    expect(number.ok).toBe(true);
    expect(echo.entities.findByObjectId('equalizer_bass')).toMatchObject({ state: 3 });

    const outOfRange = await control(id, { entity: 'equalizer_bass', action: 'set_number', value: 99 });
    expect(outOfRange.ok).toBe(false);
    expect(outOfRange.output).toMatch(/between -6 and 6/);

    const select = await control(id, { entity: 'test_select', action: 'select_option', option: 'two' });
    expect(select.ok).toBe(true);
    expect(echo.entities.findByObjectId('test_select')).toMatchObject({ state: 'two' });

    const brightness = await control(id, { entity: 'light_ring', action: 'set_brightness', value: 30 });
    expect(brightness.ok).toBe(true);
    const light = echo.entities.findByObjectId('light_ring');
    if (light?.type !== 'light' || !light.state) throw new Error('light missing');
    expect(light.state.brightness).toBeCloseTo(0.3, 4);

    const color = await control(id, { entity: 'light_ring', action: 'set_color', color: '#ff0000' });
    expect(color.ok).toBe(true);
    expect(echo.entities.findByObjectId('light_ring')).toMatchObject({
      state: { red: 1, green: 0, blue: 0 },
    });

    const volume = await control(id, { entity: 'media_player', action: 'set_volume', value: 50 });
    expect(volume.ok).toBe(true);
    expect(echo.entities.findByObjectId('media_player')).toMatchObject({ state: { volume: 0.5 } });

    // M3's rule: mute writes the Echo's mute switch, not the media command.
    const muted = await control(id, { entity: 'media_player', action: 'mute' });
    expect(muted.ok).toBe(true);
    expect(json(muted.output)).toMatchObject({ entity: 'mute', state: { state: true } });
    expect(echo.entities.findByObjectId('mute')).toMatchObject({ state: true });
    const unmuted = await control(id, { entity: 'media_player', action: 'unmute' });
    expect(unmuted.ok).toBe(true);
    expect(echo.entities.findByObjectId('mute')).toMatchObject({ state: false });

    const stop = await control(id, { entity: 'media_player', action: 'stop' });
    expect(stop.ok).toBe(true);
    expect(echo.entities.findByObjectId('media_player')).toMatchObject({ state: { state: 1 } });

    const press = await control(id, { entity: 'identify', action: 'press' });
    expect(press.ok).toBe(true);
    await waitUntil(() => echo.entities.buttonPresses.includes(HASSMIC_KEY.IDENTIFY));

    const check = await control(id, { entity: 'firmware', action: 'check_update' });
    expect(check.ok).toBe(true);
    expect(json(check.output)).toMatchObject({ entity: 'firmware', sent: true, action: 'check' });

    // The install needs a spoken yes first; the confirmed call then hits the
    // manager's plaintext refusal.
    const session = { history: [], lastTurnAt: 0, turnSeq: 0, pendingAction: null };
    const install = (turnNumber: number) =>
      snapshot(id).call('echo_control', JSON.stringify({ entity: 'firmware', action: 'install_update' }), {
        deviceId: id,
        session,
        turnNumber,
      });
    expect((await install(1)).pending).toBe(true);
    const refused = await install(2);
    expect(refused.ok).toBe(false);
    expect(refused.output).toMatch(/encrypted link/);
  });

  it('exposes read-only sensors for get questions', async () => {
    const { runtime, id } = await oneEcho();
    runtime.exposures.set(id, 'arbitration_peers', true);
    expect(description(id)).toContain('arbitration_peers');

    const result = await control(id, { entity: 'arbitration_peers', action: 'get' });
    expect(result.ok).toBe(true);
    expect(json(result.output)).toMatchObject({
      entity: 'arbitration_peers',
      state: { unit: null },
    });
  });

  it('exposes the feature-gated light sensor when hassmic lists it', async () => {
    const { runtime, id } = await oneEcho({ features: { lightSensor: true } });
    runtime.exposures.set(id, 'illuminance', true);
    expect(description(id)).toContain('illuminance');

    const result = await control(id, { entity: 'illuminance', action: 'get' });
    expect(result.ok).toBe(true);
    expect(json(result.output)).toMatchObject({
      entity: 'illuminance',
      state: { unit: 'lx' },
    });
  });

  it('refuses unexposed, wrong-action and secret entities', async () => {
    const { id } = await oneEcho();
    const unexposed = await control(id, { entity: 'equalizer_bass', action: 'set_number', value: 1 });
    expect(unexposed.ok).toBe(false);
    expect(unexposed.output).toMatch(/not exposed to voice/);

    const restart = await control(id, { entity: 'restart', action: 'press' });
    expect(restart.ok).toBe(false);
    expect(restart.output).toMatch(/not exposed to voice/);

    const wrong = await control(id, { entity: 'do_not_disturb', action: 'set_number', value: 1 });
    expect(wrong.ok).toBe(false);
    expect(wrong.output).toMatch(/does not apply/);

    const secret = await control(id, { entity: 'sendspin_pairing_token', action: 'get' });
    expect(secret.ok).toBe(false);
    expect(secret.output).toMatch(/not exposed to voice/);
  });

  it('exposes the wake-word selects and writes the Echo configuration', async () => {
    const { runtime, id } = await oneEcho();
    runtime.exposures.set(id, 'wake_word_select', true);
    runtime.exposures.set(id, 'wake_word_select_2', true);

    const text = description(id);
    expect(text).toContain('wake_word_select');
    expect(text).toContain('wake_word_select_2');

    const first = await control(id, { entity: 'wake_word_select', action: 'select_option', option: 'Alexa' });
    expect(first.ok).toBe(true);
    expect(runtime.devices.wakeWordDocument(id).active).toEqual(['alexa_en']);

    const second = await control(id, {
      entity: 'wake_word_select_2',
      action: 'select_option',
      option: 'Echo',
    });
    expect(second.ok).toBe(true);
    expect(runtime.devices.wakeWordDocument(id).active).toEqual(['alexa_en', 'echo_en']);

    const none = await control(id, {
      entity: 'wake_word_select_2',
      action: 'select_option',
      option: 'No wake word',
    });
    expect(none.ok).toBe(true);
    expect(runtime.devices.wakeWordDocument(id).active).toEqual(['alexa_en']);
  });

  it('targets the speaking Echo, a named Echo, and asks on an ambiguous name', {
    timeout: 15_000,
  }, async () => {
    const first = new FakeEcho({
      timing: 'fast',
      nodeName: 'echo-kitchen',
      macAddress: '02:00:00:00:00:01',
    });
    const secondEcho = new FakeEcho({
      timing: 'fast',
      nodeName: 'echo-bedroom',
      macAddress: '02:00:00:00:00:02',
    });
    echoes.push(first, secondEcho);
    const firstPort = await first.start();
    const secondPort = await secondEcho.start();
    ctx = createTestRuntime({
      devices: [
        { name: 'Kitchen Echo', port: firstPort },
        { name: 'Bedroom Echo', port: secondPort },
      ],
      confirmTimeoutMs: 1500,
    });
    const kitchenDevice = ctx.created[0];
    const bedroomDevice = ctx.created[1];
    if (!kitchenDevice || !bedroomDevice) throw new Error('expected two devices');
    await ctx.startDevices();
    await waitUntil(
      () =>
        first.isSubscribed &&
        secondEcho.isSubscribed &&
        ctx?.devices.runtime(kitchenDevice.id)?.client.isConnected === true &&
        ctx?.devices.runtime(bedroomDevice.id)?.client.isConnected === true,
    );
    const kitchen = kitchenDevice.id;
    const bedroom = bedroomDevice.id;
    await waitUntil(() => ctx?.devices.entitiesDocument(kitchen).listed === true);
    await waitUntil(() => ctx?.devices.entitiesDocument(bedroom).listed === true);

    const here = await control(kitchen, { entity: 'do_not_disturb', action: 'turn_on' });
    expect(here.ok).toBe(true);
    expect(first.entities.findByObjectId('do_not_disturb')).toMatchObject({ state: true });
    expect(secondEcho.entities.findByObjectId('do_not_disturb')).toMatchObject({ state: false });

    const there = await control(kitchen, {
      device: 'Bedroom',
      entity: 'do_not_disturb',
      action: 'turn_on',
    });
    expect(there.ok).toBe(true);
    expect(secondEcho.entities.findByObjectId('do_not_disturb')).toMatchObject({ state: true });

    const ambiguous = await control(kitchen, {
      device: 'Echo',
      entity: 'do_not_disturb',
      action: 'turn_off',
    });
    expect(ambiguous.ok).toBe(false);
    expect(ambiguous.output).toMatch(/Several Echos match/);

    const web = await control(null, { entity: 'do_not_disturb', action: 'turn_off' });
    expect(web.ok).toBe(false);
    expect(web.output).toMatch(/Name the Echo/);
  });

  it('drops in on a named Echo when the Drop In service is exposed', { timeout: 15_000 }, async () => {
    const key = Buffer.alloc(32, 5);
    const kitchenEcho = new FakeEcho({
      timing: 'fast',
      nodeName: 'kitchen',
      apiKey: key,
      macAddress: '02:00:00:00:30:01',
    });
    const bedroomEcho = new FakeEcho({
      timing: 'fast',
      nodeName: 'bedroom',
      macAddress: '02:00:00:00:30:02',
    });
    echoes.push(kitchenEcho, bedroomEcho);
    const kitchenPort = await kitchenEcho.start();
    const bedroomPort = await bedroomEcho.start();
    ctx = createTestRuntime({
      devices: [
        { name: 'Kitchen', port: kitchenPort, apiKey: key.toString('base64') },
        { name: 'Bedroom', port: bedroomPort },
      ],
    });
    const kitchenDevice = ctx.created[0];
    const bedroomDevice = ctx.created[1];
    if (!kitchenDevice || !bedroomDevice) throw new Error('expected two devices');
    await ctx.startDevices();
    await waitUntil(
      () =>
        kitchenEcho.isSubscribed &&
        bedroomEcho.isSubscribed &&
        ctx?.devices
          .list()
          .every(
            (device) => device.nodeName !== null && ctx?.devices.entitiesDocument(device.id).listed === true,
          ) === true,
    );

    expect(description(kitchenDevice.id)).not.toContain('drop_in');
    ctx.exposures.set(kitchenDevice.id, 'drop_in', true);
    expect(description(kitchenDevice.id)).toContain('drop_in');
    // The service has no name; its label is readable, the call id stays raw.
    expect(description(kitchenDevice.id)).toContain('(service "Drop In")');
    expect(description(kitchenDevice.id)).not.toContain('(service "drop_in")');

    const called = await control(kitchenDevice.id, {
      entity: 'drop_in',
      action: 'drop_in',
      target: 'Bedroom',
    });
    expect(called.ok).toBe(true);
    expect(json(called.output)).toMatchObject({ entity: 'drop_in', calling: 'Bedroom' });
    await waitUntil(() => kitchenEcho.entities.serviceCalls.length === 1);
    expect(kitchenEcho.entities.serviceCalls[0]).toMatchObject({
      key: HASSMIC_KEY.DROPIN_SERVICE,
      args: [{ kind: 'string', value: 'bedroom' }],
    });

    const bad = await control(kitchenDevice.id, {
      entity: 'drop_in',
      action: 'drop_in',
      target: 'Nowhere',
    });
    expect(bad.ok).toBe(false);
    expect(bad.output).toMatch(/No Echo named/);
  });

  it('mutes through the Echo switch even when the switch itself is not exposed', async () => {
    const { runtime, id, echo } = await oneEcho();
    // The owner exposed the media player but not the mute switch.
    runtime.exposures.set(id, 'mute', false);
    const muted = await control(id, { entity: 'media_player', action: 'mute' });
    expect(muted.ok).toBe(true);
    expect(json(muted.output)).toMatchObject({ entity: 'mute', state: { state: true } });
    expect(echo.entities.findByObjectId('mute')).toMatchObject({ state: true });
    const unmuted = await control(id, { entity: 'media_player', action: 'unmute' });
    expect(json(unmuted.output)).toMatchObject({ entity: 'mute', state: { state: false } });
  });

  it('asks for a spoken yes before restart, factory reset and a firmware install', async () => {
    const { runtime, id, echo } = await oneEcho();
    for (const objectId of ['restart', 'factory_reset', 'firmware']) {
      runtime.exposures.set(id, objectId, true);
    }
    const session = { history: [], lastTurnAt: 0, turnSeq: 0, pendingAction: null };
    const call = (args: Record<string, unknown>, turnNumber: number) =>
      snapshot(id).call('echo_control', JSON.stringify(args), { deviceId: id, session, turnNumber });

    const armed = await call({ entity: 'restart', action: 'press' }, 1);
    expect(armed.pending).toBe(true);
    expect(armed.output).toContain('This restarts Kitchen. Should I?');
    expect(echo.entities.buttonPresses).toEqual([]);
    // The same turn cannot be the yes.
    expect((await call({ entity: 'restart', action: 'press' }, 1)).pending).toBe(true);
    expect(echo.entities.buttonPresses).toEqual([]);

    // The other two arm too, naming their effect, and never run in that turn.
    const reset = await call({ entity: 'factory_reset', action: 'press' }, 2);
    expect(reset.pending).toBe(true);
    expect(reset.output).toContain('factory-resets');
    const install = await call({ entity: 'firmware', action: 'install_update' }, 3);
    expect(install.pending).toBe(true);
    expect(install.output).toContain('installs firmware');
    expect(echo.entities.buttonPresses).toEqual([]);

    // A later turn with the same arguments runs it (and clears the pending action).
    await call({ entity: 'restart', action: 'press' }, 4);
    const confirmed = await call({ entity: 'restart', action: 'press' }, 5);
    expect(confirmed.ok).toBe(true);
    expect(confirmed.pending).toBeUndefined();
    await waitUntil(() => echo.entities.buttonPresses.includes(HASSMIC_KEY.RESTART));
    expect(echo.entities.buttonPresses).toEqual([HASSMIC_KEY.RESTART]);
    expect(session.pendingAction).toBeNull();
  });

  it('does not ask for the harmless actions', async () => {
    const { id } = await oneEcho();
    const session = { history: [], lastTurnAt: 0, turnSeq: 0, pendingAction: null };
    const result = await snapshot(id).call(
      'echo_control',
      JSON.stringify({ entity: 'do_not_disturb', action: 'turn_on' }),
      { deviceId: id, session, turnNumber: 1 },
    );
    expect(result.pending).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(session.pendingAction).toBeNull();
  });
});
