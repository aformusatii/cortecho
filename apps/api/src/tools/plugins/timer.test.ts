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

const json = (value: string) => JSON.parse(value) as Record<string, unknown>;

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
  return { runtime: ctx, id, echo };
}

function snapshot(deviceId: number | null) {
  if (!ctx) throw new Error('not set up');
  return ctx.runtime.tools.snapshot({ settings: ctx.settings.current().settings, deviceId });
}

function description(deviceId: number | null): string {
  const definition = snapshot(deviceId)
    .definitions()
    .find((candidate) => candidate.name === 'timer');
  return definition?.description ?? '';
}

async function call(deviceId: number | null, args: Record<string, unknown>) {
  return snapshot(deviceId).call('timer', JSON.stringify(args), { deviceId });
}

describe('timer tool', () => {
  it('is offered to the speaking Echo only', async () => {
    const { id } = await oneEcho();
    expect(description(id)).toContain('Controls the timers on Kitchen');
    expect(description(id)).toContain('Now: none.');
    expect(description(id)).toContain('Ringing: none.');
    expect(description(null)).toBe('');
  });

  it('is not offered to an Echo without the TIMERS feature', async () => {
    const plain = await oneEcho({
      voiceAssistantFlags: VA_FEATURE.VOICE_ASSISTANT | VA_FEATURE.API_AUDIO,
    });
    expect(description(plain.id)).toBe('');
    const refused = await call(plain.id, { action: 'start', duration_seconds: 60 });
    expect(refused.ok).toBe(false);
    expect(refused.output).toMatch(/unknown tool/);
  });

  it('starts a timer and reports it in the next snapshot and in status', async () => {
    const { id, echo } = await oneEcho();
    const started = await call(id, { action: 'start', duration_seconds: 300, name: 'pasta' });
    expect(started.ok).toBe(true);
    expect(json(started.output)).toMatchObject({
      device: 'Kitchen',
      timer: { name: 'pasta', totalSeconds: 300, remainingSeconds: 300, active: true },
    });
    expect(description(id)).toContain('pasta');
    await waitUntil(() => echo.timerEvents.length === 1);
    expect(echo.timerEvents[0]).toMatchObject({ type: 0, name: 'pasta', totalSeconds: 300 });

    const status = await call(id, { action: 'status', name: 'pasta' });
    expect(status.ok).toBe(true);
    const body = json(status.output);
    expect(body.timers).toHaveLength(1);
    expect((body.timers as { remainingSeconds: number }[])[0]?.remainingSeconds).toBe(300);
  });

  it('pauses, resumes, adds and removes time', async () => {
    const { id } = await oneEcho();
    await call(id, { action: 'start', duration_seconds: 120, name: 'soup' });

    const paused = await call(id, { action: 'pause', name: 'soup' });
    expect(paused.ok).toBe(true);
    expect(json(paused.output)).toMatchObject({ timer: { active: false } });

    const resumed = await call(id, { action: 'resume', name: 'soup' });
    expect(json(resumed.output)).toMatchObject({ timer: { active: true } });

    const added = await call(id, { action: 'add_time', name: 'soup', seconds: 60 });
    expect(json(added.output)).toMatchObject({ timer: { totalSeconds: 180 } });

    const removed = await call(id, { action: 'remove_time', name: 'soup', seconds: 30 });
    expect(json(removed.output)).toMatchObject({ timer: { totalSeconds: 180 } });
    expect(((json(removed.output).timer as { remainingSeconds: number }).remainingSeconds ?? 0) > 120).toBe(
      true,
    );
  });

  it('cancels one, asks when several match, and cancels all', async () => {
    const { id } = await oneEcho();
    await call(id, { action: 'start', duration_seconds: 300, name: 'pasta' });
    await call(id, { action: 'start', duration_seconds: 60, name: 'tea' });

    const ambiguous = await call(id, { action: 'cancel' });
    expect(ambiguous.ok).toBe(false);
    expect(ambiguous.output).toMatch(/Several timers are running/);

    const cancelled = await call(id, { action: 'cancel', name: 'pasta timer' });
    expect(cancelled.ok).toBe(true);
    expect(json(cancelled.output)).toMatchObject({ cancelled: { name: 'pasta' } });

    const all = await call(id, { action: 'cancel_all' });
    expect(all.ok).toBe(true);
    expect((json(all.output).cancelled as unknown[]).length).toBe(1);
    const status = await call(id, { action: 'status' });
    expect(json(status.output).timers).toHaveLength(0);
  });

  it('addresses an unnamed timer by its length', async () => {
    const { id } = await oneEcho();
    await call(id, { action: 'start', duration_seconds: 300 });
    const status = await call(id, { action: 'status', name: '5 minutes' });
    expect(status.ok).toBe(true);
    expect((json(status.output).timers as unknown[]).length).toBe(1);
    expect(description(id)).toContain('the 5 min timer');
  });

  it('stops a ringing timer', async () => {
    const { id, echo } = await oneEcho();
    await call(id, { action: 'start', duration_seconds: 1, name: 'tea' });
    await waitUntil(() => echo.timerRinging, 5000);
    await waitUntil(() => ctx?.devices.timerDocument(id).ringing.names.includes('tea') === true, 5000);
    expect(description(id)).toMatch(/Ringing: tea/);

    const stopped = await call(id, { action: 'stop_ringing' });
    expect(stopped.ok).toBe(true);
    expect(json(stopped.output)).toMatchObject({ ringing: false, stopped: true });
    await waitUntil(() => !echo.timerRinging);
    expect(description(id)).toContain('Ringing: none.');
  });

  it('refuses bad arguments with a message the model can use', async () => {
    const { id } = await oneEcho();
    const noDuration = await call(id, { action: 'start' });
    expect(noDuration.ok).toBe(false);
    expect(noDuration.output).toMatch(/duration_seconds/);

    const badDuration = await call(id, { action: 'start', duration_seconds: 0 });
    expect(badDuration.ok).toBe(false);

    const longName = await call(id, { action: 'start', duration_seconds: 60, name: 'x'.repeat(61) });
    expect(longName.ok).toBe(false);
    expect(longName.output).toMatch(/60 characters/);

    const unknown = await call(id, { action: 'nonsense' });
    expect(unknown.ok).toBe(false);
    expect(unknown.output).toMatch(/Unknown action/);

    const noTimer = await call(id, { action: 'cancel', name: 'pasta' });
    expect(noTimer.ok).toBe(false);
    expect(noTimer.output).toMatch(/No timers are running/);
  });
});
