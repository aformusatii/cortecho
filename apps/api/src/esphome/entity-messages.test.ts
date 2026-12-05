import { describe, expect, it } from 'vitest';
import {
  decodeEntityCommand,
  decodeEntityListMessage,
  decodeEntityStateMessage,
  type EntityCommand,
  encodeEntityCommand,
  encodeEntityListMessage,
  encodeEntityStateMessage,
} from './entity-messages.ts';
import { ALL_FAKE_ENTITY_FEATURES, FakeEntities } from './fake-echo-entities.ts';
import { MSG } from './messages.ts';

describe('entity list round trips', () => {
  const entities = new FakeEntities({ features: ALL_FAKE_ENTITY_FEATURES }).list();

  for (const entity of entities) {
    it(`${entity.type} ${entity.objectId}`, () => {
      const message = encodeEntityListMessage(entity);
      const decoded = decodeEntityListMessage(message.type, message.payload);
      expect(decoded).toMatchObject({
        type: entity.type,
        key: entity.key,
        objectId: entity.objectId,
        name: entity.name,
        entityCategory: entity.entityCategory,
      });
      if (entity.type === 'number') {
        expect(decoded).toMatchObject({ min: entity.min, max: entity.max, step: entity.step });
      }
      if (entity.type === 'select') expect(decoded).toMatchObject({ options: entity.options });
      if (entity.type === 'event') expect(decoded).toMatchObject({ eventTypes: entity.eventTypes });
      if (entity.type === 'service') expect(decoded).toMatchObject({ args: entity.args });
      if (entity.type === 'light') {
        expect(decoded).toMatchObject({ colorModes: entity.colorModes, effects: entity.effects });
      }
    });
  }

  it('ignores an entity type the app does not model', () => {
    expect(decodeEntityListMessage(13, Buffer.alloc(0))).toBeNull();
  });
});

describe('entity state round trips', () => {
  it('decodes every state hassmic sends', () => {
    const entities = new FakeEntities({ features: ALL_FAKE_ENTITY_FEATURES }).list();
    for (const entity of entities) {
      const message = encodeEntityStateMessage(entity);
      if (!message) {
        expect(['button', 'service', 'event']).toContain(entity.type);
        continue;
      }
      const decoded = decodeEntityStateMessage(message.type, message.payload);
      expect(decoded?.key).toBe(entity.key);
      expect(decoded?.type).toBe(entity.type);
    }
  });

  it('maps missing_state to null', () => {
    const entity = new FakeEntities().findByObjectId('next_timer_length');
    if (entity?.type !== 'sensor') throw new Error('sensor missing');
    const message = encodeEntityStateMessage({ ...entity, state: null });
    if (!message) throw new Error('expected a state message');
    expect(decodeEntityStateMessage(message.type, message.payload)).toMatchObject({
      type: 'sensor',
      state: null,
    });
  });
});

describe('entity commands round trips', () => {
  const commands: EntityCommand[] = [
    { type: 'switch', key: 5, state: false },
    { type: 'number', key: 53, value: 42 },
    { type: 'select', key: 52, option: 'Solid' },
    { type: 'button', key: 40 },
    {
      type: 'light',
      key: 52,
      state: true,
      brightness: 0.5,
      rgb: { r: 1, g: 0.25, b: 0.5 },
      effect: 'Rainbow',
      colorBrightness: 0.5,
      colorMode: 35,
    },
    { type: 'media_player', key: 1, command: 'mute' },
    { type: 'media_player', key: 1, volume: 0.5 },
    { type: 'media_player', key: 1, mediaUrl: 'http://x/a.wav', announcement: true },
    { type: 'update', key: 36, action: 'check' },
    { type: 'update', key: 36, action: 'install' },
    {
      type: 'service',
      key: 44,
      args: [
        { kind: 'string', value: 'Kitchen' },
        { kind: 'string_array', values: ['#ff0000', ''] },
        { kind: 'bool', value: true },
        { kind: 'int', value: -3 },
        { kind: 'float', value: 1.5 },
      ],
    },
  ];

  for (const command of commands) {
    it(`${command.type} ${JSON.stringify(command).slice(0, 40)}`, () => {
      const message = encodeEntityCommand(command);
      expect(decodeEntityCommand(message.type, message.payload)).toEqual(command);
    });
  }

  it('matches the ESPHome message ids', () => {
    expect(encodeEntityCommand({ type: 'switch', key: 5, state: false }).type).toBe(MSG.SWITCH_COMMAND);
    expect(encodeEntityCommand({ type: 'service', key: 44, args: [] }).type).toBe(MSG.EXECUTE_SERVICE);
  });
});

describe('the Echo half ignores what hassmic ignores', () => {
  it('does not act on the media player mute/unmute command', () => {
    const entities = new FakeEntities();
    const media = entities.findByObjectId('media_player');
    if (media?.type !== 'media_player') throw new Error('media player missing');
    expect(media.state?.muted).toBe(false);
    // on_mp_command: volume, stop and a media URL; mute/unmute are the mute
    // switch, so the reported state (what the client sees) never changes.
    entities.applyCommand({ type: 'media_player', key: media.key, command: 'mute' });
    expect(media.state?.muted).toBe(false);
    entities.applyCommand({ type: 'media_player', key: media.key, command: 'unmute' });
    expect(media.state?.muted).toBe(false);
  });
});

describe('R11 encrypted message size', () => {
  it('keeps a full 24-LED service call far below the 8 KiB hassmic limit', () => {
    const message = encodeEntityCommand({
      type: 'service',
      key: 60,
      args: [
        {
          kind: 'string_array',
          values: Array.from({ length: 24 }, (_, index) => `#${index.toString(16).padStart(2, '0')}a5f3`),
        },
      ],
    });
    expect(message.type).toBe(MSG.EXECUTE_SERVICE);
    expect(message.payload.length).toBeLessThan(8 * 1024);
  });
});
