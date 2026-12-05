import type { EchoEntitiesDocument, EchoEntity } from '@cortecho/shared';
import { expect, test } from '@playwright/test';
import { cleanSetupState, createDevice, FAKE_ECHO_CONTROL_PORT, FAKE_ECHO_PORTS } from './helpers.ts';

const control = (path: string) => `http://127.0.0.1:${FAKE_ECHO_CONTROL_PORT}${path}`;

async function reported(
  request: import('@playwright/test').APIRequestContext,
  deviceId: number,
  objectId: string,
): Promise<EchoEntity | undefined> {
  const response = await request.get(`/api/devices/${deviceId}/entities`);
  expect(response.status(), await response.text()).toBe(200);
  const document = (await response.json()) as EchoEntitiesDocument;
  return document.entities.find((entity) => entity.objectId === objectId);
}

test.describe('Echo controls (R3/R4)', () => {
  test.beforeEach(async ({ request }) => {
    await cleanSetupState(request);
  });
  test.afterEach(async ({ request }) => {
    await cleanSetupState(request);
  });

  test('writes switches, numbers, light, media player and buttons', async ({ page, request }) => {
    const device = await createDevice(request, {
      name: 'Study controls',
      port: FAKE_ECHO_PORTS.one,
      kind: 'test',
    });
    await page.goto(`/echos/${device.id}?tab=settings`);
    const sound = page.getByRole('region', { name: 'Sound and media' });
    const lights = page.getByRole('region', { name: 'Lights' });

    // Switch: the control shows the reported state.
    const mute = sound.getByRole('switch', { name: 'Mute', exact: true });
    await expect(mute).not.toBeChecked({ timeout: 15_000 });
    await mute.click();
    await expect(mute).toBeChecked();
    await expect
      .poll(async () => {
        const entity = await reported(request, device.id, 'mute');
        return entity?.type === 'switch' ? entity.state : null;
      })
      .toBe(true);

    // Number: the Echo's min/max/step, committed from the field.
    const bass = page.locator('[data-entity="equalizer_bass"] input[aria-label="Equalizer bass value"]');
    await bass.fill('3');
    await bass.press('Enter');
    await expect
      .poll(async () => {
        const entity = await reported(request, device.id, 'equalizer_bass');
        return entity?.type === 'number' ? entity.state : null;
      })
      .toBe(3);

    // Light: brightness and RGB colour both reach the Echo.
    const brightness = lights.locator(
      '[data-entity="light_ring"] input[aria-label="Light ring brightness value"]',
    );
    await brightness.fill('30');
    await brightness.press('Enter');
    await expect
      .poll(async () => {
        const entity = await reported(request, device.id, 'light_ring');
        return entity?.type === 'light' && entity.state ? Math.round(entity.state.brightness * 100) : null;
      })
      .toBe(30);

    const colour = lights.locator('[data-entity="light_ring"] input[aria-label="Light ring colour"]');
    await colour.evaluate((element, value) => {
      const input = element as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, '#ff0000');
    await expect
      .poll(async () => {
        const entity = await reported(request, device.id, 'light_ring');
        return entity?.type === 'light' && entity.state ? Math.round(entity.state.red * 255) : null;
      })
      .toBe(255);

    // Media player: play a URL, stop it, then mute through the Echo's mute switch.
    const media = sound.locator('[data-entity="media_player"]');
    await media.getByLabel('Media Player URL').fill('http://127.0.0.1:9/audio.wav');
    await media.getByRole('button', { name: 'Play' }).click();
    await expect
      .poll(async () => {
        const entity = await reported(request, device.id, 'media_player');
        return entity?.type === 'media_player' ? entity.state?.state : null;
      })
      .toBe(2);

    await media.getByRole('button', { name: 'Stop' }).click();
    await expect
      .poll(async () => {
        const entity = await reported(request, device.id, 'media_player');
        return entity?.type === 'media_player' ? entity.state?.state : null;
      })
      .toBe(1);

    // The mute switch is on from the first step: the media card offers Unmute.
    await media.getByRole('button', { name: 'Unmute' }).click();
    await expect(mute).not.toBeChecked();
    await expect(media.getByRole('button', { name: 'Mute' })).toBeVisible();

    // Button: one click, recorded by the simulated Echo.
    await page.locator('[data-entity="identify"]').getByRole('button', { name: 'Identify' }).click();
    await expect
      .poll(async () => {
        const response = await request.get(control('/echo/1/buttons'));
        if (response.status() !== 200) return null;
        const body = (await response.json()) as { presses: number[] };
        return body.presses.includes(40);
      })
      .toBe(true);
  });
});
