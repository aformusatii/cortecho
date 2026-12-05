import type {
  ApiErrorBody,
  EchoEntitiesDocument,
  SecretEntityValue,
  WakeWordDocument,
} from '@cortecho/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeEcho, type FakeEchoOptions } from '../../esphome/fake-echo.ts';
import { ALL_FAKE_ENTITY_FEATURES } from '../../esphome/fake-echo-entities.ts';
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
): Promise<{ runtime: NonNullable<typeof ctx>; id: number }> {
  echo = new FakeEcho(options);
  const port = await echo.start();
  ctx = createTestRuntime({ devices: [{ name: 'Kitchen', port }] });
  await ctx.startDevices();
  await waitUntil(() => echo?.isSubscribed === true && ctx?.client.isConnected === true);
  const id = ctx.created[0]?.id;
  if (id === undefined) throw new Error('expected a device');
  await waitUntil(() => {
    const document = ctx?.devices.entitiesDocument(id);
    const mute = document?.entities.find((entity) => entity.objectId === 'mute');
    return document?.listed === true && mute?.type === 'switch' && mute.state !== null;
  });
  return { runtime: ctx, id };
}

describe('GET /api/devices/:id/entities', () => {
  it('returns the Echo list and live states, with the secret masked', async () => {
    const { runtime, id } = await connected();
    const response = await runtime.app.request(`/api/devices/${id}/entities`);
    expect(response.status).toBe(200);
    const document = await json<EchoEntitiesDocument>(response);
    expect(document).toMatchObject({ connected: true, listed: true });
    expect(document.entities.length).toBe(35);

    const mute = document.entities.find((entity) => entity.objectId === 'mute');
    expect(mute).toMatchObject({ type: 'switch', state: false, entityCategory: 'none' });
    const media = document.entities.find((entity) => entity.objectId === 'media_player');
    expect(media).toMatchObject({ type: 'media_player', state: { state: 1 } });
    if (media?.type !== 'media_player' || !media.state) throw new Error('media player missing');
    expect(media.state.volume).toBeCloseTo(0.4);
    const token = document.entities.find((entity) => entity.objectId === 'sendspin_pairing_token');
    expect(token).toMatchObject({ type: 'text_sensor', secret: true, state: null });
    expect(JSON.stringify(document)).not.toContain('fake-pairing-token-123');

    // Live update: a command changes what the next GET reports.
    if (!mute) throw new Error('mute missing');
    runtime.devices.sendEntityCommand(id, { type: 'switch', key: mute.key, state: true });
    await waitUntil(() => {
      const entity = echo?.entities.get(mute.key);
      return entity?.type === 'switch' && entity.state === true;
    });
    await waitUntil(() => {
      const current = runtime.devices.entitiesDocument(id).entities.find((entity) => entity.key === mute.key);
      return current?.type === 'switch' && current.state === true;
    });
  });

  it('lists the feature-gated hassmic entities when the owner turns them on', async () => {
    const { runtime, id } = await connected({ features: ALL_FAKE_ENTITY_FEATURES });
    const document = await json<EchoEntitiesDocument>(
      await runtime.app.request(`/api/devices/${id}/entities`),
    );
    expect(document.entities.length).toBe(53);
    for (const objectId of [
      'sound',
      'wake_word',
      'last_heard',
      'last_reply',
      'illuminance',
      'assistant_volume',
      'adaptive_brightness',
      'bluetooth_speaker',
      'wifi_motion',
    ]) {
      expect(document.entities.some((entity) => entity.objectId === objectId)).toBe(true);
    }
  });

  it('returns an empty document when the Echo is offline, and 404 for an unknown Echo', async () => {
    const { runtime, id } = await connected();
    await runtime.client.stop();
    await waitUntil(() => !runtime.client.isConnected);
    const offline = await runtime.app.request(`/api/devices/${id}/entities`);
    expect(offline.status).toBe(200);
    expect(await json<EchoEntitiesDocument>(offline)).toMatchObject({
      connected: false,
      listed: false,
      entities: [],
    });
    expect((await runtime.app.request('/api/devices/999/entities')).status).toBe(404);
  });
});

describe('GET /api/devices/:id/entities/:key/secret', () => {
  it('reveals only the pairing token, never cached', async () => {
    const { runtime, id } = await connected();
    const document = await json<EchoEntitiesDocument>(
      await runtime.app.request(`/api/devices/${id}/entities`),
    );
    const token = document.entities.find((entity) => entity.objectId === 'sendspin_pairing_token');
    const mute = document.entities.find((entity) => entity.objectId === 'mute');
    if (!token || !mute) throw new Error('expected entities');

    const revealed = await runtime.app.request(`/api/devices/${id}/entities/${token.key}/secret`);
    expect(revealed.status).toBe(200);
    expect(revealed.headers.get('cache-control')).toBe('no-store');
    expect(await json<SecretEntityValue>(revealed)).toEqual({ value: 'fake-pairing-token-123' });

    expect((await runtime.app.request(`/api/devices/${id}/entities/${mute.key}/secret`)).status).toBe(404);
    expect((await runtime.app.request(`/api/devices/${id}/entities/not-a-key/secret`)).status).toBe(404);
  });
});

describe('wake word API', () => {
  it('reads the Echo configuration and writes the reported choice', async () => {
    const { runtime, id } = await connected();
    const first = await json<WakeWordDocument>(await runtime.app.request(`/api/devices/${id}/wake-word`));
    expect(first).toMatchObject({
      connected: true,
      loaded: true,
      active: ['computer_en'],
      maxActive: 2,
      webUiAddress: 'http://127.0.0.1:28931',
    });
    expect(first.available.map((word) => word.wakeWord)).toEqual(['Computer', 'Alexa', 'Echo']);

    const second = await runtime.app.request(`/api/devices/${id}/wake-word`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active: ['alexa_en'] }),
    });
    expect(second.status).toBe(200);
    expect(await json<WakeWordDocument>(second)).toMatchObject({ active: ['alexa_en'] });
    expect(echo?.wakeWordSetRequests.at(-1)).toEqual(['alexa_en']);

    const both = await runtime.app.request(`/api/devices/${id}/wake-word`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active: ['alexa_en', 'echo_en'] }),
    });
    expect(await json<WakeWordDocument>(both)).toMatchObject({
      active: ['alexa_en', 'echo_en'],
    });

    // "No wake word" in the second select is just the first id.
    const one = await runtime.app.request(`/api/devices/${id}/wake-word`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active: ['alexa_en'] }),
    });
    expect(await json<WakeWordDocument>(one)).toMatchObject({ active: ['alexa_en'] });
  });

  it('serializes two writes in flight so each reports the Echo state', async () => {
    const { runtime, id } = await connected();
    const put = (active: string[]) =>
      runtime.app.request(`/api/devices/${id}/wake-word`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active }),
      });
    const [first, second] = await Promise.all([put(['alexa_en']), put(['echo_en'])]);
    expect(await json<WakeWordDocument>(first)).toMatchObject({ active: ['alexa_en'] });
    expect(await json<WakeWordDocument>(second)).toMatchObject({ active: ['echo_en'] });
    expect(runtime.devices.wakeWordDocument(id).active).toEqual(['echo_en']);
  });

  it('refuses an empty list, unknown ids, and an offline Echo', async () => {
    const { runtime, id } = await connected();
    const empty = await runtime.app.request(`/api/devices/${id}/wake-word`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active: [] }),
    });
    expect(empty.status).toBe(400);

    const unknown = await runtime.app.request(`/api/devices/${id}/wake-word`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active: ['not_a_word'] }),
    });
    expect(unknown.status).toBe(400);
    expect((await json<ApiErrorBody>(unknown)).error.fields?.active).toBeDefined();

    await runtime.client.stop();
    await waitUntil(() => !runtime.client.isConnected);
    const offline = await runtime.app.request(`/api/devices/${id}/wake-word`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active: ['alexa_en'] }),
    });
    expect(offline.status).toBe(409);
    expect((await json<ApiErrorBody>(offline)).error.code).toBe('ECHO_UNAVAILABLE');
  });
});

describe('DeviceManager.sendEntityCommand', () => {
  it('sends over the one link and refuses unknown or secret entities', async () => {
    const { runtime, id } = await connected();
    const document = runtime.devices.entitiesDocument(id);
    const mute = document.entities.find((entity) => entity.objectId === 'mute');
    const token = document.entities.find((entity) => entity.objectId === 'sendspin_pairing_token');
    if (!mute || !token) throw new Error('expected entities');

    expect(() =>
      runtime.devices.sendEntityCommand(id, { type: 'switch', key: mute.key, state: true }),
    ).not.toThrow();
    await waitUntil(() => {
      const entity = echo?.entities.get(mute.key);
      return entity?.type === 'switch' && entity.state === true;
    });

    expect(() =>
      runtime.devices.sendEntityCommand(id, { type: 'switch', key: 999_999, state: true }),
    ).toThrow(expect.objectContaining({ status: 404 }));
    expect(() =>
      runtime.devices.sendEntityCommand(id, { type: 'text_sensor', key: token.key } as never),
    ).toThrow(expect.objectContaining({ status: 400 }));
  });
});
