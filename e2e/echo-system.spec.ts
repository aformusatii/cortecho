import type { DeviceStatus } from '@cortecho/shared';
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

async function createKeyedDevice(request: import('@playwright/test').APIRequestContext, name: string) {
  const response = await request.post('/api/devices', {
    data: {
      name,
      kind: 'test',
      host: '127.0.0.1',
      port: FAKE_ECHO_PORTS.keyed,
      apiKey: FAKE_ECHO_KEY,
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as { id: number; name: string };
}

async function devices(request: import('@playwright/test').APIRequestContext): Promise<DeviceStatus[]> {
  const response = await request.get('/api/devices');
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()) as DeviceStatus[];
}

test.describe('Echo system actions (R5/R6)', () => {
  test.beforeEach(async ({ request }) => {
    await cleanSetupState(request);
  });
  test.afterEach(async ({ request }) => {
    await cleanSetupState(request);
  });

  test('restarts on confirmation', async ({ page, request }) => {
    const device = await createDevice(request, {
      name: 'Study restart',
      port: FAKE_ECHO_PORTS.one,
      kind: 'test',
    });
    await page.goto(`/echos/${device.id}?tab=settings`);
    const system = page.getByRole('region', { name: 'System' });
    await expect(system.getByRole('button', { name: 'Restart' })).toBeEnabled({ timeout: 15_000 });

    await system.getByRole('button', { name: 'Restart' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText(/drops its link for about a minute/i);
    await dialog.getByRole('button', { name: 'Restart' }).click();

    await expect
      .poll(async () => {
        const response = await request.get(control('/echo/1/buttons'));
        if (response.status() !== 200) return null;
        const body = (await response.json()) as { presses: number[] };
        return body.presses.includes(48);
      })
      .toBe(true);
    await expect
      .poll(async () => (await devices(request)).find((candidate) => candidate.id === device.id)?.state)
      .toBe('connected');
  });

  test('shows firmware, checks it and installs it with progress', async ({ page, request }, testInfo) => {
    const set = await request.post(control('/echo/3/update'), {
      data: {
        currentVersion: '2026.11.08',
        latestVersion: '2026.12.01',
        title: 'hassmic',
        summary: 'Fix the thing',
        releaseUrl: 'https://example.test/releases/2026.12.01',
      },
    });
    expect(set.status()).toBe(204);

    const device = await createKeyedDevice(request, 'Study firmware');
    await page.goto(`/echos/${device.id}?tab=settings`);
    const system = page.getByRole('region', { name: 'System' });
    await expect(system).toContainText('2026.11.08', { timeout: 15_000 });
    await expect(system).toContainText('2026.12.01');

    await system.getByRole('button', { name: 'Check for updates' }).click();
    if (testInfo.project.name === 'desktop') await saveScreenshot(page, testInfo, 'firmware');

    await system.getByRole('button', { name: 'Install' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('2026.12.01');
    await expect(dialog).toContainText('2026.11.08');
    await expect(dialog).toContainText(/restarts/i);
    await dialog.getByRole('button', { name: 'Install' }).click();

    await expect(system.getByRole('progressbar', { name: 'Firmware install progress' })).toBeVisible({
      timeout: 10_000,
    });

    await expect
      .poll(
        async () => {
          const response = await request.get(`/api/devices/${device.id}/entities`);
          if (response.status() !== 200) return null;
          const document = (await response.json()) as {
            entities: { objectId: string; type: string; state?: { currentVersion?: string } }[];
          };
          const firmware = document.entities.find((entity) => entity.objectId === 'firmware');
          return firmware?.state?.currentVersion ?? null;
        },
        { timeout: 20_000 },
      )
      .toBe('2026.12.01');
  });

  test('disables install on a plaintext link with the reason', async ({ page, request }) => {
    const device = await createDevice(request, {
      name: 'Study plaintext',
      port: FAKE_ECHO_PORTS.one,
      kind: 'test',
    });
    await page.goto(`/echos/${device.id}?tab=settings`);
    const system = page.getByRole('region', { name: 'System' });
    await expect(system.getByRole('button', { name: 'Install' })).toBeDisabled({ timeout: 15_000 });
    await expect(system).toContainText(/needs the encrypted link/i);
  });

  test('factory reset clears the key and needs adoption again', async ({ page, request }) => {
    const device = await createKeyedDevice(request, 'Study reset');
    await page.goto(`/echos/${device.id}?tab=settings`);
    const system = page.getByRole('region', { name: 'System' });
    await expect(system.getByRole('button', { name: 'Factory reset' })).toBeEnabled({
      timeout: 15_000,
    });

    await system.getByRole('button', { name: 'Factory reset' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText(/Wi-Fi/i);
    await expect(dialog).toContainText(/key/i);
    await dialog.getByRole('button', { name: 'Factory reset' }).click();

    await expect
      .poll(async () => {
        const current = (await devices(request)).find((candidate) => candidate.id === device.id);
        return current ? `${current.hasKey}:${current.encryption}` : null;
      })
      .toBe('false:plaintext');
    await expect
      .poll(async () => (await devices(request)).find((candidate) => candidate.id === device.id)?.state, {
        timeout: 20_000,
      })
      .toBe('connected');
  });
});
