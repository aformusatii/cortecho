import { describe, expect, it } from 'vitest';
import { TagScanStore } from './home-assistant-tags.ts';

describe('R10 tag scan store', () => {
  it('answers tag entities with a strictly increasing scan time', () => {
    const tags = new TagScanStore();
    expect(tags.stateForEntity('tag.hassmic_abc')).toBeNull();

    const first = tags.record('hassmic_abc');
    expect(tags.stateForEntity('tag.hassmic_abc')).toBe(first);

    // Two scans in the same millisecond must still produce a change: the other
    // Echo only attests when the state it reads differs.
    const second = tags.record('hassmic_abc');
    expect(second).not.toBe(first);
    expect(Date.parse(second)).toBeGreaterThan(Date.parse(first));
  });

  it('ignores other entities and clears on demand', () => {
    const tags = new TagScanStore();
    tags.record('hassmic_abc');
    expect(tags.stateForEntity('sensor.kitchen')).toBeNull();
    expect(tags.stateForEntity('tag.hassmic_unknown')).toBeNull();
    tags.clear();
    expect(tags.stateForEntity('tag.hassmic_abc')).toBeNull();
  });

  it('keeps the store bounded', () => {
    const tags = new TagScanStore();
    for (let i = 0; i < 200; i++) tags.record(`hassmic_${i}`);
    expect(tags.stateForEntity('tag.hassmic_0')).toBeNull();
    expect(tags.stateForEntity('tag.hassmic_199')).not.toBeNull();
  });
});
