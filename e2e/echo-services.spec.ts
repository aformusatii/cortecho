import { expect, test } from '@playwright/test';
import {
  cleanSetupState,
  createDevice,
  FAKE_ECHO_CONTROL_PORT,
  FAKE_ECHO_KEY,
  FAKE_ECHO_PORTS,
  saveScreenshot,
} from './helpers.ts';

const control = (path: string) => `http://127.0.0.1:${FAKE_ECHO_CONTROL_PORT}${path}`;

test.describe('Echo events and services', () => {
  test.beforeEach(async ({ request }) => {
    await cleanSetupState(request);
  });
  test.afterEach(async ({ request }) => {
    await cleanSetupState(request);
  });

  test('records events, drops in, sets the LEDs and allows Home Assistant actions', async ({
    page,
    request,
  }, testInfo) => {
    // The keyed Echo is index 3 on the simulator; Drop In needs its keyed link.
    const kitchen = await createDevice(request, {
      name: 'Kitchen',
      port: FAKE_ECHO_PORTS.keyed,
      kind: 'test',
      apiKey: FAKE_ECHO_KEY,
    });
    const bedroom = await createDevice(request, {
      name: 'Bedroom',
      port: FAKE_ECHO_PORTS.one,
      kind: 'test',
    });
    expect(bedroom.id).not.toBe(kitchen.id);

    await page.goto(`/echos/${kitchen.id}?tab=settings`);
    const actions = page.getByRole('region', { name: 'Home Assistant actions' });
    await expect(actions).toBeVisible();
    const allow = actions.getByRole('switch', {
      name: 'Allow this Echo to perform Home Assistant actions',
    });
    await expect(allow).not.toBeChecked();
    await allow.click();
    await expect(allow).toBeChecked();
    await page.reload();
    await expect(
      page
        .getByRole('region', { name: 'Home Assistant actions' })
        .getByRole('switch', { name: 'Allow this Echo to perform Home Assistant actions' }),
    ).toBeChecked({ timeout: 15_000 });

    // R11: Drop In on the other Echo, by name.
    const dropIn = page.getByRole('region', { name: 'Drop In' });
    const target = dropIn.getByLabel('Drop In target');
    await expect(target.locator(`option[value="Bedroom"]`)).toHaveCount(1, { timeout: 20_000 });
    await target.selectOption('Bedroom');
    await dropIn.getByRole('button', { name: 'Call', exact: true }).click();
    await expect(dropIn).toContainText('Connected to e2e-fake-echo-1', { timeout: 15_000 });

    const dropCall = await request.get(control('/echo/3/services'));
    expect(dropCall.status()).toBe(200);
    const calls = ((await dropCall.json()) as { calls: { key: number; args: unknown[] }[] }).calls;
    expect(calls.some((call) => call.key === 44)).toBe(true);

    // R11: one colour per LED while the per-LED feature is on.
    const lights = page.getByRole('region', { name: 'Lights' });
    await lights.getByRole('button', { name: 'Set LEDs' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('LED 1', { exact: true }).fill('#ff0000');
    await dialog.getByRole('button', { name: 'Apply' }).click();
    await expect(dialog).toBeHidden({ timeout: 15_000 });

    const afterLeds = await request.get(control('/echo/3/services'));
    const ledCalls = (
      (await afterLeds.json()) as {
        calls: { key: number; args: { kind: string; values?: string[] }[] }[];
      }
    ).calls;
    const leds = ledCalls.find((call) => call.key === 60);
    expect(leds?.args[0]?.values?.[0]).toBe('#ff0000');

    // R9: an event and a read-only entity appear on the Echo page.
    const heard = await request.post(control('/echo/3/state'), {
      data: { objectId: 'last_heard', value: 'turn on the lights' },
    });
    expect(heard.status()).toBe(204);
    const event = await request.post(control('/echo/3/event'), {
      data: { objectId: 'button', eventType: 'single' },
    });
    expect(event.status()).toBe(204);

    await page.goto(`/echos/${kitchen.id}?tab=overview`);
    const reports = page.getByRole('region', { name: 'Echo reports' });
    await expect(reports).toContainText('turn on the lights', { timeout: 20_000 });
    const events = page.getByRole('region', { name: 'Recent events' });
    await expect(events).toContainText('single', { timeout: 20_000 });
    await expect(events).toContainText('Button');
    if (testInfo.project.name === 'desktop') await saveScreenshot(page, testInfo, 'echo-events');
  });
});
