import { describe, expect, it } from 'vitest';
import {
  decodeEntityListMessage,
  decodeEntityStateMessage,
  encodeEntityListMessage,
  encodeEntityStateMessage,
} from '../../esphome/entity-messages.ts';
import {
  ALL_FAKE_ENTITY_FEATURES,
  FakeEntities,
  type FakeEntityFeatures,
} from '../../esphome/fake-echo-entities.ts';
import { EntityStore } from './entity-store.ts';

function loaded(features?: FakeEntityFeatures): EntityStore {
  const store = new EntityStore();
  for (const entity of new FakeEntities({ features }).list()) {
    const message = encodeEntityListMessage(entity);
    const decoded = decodeEntityListMessage(message.type, message.payload);
    if (decoded) store.upsert(decoded);
    const state = encodeEntityStateMessage(entity);
    if (state) {
      const update = decodeEntityStateMessage(state.type, state.payload);
      if (update) store.setState(update);
    }
  }
  store.markListed();
  return store;
}

describe('EntityStore', () => {
  it('keeps the Echo order and duplicate object ids by key', () => {
    const store = loaded(ALL_FAKE_ENTITY_FEATURES);
    expect(store.listed).toBe(true);
    expect(store.list().length).toBeGreaterThan(40);
    const dropIn = store.list().filter((entity) => entity.objectId === 'drop_in');
    expect(dropIn).toHaveLength(2);
    expect(new Set(dropIn.map((entity) => entity.key)).size).toBe(2);
  });

  it('defaults to the real Echos\u2019 list, without the feature-gated entities', () => {
    const store = loaded();
    expect(store.list().length).toBe(35);
    for (const objectId of ['sound', 'wake_word', 'last_heard', 'illuminance', 'assistant_volume']) {
      expect(store.findByObjectId(objectId)).toBeNull();
    }
  });

  it('masks the pairing token only in publicList', () => {
    const store = loaded();
    const token = store.findByObjectId('sendspin_pairing_token');
    expect(token).toMatchObject({ secret: true, type: 'text_sensor', state: 'fake-pairing-token-123' });
    const publicToken = store.publicList().find((entity) => entity.objectId === 'sendspin_pairing_token');
    expect(publicToken).toMatchObject({ secret: true, state: null });
    expect(JSON.stringify(store.publicList())).not.toContain('fake-pairing-token-123');
  });

  it('applies states only to the matching key and type, and resets', () => {
    const store = loaded();
    const mute = store.findByObjectId('mute');
    if (mute?.type !== 'switch') throw new Error('switch missing');
    store.setState({ key: mute.key, type: 'switch', state: true });
    expect(store.get(mute.key)).toMatchObject({ type: 'switch', state: true });
    // The wrong type for a key is ignored, never overwritten.
    store.setState({ key: mute.key, type: 'number', state: 3 });
    expect(store.get(mute.key)).toMatchObject({ type: 'switch', state: true });
    store.reset();
    expect(store.list()).toEqual([]);
    expect(store.listed).toBe(false);
    expect(store.updatedAt).toBeNull();
  });
});
