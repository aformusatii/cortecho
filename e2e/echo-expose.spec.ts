import type { EchoEntitiesDocument } from '@cortecho/shared';
import { expect, test } from '@playwright/test';
import { cleanSetupState, createDevice, FAKE_ECHO_PORTS } from './helpers.ts';

async function exposures(
  request: import('@playwright/test').APIRequestContext,
  deviceId: number,
): Promise<Record<string, boolean>> {
  const response = await request.get(`/api/devices/${deviceId}/entities`);
  expect(response.status(), await response.text()).toBe(200);
  return ((await response.json()) as EchoEntitiesDocument).exposures;
}

test.describe('Expose to voice (R7)', () => {
  test.beforeEach(async ({ request }) => {
    await cleanSetupState(request);
  });
  test.afterEach(async ({ request }) => {
    await cleanSetupState(request);
  });

  test('shows and stores the per-entity Expose switch', async ({ page, request }) => {
    const device = await createDevice(request, {
      name: 'Study expose',
      port: FAKE_ECHO_PORTS.one,
      kind: 'test',
    });
    await page.goto(`/echos/${device.id}?tab=settings`);

    // D3 defaults: switches are exposed, numbers are not.
    const dnd = page
      .locator('[data-entity="do_not_disturb"]')
      .getByRole('switch', { name: 'Expose Do not disturb to voice' });
    await expect(dnd).toBeChecked();
    const bass = page
      .locator('[data-entity="equalizer_bass"]')
      .getByRole('switch', { name: 'Expose Equalizer bass to voice' });
    await expect(bass).not.toBeChecked();

    await bass.click();
    await expect(bass).toBeChecked();
    await expect.poll(async () => (await exposures(request, device.id)).equalizer_bass).toBe(true);

    // Home Assistant's defaults skip config entities, even switches.
    const wakeSound = page
      .locator('[data-entity="wake_sound"]')
      .getByRole('switch', { name: 'Expose Wake sound to voice' });
    await expect(wakeSound).not.toBeChecked();
    await wakeSound.click();
    await expect(wakeSound).toBeChecked();
    await expect.poll(async () => (await exposures(request, device.id)).wake_sound).toBe(true);

    // The wake-word selects use the same app-side list.
    const wake = page.getByRole('region', { name: 'Wake word' });
    const wakeSwitch = wake.getByRole('switch', { name: 'Expose Wake word to voice' });
    await expect(wakeSwitch).toBeEnabled();
    await expect(wakeSwitch).not.toBeChecked();
    await wakeSwitch.click();
    await expect(wakeSwitch).toBeChecked();
    await expect.poll(async () => (await exposures(request, device.id)).wake_word_select).toBe(true);

    // A secret is never exposable and has no switch.
    const token = page.locator('[data-entity="sendspin_pairing_token"]');
    await expect(token.getByText('Never exposed to voice')).toBeVisible();
    await expect(token.getByRole('switch')).toHaveCount(0);

    // The owner's choice survives a reload.
    await page.reload();
    await expect(
      page.locator('[data-entity="equalizer_bass"]').getByRole('switch', {
        name: 'Expose Equalizer bass to voice',
      }),
    ).toBeChecked();
  });
});
