import type { EchoTimersDocument } from '@cortecho/shared';
import { expect, test } from '@playwright/test';
import { cleanSetupState, createDevice, FAKE_ECHO_PORTS, saveScreenshot } from './helpers.ts';

/** R8: the Assist timers card on the Echo page. */
test.describe('Assist timers', () => {
  test.beforeEach(async ({ request }) => {
    await cleanSetupState(request);
  });
  test.afterEach(async ({ request }) => {
    await cleanSetupState(request);
  });

  test('shows a timer, pauses/resumes it and cancels it', async ({ page, request }, testInfo) => {
    const device = await createDevice(request, {
      name: 'Study',
      port: FAKE_ECHO_PORTS.two,
      kind: 'test',
    });
    await page.goto(`/echos/${device.id}?tab=settings`);
    const timers = page.getByRole('region', { name: 'Assist timers' });
    await expect(timers).toBeVisible({ timeout: 15_000 });
    await expect(timers).toContainText('No timers.');

    const started = await request.post(`/api/devices/${device.id}/timers`, {
      data: { seconds: 120, name: 'pasta' },
    });
    expect(started.status(), await started.text()).toBe(200);

    const row = timers.locator('[data-timer]');
    await expect(row).toContainText('pasta', { timeout: 10_000 });
    await expect(row).toContainText(/\d:\d\d left/);
    if (testInfo.project.name === 'desktop') await saveScreenshot(page, testInfo, 'echo-timers');

    await timers.getByRole('button', { name: 'Pause pasta' }).click();
    await expect(row).toContainText('paused');
    await timers.getByRole('button', { name: 'Resume pasta' }).click();
    await expect(row).toContainText('left');

    await timers.getByRole('button', { name: 'Cancel pasta' }).click();
    await expect(timers).toContainText('No timers.');
    const document = (await (
      await request.get(`/api/devices/${device.id}/timers`)
    ).json()) as EchoTimersDocument;
    expect(document.timers).toHaveLength(0);
  });

  test('shows a ringing timer and stops it', async ({ page, request }) => {
    const device = await createDevice(request, {
      name: 'Study',
      port: FAKE_ECHO_PORTS.two,
      kind: 'test',
    });
    await page.goto(`/echos/${device.id}?tab=settings`);
    const timers = page.getByRole('region', { name: 'Assist timers' });
    await expect(timers).toBeVisible({ timeout: 15_000 });

    const started = await request.post(`/api/devices/${device.id}/timers`, {
      data: { seconds: 1, name: 'tea' },
    });
    expect(started.status(), await started.text()).toBe(200);

    const ringing = timers.locator('[data-timer-ringing]');
    await expect(ringing).toContainText('Ringing: tea', { timeout: 15_000 });
    await ringing.getByRole('button', { name: 'Stop' }).click();
    await expect(ringing).toBeHidden();
    const document = (await (
      await request.get(`/api/devices/${device.id}/timers`)
    ).json()) as EchoTimersDocument;
    expect(document.ringing.active).toBe(false);
  });
});
