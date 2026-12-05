import { describe, expect, it } from 'vitest';
import { entityDisplayName } from './device.schema.ts';

describe('entityDisplayName', () => {
  it('keeps the name an entity reports', () => {
    expect(entityDisplayName({ objectId: 'do_not_disturb', name: 'Do not disturb' })).toBe('Do not disturb');
    expect(entityDisplayName({ objectId: 'light_ring', name: 'Light ring' })).toBe('Light ring');
  });

  it('labels the services, which carry only their object id as a name', () => {
    expect(entityDisplayName({ objectId: 'light_ring_leds', name: 'light_ring_leds' })).toBe(
      'Light ring LEDs',
    );
    expect(entityDisplayName({ objectId: 'drop_in', name: 'drop_in' })).toBe('Drop In');
    expect(entityDisplayName({ objectId: 'arbitration_key', name: 'arbitration_key' })).toBe(
      'Arbitration key',
    );
  });

  it('humanises any other name-less object id', () => {
    expect(entityDisplayName({ objectId: 'some_thing', name: 'some_thing' })).toBe('Some thing');
    expect(entityDisplayName({ objectId: 'some-thing', name: '' })).toBe('Some thing');
    expect(entityDisplayName({ objectId: 'identify', name: 'identify' })).toBe('Identify');
  });
});
