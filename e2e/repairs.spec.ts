import { expect, test } from '@playwright/test';
import { cleanSetupState, createDevice, FAKE_ECHO_KEY, FAKE_ECHO_PORTS, waitForStatus } from './helpers.ts';

// Repairs (spec §5.4): device problems carry a Fix that opens the step which
// settles them. The e2e server runs in production mode, so a missing reply
// address is a device problem too.
const WRONG_KEY = Buffer.alloc(32, 3).toString('base64');

test.describe('Repairs', () => {
  test.beforeEach(async ({ request }) => {
    await cleanSetupState(request);
  });
  test.afterEach(async ({ request }) => {
    await cleanSetupState(request);
  });

  test('fixes an Echo whose key Cortecho does not know', async ({ page, request }) => {
    // A keyed FakeEcho and a row without the key: plaintext is refused, so the
    // device reports `encryption-required` (the "already secured" branch).
    await createDevice(request, { name: 'Kitchen', port: FAKE_ECHO_PORTS.keyed, kind: 'echo' });

    await page.goto('/');
    await waitForStatus(page);
    const card = page.getByRole('region', { name: 'Kitchen' });
    await expect(card.getByText('The Echo has an API key: add the key to this Echo')).toBeVisible({
      timeout: 15_000,
    });

    await card.getByRole('button', { name: 'Fix' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'This Echo is already secured.' })).toBeVisible();

    await dialog.getByLabel('Key', { exact: true }).fill(WRONG_KEY);
    await dialog.getByRole('button', { name: 'Use this key' }).click();
    await expect(dialog.getByText("This is not the Echo's key.")).toBeVisible({ timeout: 20_000 });

    await dialog.getByLabel('Key', { exact: true }).fill(FAKE_ECHO_KEY);
    await dialog.getByRole('button', { name: 'Use this key' }).click();
    await expect(dialog).toBeHidden({ timeout: 20_000 });

    await expect(card.getByText('Connected', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(card.getByText('Encrypted (API key)')).toBeVisible();
    const devices = (await (await request.get('/api/devices')).json()) as { hasKey: boolean }[];
    expect(devices[0]).toMatchObject({ hasKey: true });
  });

  for (const transient of ['reply-address-missing', null]) {
    test(`keeps the key repair dialog while the link reports ${transient ?? 'no problem'}`, async ({
      page,
      request,
    }) => {
      await createDevice(request, { name: 'Kitchen', port: FAKE_ECHO_PORTS.keyed, kind: 'echo' });

      await page.goto('/');
      await waitForStatus(page);
      const card = page.getByRole('region', { name: 'Kitchen' });
      await expect(card.getByText('The Echo has an API key: add the key to this Echo')).toBeVisible({
        timeout: 15_000,
      });
      await card.getByRole('button', { name: 'Fix' }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByRole('heading', { name: 'This Echo is already secured.' })).toBeVisible();
      const input = dialog.getByLabel('Key', { exact: true });
      await input.fill('draft-key');

      // The restarted link is `connecting` before it reports the key result: with
      // another problem, or with none. The open dialog must keep its state.
      let resolveTransient = () => {};
      const servedTransient = new Promise<void>((resolve) => {
        resolveTransient = resolve;
      });
      await page.route('**/api/health', async (route) => {
        const response = await route.fetch();
        const health = (await response.json()) as { devices: { problem: string | null }[] };
        for (const device of health.devices) device.problem = transient;
        await route.fulfill({
          response,
          body: JSON.stringify(health),
          headers: { ...response.headers(), 'content-type': 'application/json' },
        });
        if (health.devices.length > 0) resolveTransient();
      });
      await servedTransient;
      // By text, not by role: the open modal hides the page from the roles.
      await expect(page.getByText('The Echo has an API key: add the key to this Echo')).toHaveCount(0);

      await expect(dialog).toBeVisible();
      await expect(input).toHaveValue('draft-key');
    });
  }

  test('closes the key repair after a retry even when the save is slow', async ({ page, request }) => {
    await createDevice(request, { name: 'Kitchen', port: FAKE_ECHO_PORTS.keyed, kind: 'echo' });

    await page.goto('/');
    await waitForStatus(page);
    const card = page.getByRole('region', { name: 'Kitchen' });
    await expect(card.getByText('The Echo has an API key: add the key to this Echo')).toBeVisible({
      timeout: 15_000,
    });
    await card.getByRole('button', { name: 'Fix' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'This Echo is already secured.' })).toBeVisible();

    // Hold the save long enough for React to run effects with the previous
    // attempt's `invalid-key` still in the query cache. Keep the health card
    // on the key problem so the dialog can only close via its own key result,
    // not because the card switches to another problem.
    await page.route('**/api/health', async (route) => {
      const response = await route.fetch();
      const health = (await response.json()) as { devices: { problem: string | null }[] };
      for (const device of health.devices) device.problem = 'invalid-key';
      await route.fulfill({
        response,
        body: JSON.stringify(health),
        headers: { ...response.headers(), 'content-type': 'application/json' },
      });
    });
    await page.route('**/api/devices/*', async (route) => {
      if (route.request().method() === 'PATCH') {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      await route.continue();
    });

    await dialog.getByLabel('Key', { exact: true }).fill(WRONG_KEY);
    await dialog.getByRole('button', { name: 'Use this key' }).click();
    await expect(dialog.getByText("This is not the Echo's key.")).toBeVisible({ timeout: 20_000 });

    await dialog.getByLabel('Key', { exact: true }).fill(FAKE_ECHO_KEY);
    await dialog.getByRole('button', { name: 'Use this key' }).click();
    await expect(dialog).toBeHidden({ timeout: 20_000 });
  });

  test('fixes the reply address from Settings → Network', async ({ page, request }) => {
    await createDevice(request, { name: 'Kitchen', port: FAKE_ECHO_PORTS.one, kind: 'echo' });

    await page.goto('/');
    await waitForStatus(page);
    const card = page.getByRole('region', { name: 'Kitchen' });
    await expect(
      card.getByText("The reply address is not set: add this computer's address in Settings → Network"),
    ).toBeVisible({ timeout: 15_000 });

    await card.getByRole('link', { name: 'Fix' }).click();
    await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
    expect(new URL(page.url()).hash).toBe('#section-network');
    // On a phone the section is a collapsed accordion: the anchor opens it.
    await expect(page.getByLabel('Reply address', { exact: true })).toBeVisible();
  });
});
