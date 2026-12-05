import type { ApiErrorBody, EchoEntity, EchoEntityCommand, EchoEntityCommandResult } from '@cortecho/shared';
import { afterEach, describe, expect, it } from 'vitest';
import type { FakeEchoOptions } from '../../esphome/fake-echo.ts';
import { FakeEcho } from '../../esphome/fake-echo.ts';
import { HASSMIC_KEY } from '../../esphome/fake-echo-entities.ts';
import { createTestRuntime, waitUntil } from '../../test-support.ts';

let ctx: ReturnType<typeof createTestRuntime> | null = null;
let echo: FakeEcho | null = null;

afterEach(async () => {
  await ctx?.client?.stop();
  await echo?.stop();
  ctx?.sqlite.close();
  ctx = null;
  echo = null;
});

const json = <T>(response: Response) => response.json() as Promise<T>;

async function connected(
  options: FakeEchoOptions = {},
  runtime: { confirmTimeoutMs?: number } = {},
): Promise<{ runtime: NonNullable<typeof ctx>; id: number }> {
  echo = new FakeEcho({ timing: 'fast', ...options });
  const port = await echo.start();
  const apiKey = options.apiKey ? options.apiKey.toString('base64') : null;
  ctx = createTestRuntime({
    devices: [{ name: 'Kitchen', port, apiKey }],
    confirmTimeoutMs: runtime.confirmTimeoutMs ?? 2000,
  });
  await ctx.startDevices();
  await waitUntil(() => echo?.isSubscribed === true && ctx?.client.isConnected === true);
  const id = ctx.created[0]?.id;
  if (id === undefined) throw new Error('expected a device');
  await waitUntil(() => {
    const document = ctx?.devices.entitiesDocument(id);
    return document?.listed === true && document.entities.length > 0;
  });
  return { runtime: ctx, id };
}

function entity(runtime: NonNullable<typeof ctx>, id: number, objectId: string): EchoEntity {
  const found = runtime.devices
    .entitiesDocument(id)
    .entities.find((candidate) => candidate.objectId === objectId);
  if (!found) throw new Error(`expected entity ${objectId}`);
  return found;
}

async function command(
  runtime: NonNullable<typeof ctx>,
  id: number,
  key: number,
  body: EchoEntityCommand,
): Promise<Response> {
  return runtime.app.request(`/api/devices/${id}/entities/${key}/command`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/devices/:id/entities/:key/command', () => {
  it('writes a switch and returns the reported state', async () => {
    const { runtime, id } = await connected();
    const mute = entity(runtime, id, 'mute');
    const response = await command(runtime, id, mute.key, { type: 'switch', state: true });
    expect(response.status).toBe(200);
    expect(await json<EchoEntityCommandResult>(response)).toMatchObject({
      entity: { key: mute.key, type: 'switch', state: true },
    });
    expect(echo?.entities.get(mute.key)).toMatchObject({ state: true });

    // The target already matches: idempotent success, no waiting for a change.
    const again = await command(runtime, id, mute.key, { type: 'switch', state: true });
    expect(again.status).toBe(200);
  });

  it('validates a number against the live min/max/step', async () => {
    const { runtime, id } = await connected();
    const bass = entity(runtime, id, 'equalizer_bass');
    const ok = await command(runtime, id, bass.key, { type: 'number', value: 3 });
    expect(ok.status).toBe(200);
    expect((await json<EchoEntityCommandResult>(ok)).entity).toMatchObject({ type: 'number', state: 3 });

    const outOfRange = await command(runtime, id, bass.key, { type: 'number', value: 7 });
    expect(outOfRange.status).toBe(400);
    const offStep = await command(runtime, id, bass.key, { type: 'number', value: 0.5 });
    expect(offStep.status).toBe(400);
  });

  it('writes a select only when the option is listed', async () => {
    const select: EchoEntity = {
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
    const { runtime, id } = await connected({ extraEntities: [select] });
    const ok = await command(runtime, id, 999, { type: 'select', option: 'two' });
    expect(ok.status).toBe(200);
    expect((await json<EchoEntityCommandResult>(ok)).entity).toMatchObject({ state: 'two' });

    const bad = await command(runtime, id, 999, { type: 'select', option: 'three' });
    expect(bad.status).toBe(400);
  });

  it('writes light on/off, brightness, RGB colour and mode', async () => {
    const { runtime, id } = await connected();
    const light = entity(runtime, id, 'light_ring');
    const off = await command(runtime, id, light.key, { type: 'light', state: false });
    expect(off.status).toBe(200);
    expect((await json<EchoEntityCommandResult>(off)).entity).toMatchObject({
      type: 'light',
      state: { on: false },
    });

    const dim = await command(runtime, id, light.key, {
      type: 'light',
      state: true,
      brightness: 0.25,
    });
    expect(dim.status).toBe(200);
    expect((await json<EchoEntityCommandResult>(dim)).entity).toMatchObject({
      type: 'light',
      state: { on: true, brightness: 0.25 },
    });

    const colour = await command(runtime, id, light.key, {
      type: 'light',
      state: true,
      rgb: { r: 1, g: 0, b: 0 },
      colorMode: 35,
    });
    expect(colour.status).toBe(200);
    expect((await json<EchoEntityCommandResult>(colour)).entity).toMatchObject({
      type: 'light',
      state: { red: 1, green: 0, blue: 0, colorMode: 35 },
    });
  });

  it('drives the media player volume, URL and stop', async () => {
    const { runtime, id } = await connected();
    const media = entity(runtime, id, 'media_player');
    const volume = await command(runtime, id, media.key, {
      type: 'media_player',
      volume: 0.7,
    });
    expect(volume.status).toBe(200);
    const volumeEntity = (await json<EchoEntityCommandResult>(volume)).entity;
    if (volumeEntity.type !== 'media_player' || !volumeEntity.state) throw new Error('media state');
    expect(volumeEntity.state.volume).toBeCloseTo(0.7);

    // Mute is the Echo's own `mute` switch (hassmic ignores the media
    // player's mute/unmute command), so it is not part of this route's write.
    const mute = entity(runtime, id, 'mute');
    const muted = await command(runtime, id, mute.key, { type: 'switch', state: true });
    expect(muted.status).toBe(200);
    expect((await json<EchoEntityCommandResult>(muted)).entity).toMatchObject({
      type: 'switch',
      state: true,
    });

    const play = await command(runtime, id, media.key, {
      type: 'media_player',
      mediaUrl: 'http://127.0.0.1:9/audio.wav',
      announcement: true,
    });
    expect(play.status).toBe(200);
    await waitUntil(() => echo?.entities.mediaUrls.at(-1) === 'http://127.0.0.1:9/audio.wav');
    await waitUntil(() => {
      const current = echo?.entities.get(media.key);
      return current?.type === 'media_player' && current.state?.state === 2;
    });

    const stop = await command(runtime, id, media.key, {
      type: 'media_player',
      command: 'stop',
    });
    expect(stop.status).toBe(200);
    expect((await json<EchoEntityCommandResult>(stop)).entity).toMatchObject({
      type: 'media_player',
      state: { state: 1 },
    });
  });

  it('presses a button (no state to confirm)', async () => {
    const { runtime, id } = await connected();
    const identify = entity(runtime, id, 'identify');
    const response = await command(runtime, id, identify.key, { type: 'button' });
    expect(response.status).toBe(200);
    await waitUntil(() => echo?.entities.buttonPresses.includes(identify.key) === true);
  });

  it('refuses wrong types, unknown keys, secrets and an offline Echo', async () => {
    const { runtime, id } = await connected();
    const media = entity(runtime, id, 'media_player');
    const token = entity(runtime, id, 'sendspin_pairing_token');

    expect((await command(runtime, id, media.key, { type: 'switch', state: true })).status).toBe(400);
    expect((await command(runtime, id, 999_999, { type: 'switch', state: true })).status).toBe(404);
    expect((await command(runtime, id, token.key, { type: 'switch', state: true })).status).toBe(400);

    await runtime.client.stop();
    await waitUntil(() => !runtime.client.isConnected);
    const offline = await command(runtime, id, media.key, {
      type: 'media_player',
      volume: 0.2,
    });
    expect(offline.status).toBe(409);
    expect((await json<ApiErrorBody>(offline)).error.code).toBe('ECHO_UNAVAILABLE');
  });

  it('reports a write the Echo does not confirm', async () => {
    const { runtime, id } = await connected(
      { ignoreCommands: [HASSMIC_KEY.MUTE] },
      { confirmTimeoutMs: 100 },
    );
    const mute = entity(runtime, id, 'mute');
    const response = await command(runtime, id, mute.key, { type: 'switch', state: true });
    expect(response.status).toBe(409);
    expect((await json<ApiErrorBody>(response)).error.code).toBe('ECHO_UNCONFIRMED');

    // Already at the target: the write is a no-op and succeeds without a state change.
    const noop = await command(runtime, id, mute.key, { type: 'switch', state: false });
    expect(noop.status).toBe(200);
  });
});

describe('R5 restart and factory reset', () => {
  it('restarts: the link drops and comes back with the same key', async () => {
    const key = Buffer.alloc(32, 7);
    const { runtime, id } = await connected({ apiKey: key, rebootMs: 100 });
    const restart = entity(runtime, id, 'restart');
    const response = await command(runtime, id, restart.key, { type: 'button' });
    expect(response.status).toBe(200);

    expect(runtime.repository.get(id)?.apiKey).not.toBeNull();
    await waitUntil(() => echo?.openConnections === 1 && runtime.client.isConnected, 15_000);
    expect(runtime.client.encryption).toBe('noise');
  });

  it('factory reset clears the stored key and reconnects plaintext', async () => {
    const key = Buffer.alloc(32, 8);
    const { runtime, id } = await connected({ apiKey: key, rebootMs: 100 });
    const reset = entity(runtime, id, 'factory_reset');
    const response = await command(runtime, id, reset.key, { type: 'button' });
    expect(response.status).toBe(200);

    expect(runtime.repository.get(id)?.apiKey).toBeNull();
    expect(echo?.apiKey).toBeNull();
    await waitUntil(() => {
      const client = runtime.devices.runtime(id)?.client;
      return client?.isConnected === true && client.encryption === 'plaintext';
    }, 15_000);
    expect(runtime.devices.list().find((device) => device.id === id)).toMatchObject({
      hasKey: false,
      encryption: 'plaintext',
    });
  });
});

describe('R6 firmware', () => {
  it('checks and installs only over the keyed link', async () => {
    const plaintext = await connected({ updateLatestVersion: '2026.12.01' });
    const firmware = entity(plaintext.runtime, plaintext.id, 'firmware');
    const check = await command(plaintext.runtime, plaintext.id, firmware.key, {
      type: 'update',
      action: 'check',
    });
    expect(check.status).toBe(200);
    await waitUntil(() => {
      const current = plaintext.runtime.devices
        .entitiesDocument(plaintext.id)
        .entities.find((candidate) => candidate.key === firmware.key);
      return current?.type === 'update' && current.state?.latestVersion === '2026.12.01';
    });

    const refused = await command(plaintext.runtime, plaintext.id, firmware.key, {
      type: 'update',
      action: 'install',
    });
    expect(refused.status).toBe(409);
    expect((await json<ApiErrorBody>(refused)).error.code).toBe('ECHO_ACTION_REFUSED');

    await ctx?.client?.stop();
    await echo?.stop();
    ctx = null;
    echo = null;

    const keyed = await connected({
      apiKey: Buffer.alloc(32, 9),
      updateLatestVersion: '2026.12.01',
      updateInstallMs: 120,
      rebootMs: 100,
    });
    const keyedFirmware = entity(keyed.runtime, keyed.id, 'firmware');
    const install = await command(keyed.runtime, keyed.id, keyedFirmware.key, {
      type: 'update',
      action: 'install',
    });
    expect(install.status).toBe(200);

    await waitUntil(() => {
      const current = keyed.runtime.devices
        .entitiesDocument(keyed.id)
        .entities.find((candidate) => candidate.key === keyedFirmware.key);
      return current?.type === 'update' && current.state?.inProgress === true;
    }, 3000);
    await waitUntil(() => {
      const current = keyed.runtime.devices
        .entitiesDocument(keyed.id)
        .entities.find((candidate) => candidate.key === keyedFirmware.key);
      return (
        current?.type === 'update' &&
        current.state?.currentVersion === '2026.12.01' &&
        current.state.inProgress === false
      );
    }, 5000);
  });
});
