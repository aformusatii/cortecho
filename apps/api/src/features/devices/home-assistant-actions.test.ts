import { afterEach, describe, expect, it } from 'vitest';
import { FakeEcho } from '../../esphome/fake-echo.ts';
import { HASSMIC_KEY } from '../../esphome/fake-echo-entities.ts';
import { decodeAnnounceRequest, MSG } from '../../esphome/messages.ts';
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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function setup(specs: { name: string; nodeName: string; apiKey: Buffer | null }[]): Promise<void> {
  echoes = await Promise.all(
    specs.map(async (spec, index) => {
      const echo = new FakeEcho({
        nodeName: spec.nodeName,
        macAddress: `02:00:00:00:10:0${index + 1}`,
        apiKey: spec.apiKey,
        timing: 'fast',
      });
      await echo.start();
      return echo;
    }),
  );
  ctx = createTestRuntime({
    devices: specs.map((spec, index) => ({
      name: spec.name,
      port: echoes[index]?.port ?? 1,
      apiKey: spec.apiKey ? spec.apiKey.toString('base64') : null,
    })),
  });
  for (const echo of echoes) echo.fetchAudio = ctx.fetchAudio;
  await ctx.startDevices();
  await waitUntil(() => echoes.every((echo) => echo.isSubscribed));
  await waitUntil(() => echoes.every((echo) => echo.haActionsSubscribed && echo.haStatesSubscribed));
  await waitUntil(() => ctx?.devices.list().every((device) => device.nodeName !== null) === true);
}

function deviceId(name: string): number {
  const found = ctx?.created.find((device) => device.name === name);
  if (!found) throw new Error(`no device ${name}`);
  return found.id;
}

describe('R10 Echo to Home Assistant actions', () => {
  it('subscribes to actions and state requests on every connect', async () => {
    await setup([{ name: 'Kitchen', nodeName: 'kitchen', apiKey: null }]);
    const echo = echoes[0];
    expect(echo?.haActionsSubscribed).toBe(true);
    expect(echo?.haStatesSubscribed).toBe(true);
  });

  it('speaks an assist_satellite.announce message only when the owner allows it', async () => {
    await setup([{ name: 'Kitchen', nodeName: 'kitchen', apiKey: null }]);
    const echo = echoes[0];
    if (!echo || !ctx) throw new Error('setup failed');
    const id = deviceId('Kitchen');

    // Off by default: the event is not spoken.
    expect(
      echo.sendHomeAssistantAction({
        service: 'assist_satellite.announce',
        data: { message: 'Dinner is ready' },
        dataTemplate: { entity_id: 'assist_satellite.kitchen', preannounce: '{{ false }}' },
      }),
    ).toBe(true);
    await sleep(200);
    expect(ctx.services.calls.tts).toHaveLength(0);

    ctx.devices.setAllowHomeAssistantActions(id, true);
    echo.sendHomeAssistantAction({
      service: 'assist_satellite.announce',
      data: { message: 'Dinner is ready' },
      dataTemplate: { entity_id: 'assist_satellite.kitchen', preannounce: '{{ false }}' },
    });
    await waitUntil(() => echo.announcements.length > 0);
    expect(ctx.services.calls.tts).toContain('Dinner is ready');
    // No chime: the announcement request carries no preannounce media.
    expect(echo.played.at(-1)?.kind).toBe('announcement');
    const announce = echo.received
      .filter((message) => message.type === MSG.VOICE_ASSISTANT_ANNOUNCE_REQUEST)
      .at(-1);
    if (!announce) throw new Error('expected an announcement request');
    expect(decodeAnnounceRequest(announce.payload).preannounceMediaId).toBe('');
  });

  it('records a tag scan even when actions are off and answers the state request', async () => {
    await setup([{ name: 'Kitchen', nodeName: 'kitchen', apiKey: null }]);
    const echo = echoes[0];
    if (!echo) throw new Error('setup failed');
    expect(ctx?.devices.list()[0]?.allowHomeAssistantActions).toBe(false);

    expect(echo.scanTag('hassmic_abc')).toBe(true);
    echo.requestHomeAssistantState('tag.hassmic_abc');
    await waitUntil(() => echo.homeAssistantStates.length === 1);
    expect(echo.homeAssistantStates[0]?.entityId).toBe('tag.hassmic_abc');
    expect(Number.isNaN(Date.parse(echo.homeAssistantStates[0]?.state ?? ''))).toBe(false);

    // HA sends nothing for a missing entity.
    echo.requestHomeAssistantState('tag.hassmic_unknown');
    await sleep(200);
    expect(echo.homeAssistantStates).toHaveLength(1);
  });

  it('hands an arbitration key to a managed, keyed Echo only when allowed', async () => {
    const key = Buffer.alloc(32, 7);
    await setup([
      { name: 'Kitchen', nodeName: 'kitchen', apiKey: key },
      { name: 'Bedroom', nodeName: 'bedroom', apiKey: key },
    ]);
    const [kitchen, bedroom] = echoes;
    if (!kitchen || !bedroom || !ctx) throw new Error('setup failed');
    const kitchenId = deviceId('Kitchen');

    const action = {
      service: 'esphome.bedroom_arbitration_key',
      data: { network: '0123456789abcdef', key: 'c2VhbGVk' },
    };
    // Off by default.
    kitchen.sendHomeAssistantAction(action);
    await sleep(200);
    expect(bedroom.entities.serviceCalls).toHaveLength(0);

    ctx.devices.setAllowHomeAssistantActions(kitchenId, true);
    kitchen.sendHomeAssistantAction(action);
    await waitUntil(() => bedroom.entities.serviceCalls.length === 1);
    expect(bedroom.entities.serviceCalls[0]).toMatchObject({
      key: HASSMIC_KEY.ARB_SERVICE,
      args: [
        { kind: 'string', value: '0123456789abcdef' },
        { kind: 'string', value: 'c2VhbGVk' },
      ],
    });
  });

  it('refuses an arbitration key for a plaintext target or an unknown node', async () => {
    const key = Buffer.alloc(32, 9);
    await setup([
      { name: 'Kitchen', nodeName: 'kitchen', apiKey: key },
      { name: 'Bedroom', nodeName: 'bedroom', apiKey: null },
    ]);
    const [kitchen, bedroom] = echoes;
    if (!kitchen || !bedroom || !ctx) throw new Error('setup failed');

    ctx.devices.setAllowHomeAssistantActions(deviceId('Kitchen'), true);
    kitchen.sendHomeAssistantAction({
      service: 'esphome.bedroom_arbitration_key',
      data: { network: '01', key: 'c2VhbGVk' },
    });
    kitchen.sendHomeAssistantAction({
      service: 'esphome.no_such_echo_arbitration_key',
      data: { network: '01', key: 'c2VhbGVk' },
    });
    await sleep(300);
    expect(bedroom.entities.serviceCalls).toHaveLength(0);
  });
});
