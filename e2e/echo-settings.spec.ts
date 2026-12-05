import { expect, test } from '@playwright/test';
import {
  cleanSetupState,
  createDevice,
  FAKE_ECHO_CONTROL_PORT,
  FAKE_ECHO_PORTS,
  saveScreenshot,
} from './helpers.ts';

const control = (path: string) => `http://127.0.0.1:${FAKE_ECHO_CONTROL_PORT}${path}`;

test.describe('Echo settings', () => {
  test.beforeEach(async ({ request }) => {
    await cleanSetupState(request);
  });
  test.afterEach(async ({ request }) => {
    await cleanSetupState(request);
  });

  test('shows the Echo settings read-only and switches the wake word', async ({
    page,
    request,
  }, testInfo) => {
    const device = await createDevice(request, {
      name: 'Study',
      port: FAKE_ECHO_PORTS.two,
      kind: 'test',
    });
    await page.goto(`/echos/${device.id}?tab=settings`);
    await expect(page.getByRole('heading', { name: 'Study', level: 1 })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Echo settings' })).toBeVisible();

    // All hassmic areas in that order (Other is the catch-all and stays empty here).
    for (const group of [
      'Sound and media',
      'Lights',
      'Timers',
      'Buttons and sounds',
      'Bluetooth',
      'Drop In',
      'Multi-Echo',
      'Experimental',
      'System',
    ]) {
      await expect(page.getByRole('region', { name: group, exact: true })).toBeVisible({ timeout: 15_000 });
    }
    const sound = page.getByRole('region', { name: 'Sound and media' });
    await expect(sound.getByRole('switch', { name: 'Mute', exact: true })).not.toBeChecked();
    await expect(sound.locator('[data-entity="media_player"]')).toContainText('Idle');
    await expect(page.getByRole('region', { name: 'System' })).toContainText('2026.11.08');

    // Services carry no display name: rows read as labels, not raw object ids.
    const lights = page.getByRole('region', { name: 'Lights' });
    await expect(lights.locator('[data-entity="light_ring_leds"]')).toContainText('Light ring LEDs');
    const multiEcho = page.getByRole('region', { name: 'Multi-Echo' });
    const arbitration = multiEcho.locator('[data-entity="arbitration_key"]');
    await expect(arbitration).toContainText('Arbitration key');
    await expect(arbitration).not.toContainText('arbitration_key');

    if (testInfo.project.name === 'desktop') await saveScreenshot(page, testInfo, 'echo-settings');

    // The Sendspin token is hidden until an explicit reveal, then hides again.
    const system = page.getByRole('region', { name: 'System' });
    const token = system.locator('[data-entity="sendspin_pairing_token"]');
    await expect(token).toContainText('Hidden');
    await token.getByRole('button', { name: 'Show' }).click();
    await expect(token).toContainText('fake-pairing-token-123');
    await token.getByRole('button', { name: 'Hide' }).click();
    await expect(token).toContainText('Hidden');

    // R2: the Echo reports Computer; changing it returns the reported choice.
    const wake = page.getByRole('region', { name: 'Wake word' });
    const first = wake.getByRole('combobox', { name: 'Wake word', exact: true });
    const second = wake.getByRole('combobox', { name: 'Wake word 2', exact: true });
    await expect(first).toHaveValue('computer_en', { timeout: 15_000 });
    await expect(second).toHaveValue('');
    await first.selectOption('alexa_en');
    await expect(first).toHaveValue('alexa_en');
    if (testInfo.project.name === 'desktop') await saveScreenshot(page, testInfo, 'wake-word');

    await second.selectOption('echo_en');
    await expect(first).toHaveValue('alexa_en');
    await expect(second).toHaveValue('echo_en');
    await second.selectOption('');
    await expect(second).toHaveValue('');
    await expect(first).toHaveValue('alexa_en');

    // Live state: a change on the Echo appears through the same polling.
    const changed = await request.post(control('/echo/2/state'), {
      data: { objectId: 'mute', value: true },
    });
    expect(changed.status()).toBe(204);
    await expect(sound.getByRole('switch', { name: 'Mute', exact: true })).toBeChecked({ timeout: 10_000 });
  });

  test('disables the wake word controls when the Echo has no models', async ({ page, request }) => {
    const set = await request.post(control('/echo/4/wake-words'), {
      data: { words: [], active: [], maxActive: 2 },
    });
    expect(set.status()).toBe(204);
    const device = await createDevice(request, {
      name: 'Hidden',
      port: FAKE_ECHO_PORTS.hidden,
      kind: 'test',
    });
    await page.goto(`/echos/${device.id}?tab=settings`);
    const wake = page.getByRole('region', { name: 'Wake word' });
    await expect(wake).toContainText(/no wake words Cortecho can choose/i, { timeout: 15_000 });
    await expect(wake.getByRole('combobox', { name: 'Wake word', exact: true })).toBeDisabled();
    await expect(wake.getByRole('link', { name: /Open the Echo’s settings/ })).toHaveAttribute(
      'href',
      'http://127.0.0.1:28931',
    );
  });
});
