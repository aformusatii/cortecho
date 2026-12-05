import type { ApiErrorBody, EchoEntitiesDocument, EntityExposureResult } from '@cortecho/shared';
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
  echo = new FakeEcho({ timing: 'fast', ...options });
  const port = await echo.start();
  ctx = createTestRuntime({ devices: [{ name: 'Kitchen', port }] });
  await ctx.startDevices();
  await waitUntil(() => echo?.isSubscribed === true && ctx?.client.isConnected === true);
  const id = ctx.created[0]?.id;
  if (id === undefined) throw new Error('expected a device');
  await waitUntil(() => {
    const document = ctx?.devices.entitiesDocument(id);
    return (
      document?.listed === true &&
      document.entities.length > 0 &&
      ctx?.devices.wakeWordDocument(id).loaded === true
    );
  });
  return { runtime: ctx, id };
}

async function document(runtime: NonNullable<typeof ctx>, id: number): Promise<EchoEntitiesDocument> {
  const response = await runtime.app.request(`/api/devices/${id}/entities`);
  expect(response.status).toBe(200);
  return json<EchoEntitiesDocument>(response);
}

async function put(
  runtime: NonNullable<typeof ctx>,
  id: number,
  objectId: string,
  exposed: boolean,
): Promise<Response> {
  return runtime.app.request(`/api/devices/${id}/exposures/${encodeURIComponent(objectId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ exposed }),
  });
}

describe('R7 Expose list', () => {
  it('defaults like Home Assistant and carries the map on the entities document', async () => {
    const { runtime, id } = await connected();
    const current = await document(runtime, id);
    expect(current.exposures).toMatchObject({
      do_not_disturb: true,
      mute: true,
      light_ring: true,
      media_player: true,
      equalizer_bass: false,
      restart: false,
      firmware: false,
      wake_word_select: false,
      wake_word_select_2: false,
      // Home Assistant's defaults skip every config/diagnostic entity, so a
      // switch marked config is not exposed just because it is a switch.
      wake_sound: false,
      led_auto_brightness: false,
      // R9/R11: event entities and the Drop In service are exposable (off by
      // default); other services are not.
      drop_in_result: false,
      drop_in: false,
    });
    // Secrets and internal services are not exposable at all.
    expect(current.exposures.sendspin_pairing_token).toBeUndefined();
    expect(current.exposures.arbitration_key).toBeUndefined();
    expect(current.exposures.light_ring_leds).toBeUndefined();
  });

  it('defaults the feature-gated entities like Home Assistant when hassmic lists them', async () => {
    const { runtime, id } = await connected({ features: ALL_FAKE_ENTITY_FEATURES });
    const current = await document(runtime, id);
    expect(current.exposures).toMatchObject({
      // R9: a feature-gated event entity is exposable and off by default.
      wake_word: false,
      sound: false,
      // A config switch stays unexposed even when the feature is on.
      adaptive_brightness: false,
      illuminance: false,
      assistant_volume: false,
      bluetooth_speaker: false,
      wifi_motion: false,
    });
  });

  it('stores an owner change and reports it back without an optimistic value', async () => {
    const { runtime, id } = await connected();
    const off = await put(runtime, id, 'do_not_disturb', false);
    expect(off.status).toBe(200);
    expect(await json<EntityExposureResult>(off)).toEqual({
      objectId: 'do_not_disturb',
      exposed: false,
    });
    expect((await document(runtime, id)).exposures.do_not_disturb).toBe(false);

    const on = await put(runtime, id, 'equalizer_bass', true);
    expect(on.status).toBe(200);
    expect((await document(runtime, id)).exposures.equalizer_bass).toBe(true);

    // A reload of the store reads the row back.
    expect(runtime.exposures.isExposedObject(id, 'equalizer_bass', false)).toBe(true);
  });

  it('exposes the app-side wake-word selects', async () => {
    const { runtime, id } = await connected();
    const first = await put(runtime, id, 'wake_word_select', true);
    expect(first.status).toBe(200);
    const second = await put(runtime, id, 'wake_word_select_2', true);
    expect(second.status).toBe(200);
    expect((await document(runtime, id)).exposures).toMatchObject({
      wake_word_select: true,
      wake_word_select_2: true,
    });
  });

  it('refuses secrets and unsupported services, and 404s unknown ids', async () => {
    const { runtime, id } = await connected();
    const secret = await put(runtime, id, 'sendspin_pairing_token', true);
    expect(secret.status).toBe(400);
    expect((await json<ApiErrorBody>(secret)).error.code).toBe('VALIDATION_ERROR');

    // R11: Drop In is the one service the voice tool can call; the network-key
    // handoff stays out of voice control.
    const dropIn = await put(runtime, id, 'drop_in', true);
    expect(dropIn.status).toBe(200);
    const arbitration = await put(runtime, id, 'arbitration_key', true);
    expect(arbitration.status).toBe(400);

    const unknown = await put(runtime, id, 'no_such_entity', true);
    expect(unknown.status).toBe(404);
    expect((await json<ApiErrorBody>(unknown)).error.code).toBe('NOT_FOUND');

    expect((await put(runtime, 999, 'mute', true)).status).toBe(404);
  });
});
