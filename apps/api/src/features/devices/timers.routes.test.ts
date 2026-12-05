import type { EchoTimersDocument } from '@cortecho/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeEcho, type FakeEchoOptions } from '../../esphome/fake-echo.ts';
import { VA_FEATURE } from '../../esphome/messages.ts';
import { createTestRuntime, waitUntil } from '../../test-support.ts';

let ctx: ReturnType<typeof createTestRuntime> | null = null;
let echoes: FakeEcho[] = [];

afterEach(async () => {
  for (const device of ctx?.created ?? []) ctx?.timers.removeDevice(device.id);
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

async function json<T>(path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  if (!ctx) throw new Error('not set up');
  const response = await ctx.app.request(path, init);
  return { status: response.status, body: (await response.json()) as T };
}

const post = (_path: string, body?: unknown): RequestInit => ({
  method: 'POST',
  ...(body === undefined
    ? {}
    : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
});

async function document(id: number): Promise<EchoTimersDocument> {
  return (await json<EchoTimersDocument>(`/api/devices/${id}/timers`)).body;
}

describe('Assist timer routes', () => {
  it('starts, lists and changes a timer, and updates the Echo’s own timer entities', async () => {
    const { id, echo } = await oneEcho();
    const initial = await document(id);
    expect(initial).toMatchObject({
      supported: true,
      connected: true,
      timers: [],
      ringing: { active: false },
    });

    const started = await json<{ timer: { id: string; name: string; totalSeconds: number } }>(
      `/api/devices/${id}/timers`,
      post(`/api/devices/${id}/timers`, { seconds: 120, name: 'pasta' }),
    );
    expect(started.status).toBe(200);
    expect(started.body.timer).toMatchObject({ name: 'pasta', totalSeconds: 120, remainingSeconds: 120 });
    await waitUntil(() => echo.timerEvents.length === 1);
    expect(echo.timerEvents[0]).toMatchObject({ type: 0, name: 'pasta', totalSeconds: 120, active: true });
    await waitUntil(
      () =>
        ctx?.devices
          .entitiesDocument(id)
          .entities.some(
            (entity) =>
              entity.type === 'text_sensor' &&
              entity.objectId === 'next_timer_name' &&
              entity.state === 'pasta',
          ) === true,
    );
    expect(echo.entities.findByObjectId('next_timer_length')).toMatchObject({ state: 120 });

    const timerId = started.body.timer.id;
    const paused = await json<{ timer: { active: boolean } }>(
      `/api/devices/${id}/timers/${timerId}/command`,
      post(`/api/devices/${id}/timers/${timerId}/command`, { action: 'pause' }),
    );
    expect(paused.status).toBe(200);
    expect(paused.body.timer.active).toBe(false);
    await waitUntil(() => (echo.timerEvents.at(-1)?.type ?? -1) === 1);
    expect(echo.timerEvents.at(-1)).toMatchObject({ active: false });

    const resumed = await json<{ timer: { active: boolean } }>(
      `/api/devices/${id}/timers/${timerId}/command`,
      post(`/api/devices/${id}/timers/${timerId}/command`, { action: 'resume' }),
    );
    expect(resumed.body.timer.active).toBe(true);

    const added = await json<{ timer: { totalSeconds: number } }>(
      `/api/devices/${id}/timers/${timerId}/command`,
      post(`/api/devices/${id}/timers/${timerId}/command`, { action: 'add_time', seconds: 60 }),
    );
    expect(added.body.timer.totalSeconds).toBe(180);

    const removed = await json<{ timer: { totalSeconds: number; remainingSeconds: number } }>(
      `/api/devices/${id}/timers/${timerId}/command`,
      post(`/api/devices/${id}/timers/${timerId}/command`, { action: 'remove_time', seconds: 60 }),
    );
    expect(removed.body.timer.totalSeconds).toBe(180);
    expect(removed.body.timer.remainingSeconds).toBeGreaterThan(100);

    const cancelled = await json<{ timer: null }>(
      `/api/devices/${id}/timers/${timerId}/command`,
      post(`/api/devices/${id}/timers/${timerId}/command`, { action: 'cancel' }),
    );
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.timer).toBeNull();
    expect((await document(id)).timers).toHaveLength(0);
    await waitUntil(() => echo.timerEvents.at(-1)?.type === 2);
  });

  it('rings on the Echo when a timer finishes, and stops with the button', async () => {
    const { id, echo } = await oneEcho();
    await json(`/api/devices/${id}/timers`, post(`/api/devices/${id}/timers`, { seconds: 1, name: 'tea' }));
    await waitUntil(() => echo.timerRinging, 5000);
    await waitUntil(() => ctx?.devices.timerDocument(id).ringing.active === true, 5000);
    expect(echo.entities.findByObjectId('ringing_timers')).toMatchObject({ state: 'tea' });
    expect((await document(id)).timers).toHaveLength(0);

    const stopped = await json<{ ringing: boolean }>(
      `/api/devices/${id}/timers/stop-ringing`,
      post(`/api/devices/${id}/timers/stop-ringing`),
    );
    expect(stopped.status).toBe(200);
    expect(stopped.body.ringing).toBe(false);
    await waitUntil(() => !echo.timerRinging);
    await waitUntil(() => ctx?.devices.timerDocument(id).ringing.active === false);
    expect(echo.timerEvents.at(-1)?.type).toBe(3);
  });

  it('refuses timers on an Echo without the TIMERS feature', async () => {
    const { id, echo } = await oneEcho({
      voiceAssistantFlags: VA_FEATURE.VOICE_ASSISTANT | VA_FEATURE.API_AUDIO | VA_FEATURE.ANNOUNCE,
    });
    const before = await document(id);
    expect(before.supported).toBe(false);
    const response = await json<{ error: { code: string } }>(
      `/api/devices/${id}/timers`,
      post(`/api/devices/${id}/timers`, { seconds: 60, name: 'pasta' }),
    );
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('ECHO_ACTION_REFUSED');
    expect(echo.timerEvents).toHaveLength(0);
  });

  it('validates bodies and caps the number of timers', async () => {
    const { id } = await oneEcho();
    expect(
      (await json(`/api/devices/${id}/timers`, post(`/api/devices/${id}/timers`, { seconds: 0 }))).status,
    ).toBe(400);
    expect(
      (
        await json(
          `/api/devices/${id}/timers`,
          post(`/api/devices/${id}/timers`, { seconds: 60, name: 'x'.repeat(61) }),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await json(
          `/api/devices/${id}/timers/missing/command`,
          post(`/api/devices/${id}/timers/missing/command`, { action: 'cancel' }),
        )
      ).status,
    ).toBe(404);
    expect(
      (await json(`/api/devices/${id}/timers`, post(`/api/devices/${id}/timers`, { seconds: 60 }))).status,
    ).toBe(200);

    let last = 0;
    for (let index = 1; index < 8; index += 1) {
      last = (
        await json(
          `/api/devices/${id}/timers`,
          post(`/api/devices/${id}/timers`, { seconds: 60, name: `timer ${index}` }),
        )
      ).status;
    }
    expect(last).toBe(200);
    const ninth = await json<{ error: { code: string } }>(
      `/api/devices/${id}/timers`,
      post(`/api/devices/${id}/timers`, { seconds: 60, name: 'ninth' }),
    );
    expect(ninth.status).toBe(409);
    expect(ninth.body.error.code).toBe('CONFLICT');
  });

  it('404s for an unknown device and clears timers when the device is deleted', async () => {
    const { id } = await oneEcho();
    expect((await json('/api/devices/9999/timers')).status).toBe(404);
    await json(`/api/devices/${id}/timers`, post(`/api/devices/${id}/timers`, { seconds: 60, name: 'gone' }));
    expect((await document(id)).timers).toHaveLength(1);
    const deleted = await ctx?.app.request(`/api/devices/${id}`, { method: 'DELETE' });
    expect(deleted?.status).toBe(204);
    expect(ctx?.timers.list(id)).toHaveLength(0);
  });
});
