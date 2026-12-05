import type { DeviceStatus, DropInResult, EchoEventsDocument, RingLedsResult } from '@cortecho/shared';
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

async function oneEcho(options: FakeEchoOptions = {}) {
  const echo = new FakeEcho({ timing: 'fast', ...options });
  echoes.push(echo);
  const port = await echo.start();
  ctx = createTestRuntime({ devices: [{ name: 'Kitchen', port }] });
  await ctx.startDevices();
  await waitUntil(() => echo.isSubscribed && ctx?.client.isConnected === true);
  const id = ctx.created[0]?.id;
  if (id === undefined) throw new Error('expected a device');
  await waitUntil(() => ctx?.devices.entitiesDocument(id).listed === true);
  // Wait for the initial states too: SUBSCRIBE_STATES must be in place before
  // a test emits an event or reads a live state.
  if (options.realisticEntities !== false) {
    await waitUntil(
      () =>
        ctx?.devices
          .entitiesDocument(id)
          .entities.some(
            (entity) => entity.objectId === 'mute' && entity.type === 'switch' && entity.state !== null,
          ) === true,
    );
  }
  return { echo, id };
}

async function twoEchos(): Promise<{
  kitchen: FakeEcho;
  bedroom: FakeEcho;
  kitchenId: number;
  bedroomId: number;
}> {
  const key = Buffer.alloc(32, 3);
  const kitchen = new FakeEcho({
    timing: 'fast',
    nodeName: 'kitchen',
    apiKey: key,
    macAddress: '02:00:00:00:20:01',
  });
  const bedroom = new FakeEcho({
    timing: 'fast',
    nodeName: 'bedroom',
    macAddress: '02:00:00:00:20:02',
  });
  echoes.push(kitchen, bedroom);
  const kitchenPort = await kitchen.start();
  const bedroomPort = await bedroom.start();
  ctx = createTestRuntime({
    devices: [
      { name: 'Kitchen', port: kitchenPort, apiKey: key.toString('base64') },
      { name: 'Bedroom', port: bedroomPort },
    ],
  });
  await ctx.startDevices();
  await waitUntil(() => kitchen.isSubscribed && bedroom.isSubscribed);
  await waitUntil(() => ctx?.devices.list().every((device) => device.nodeName !== null) === true);
  await waitUntil(() =>
    (ctx?.devices.list() ?? []).every((device) => {
      const document = ctx?.devices.entitiesDocument(device.id);
      return (
        document?.listed === true &&
        document.entities.some(
          (entity) => entity.objectId === 'mute' && entity.type === 'switch' && entity.state !== null,
        )
      );
    }),
  );
  const kitchenId = ctx.created[0]?.id;
  const bedroomId = ctx.created[1]?.id;
  if (kitchenId === undefined || bedroomId === undefined) throw new Error('expected devices');
  return { kitchen, bedroom, kitchenId, bedroomId };
}

async function json<T>(path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  if (!ctx) throw new Error('not set up');
  const response = await ctx.app.request(path, init);
  return { status: response.status, body: (await response.json()) as T };
}

const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

describe('R9 GET /api/devices/:id/events', () => {
  it('records events with a receipt time, newest first, repeats included', async () => {
    const { echo, id } = await oneEcho({ features: { wakeEvents: true } });
    expect((await json<EchoEventsDocument>(`/api/devices/${id}/events`)).body.events).toEqual([]);

    echo.emitEvent('button', 'single');
    echo.emitEvent('button', 'single');
    echo.emitEvent('wake_word', 'computer');
    await waitUntil(() => ctx?.devices.eventsDocument(id).events.length === 3);

    const { status, body } = await json<EchoEventsDocument>(`/api/devices/${id}/events`);
    expect(status).toBe(200);
    expect(body.events.map((event) => [event.objectId, event.eventType])).toEqual([
      ['wake_word', 'computer'],
      ['button', 'single'],
      ['button', 'single'],
    ]);
    for (const event of body.events) expect(Number.isNaN(Date.parse(event.at))).toBe(false);

    expect((await json('/api/devices/999/events')).status).toBe(404);
  });

  it('records Drop In results, which the real Echos always list', async () => {
    const { echo, id } = await oneEcho();
    expect(echo.emitEvent('drop_in_result', 'connected')).toBe(true);
    await waitUntil(() => ctx?.devices.eventsDocument(id).events.length === 1);

    const { body } = await json<EchoEventsDocument>(`/api/devices/${id}/events`);
    expect(body.events.map((event) => [event.objectId, event.eventType])).toEqual([
      ['drop_in_result', 'connected'],
    ]);
  });
});

describe('R11 POST /api/devices/:id/drop-in', () => {
  it('calls the named Echo by its learned node name over the keyed link', { timeout: 15_000 }, async () => {
    const { kitchen, kitchenId } = await twoEchos();
    const { status, body } = await json<DropInResult>(
      `/api/devices/${kitchenId}/drop-in`,
      post({ target: 'Bedroom' }),
    );
    expect(status).toBe(200);
    expect(body).toEqual({ target: 'Bedroom' });
    await waitUntil(() => kitchen.entities.serviceCalls.length === 1);
    expect(kitchen.entities.serviceCalls[0]).toMatchObject({
      key: HASSMIC_KEY.DROPIN_SERVICE,
      args: [{ kind: 'string', value: 'bedroom' }],
    });

    // The Echo reports the call; the page reads its own report.
    await waitUntil(() => {
      const entities = ctx?.devices.entitiesDocument(kitchenId).entities ?? [];
      const state = entities.find((entity) => entity.objectId === 'drop_in' && entity.type === 'text_sensor');
      return state?.type === 'text_sensor' && state.state === 'connected';
    });
  });

  it('refuses a plaintext calling Echo', async () => {
    const { id } = await oneEcho();
    const plaintext = await json<{ error: { code: string } }>(
      `/api/devices/${id}/drop-in`,
      post({ target: 'Kitchen' }),
    );
    expect(plaintext.status).toBe(409);
    expect(plaintext.body.error.code).toBe('ECHO_ACTION_REFUSED');
  });

  it('refuses an unknown target, itself and a target that never connected', async () => {
    const { kitchenId } = await twoEchos();
    const unknown = await json<{ error: { code: string } }>(
      `/api/devices/${kitchenId}/drop-in`,
      post({ target: 'Nowhere' }),
    );
    expect(unknown.status).toBe(404);

    const self = await json<{ error: { code: string } }>(
      `/api/devices/${kitchenId}/drop-in`,
      post({ target: 'Kitchen' }),
    );
    expect(self.status).toBe(400);

    if (!ctx) throw new Error('setup failed');
    ctx.repository.create({
      name: 'Attic',
      kind: 'test',
      host: '127.0.0.1',
      port: 1,
      apiKey: null,
      enabled: true,
      prompt: '',
    });
    const attic = await json<{ error: { code: string } }>(
      `/api/devices/${kitchenId}/drop-in`,
      post({ target: 'Attic' }),
    );
    expect(attic.status).toBe(409);
    expect(attic.body.error.code).toBe('ECHO_UNAVAILABLE');
  });

  it('409s when the Echo does not list Drop In', async () => {
    const { id } = await oneEcho({ realisticEntities: false });
    const response = await json<{ error: { code: string } }>(
      `/api/devices/${id}/drop-in`,
      post({ target: 'Kitchen' }),
    );
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('ECHO_ACTION_REFUSED');
  });
});

describe('R11 POST /api/devices/:id/ring-leds', () => {
  it('sends one colour per LED, keeping dark entries', async () => {
    const { echo, id } = await oneEcho();
    const { status, body } = await json<RingLedsResult>(
      `/api/devices/${id}/ring-leds`,
      post({
        colors: ['#ff0000', '', '#00ff00'],
      }),
    );
    expect(status).toBe(200);
    expect(body).toEqual({ sent: true });
    await waitUntil(() => echo.entities.serviceCalls.length === 1);
    expect(echo.entities.serviceCalls[0]).toMatchObject({
      key: HASSMIC_KEY.RING_LEDS,
      args: [{ kind: 'string_array', values: ['#ff0000', '', '#00ff00'] }],
    });
    expect(echo.entities.ringLedColors).toEqual(['#ff0000', '', '#00ff00']);
  });

  it('validates the colours', async () => {
    const { id } = await oneEcho();
    expect((await json(`/api/devices/${id}/ring-leds`, post({ colors: ['red'] }))).status).toBe(400);
    expect((await json(`/api/devices/${id}/ring-leds`, post({ colors: [] }))).status).toBe(400);
    expect(
      (await json(`/api/devices/${id}/ring-leds`, post({ colors: Array.from({ length: 25 }, () => '') })))
        .status,
    ).toBe(400);
  });

  it('requires the per-LED service', async () => {
    const { id } = await oneEcho({ realisticEntities: false });
    expect((await json(`/api/devices/${id}/ring-leds`, post({ colors: ['#ffffff'] }))).status).toBe(409);
  });
});

describe('R10 PATCH /api/devices/:id allowHomeAssistantActions', () => {
  it('stores the per-Echo permission and reports it', async () => {
    const { id } = await oneEcho();
    const patched = await json<DeviceStatus>(`/api/devices/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowHomeAssistantActions: true }),
    });
    expect(patched.status).toBe(200);
    expect(patched.body.allowHomeAssistantActions).toBe(true);
    const list = await json<DeviceStatus[]>('/api/devices');
    expect(list.body.find((device) => device.id === id)?.allowHomeAssistantActions).toBe(true);

    // A regular edit keeps it.
    const renamed = await json<DeviceStatus>(`/api/devices/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Study' }),
    });
    expect(renamed.body.allowHomeAssistantActions).toBe(true);
  });
});
