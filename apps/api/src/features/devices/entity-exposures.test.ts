import { describe, expect, it } from 'vitest';
import { createTestRuntime } from '../../test-support.ts';
import { createEntityExposuresRepository, EntityExposureStore } from './entity-exposures.ts';

describe('EntityExposureStore', () => {
  it('applies the D3 defaults, persists an override and clears it with the device', () => {
    const ctx = createTestRuntime();
    const device = ctx.repository.create({
      name: 'Kitchen',
      kind: 'echo',
      host: '127.0.0.1',
      port: 26053,
      apiKey: null,
      enabled: false,
      prompt: '',
    });
    const repository = createEntityExposuresRepository(ctx.db);
    const store = new EntityExposureStore(repository);

    expect(store.isExposed(device.id, { objectId: 'do_not_disturb', type: 'switch', secret: false })).toBe(
      true,
    );
    expect(store.isExposed(device.id, { objectId: 'light_ring', type: 'light', secret: false })).toBe(true);
    expect(
      store.isExposed(device.id, { objectId: 'media_player', type: 'media_player', secret: false }),
    ).toBe(true);
    // A config or diagnostic entity is off by default, even a switch (Home
    // Assistant's Expose list skips those), unless the owner says otherwise.
    expect(
      store.isExposed(device.id, {
        objectId: 'wake_sound',
        type: 'switch',
        secret: false,
        entityCategory: 'config',
      }),
    ).toBe(false);
    expect(
      store.isExposed(device.id, {
        objectId: 'timer_ringing',
        type: 'binary_sensor',
        secret: false,
        entityCategory: 'diagnostic',
      }),
    ).toBe(false);
    expect(store.isExposed(device.id, { objectId: 'equalizer_bass', type: 'number', secret: false })).toBe(
      false,
    );
    expect(store.isExposed(device.id, { objectId: 'illuminance', type: 'sensor', secret: false })).toBe(
      false,
    );
    expect(
      store.isExposed(device.id, { objectId: 'sendspin_pairing_token', type: 'text_sensor', secret: true }),
    ).toBe(false);

    store.set(device.id, 'equalizer_bass', true);
    const reloaded = new EntityExposureStore(createEntityExposuresRepository(ctx.db));
    expect(reloaded.isExposedObject(device.id, 'equalizer_bass', false)).toBe(true);

    // The owner may still expose a config entity explicitly.
    store.set(device.id, 'wake_sound', true);
    expect(
      store.isExposed(device.id, {
        objectId: 'wake_sound',
        type: 'switch',
        secret: false,
        entityCategory: 'config',
      }),
    ).toBe(true);

    store.removeDevice(device.id);
    expect(
      new EntityExposureStore(createEntityExposuresRepository(ctx.db)).isExposedObject(
        device.id,
        'equalizer_bass',
        false,
      ),
    ).toBe(false);
    ctx.sqlite.close();
  });
});
