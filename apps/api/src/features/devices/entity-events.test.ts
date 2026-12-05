import { describe, expect, it } from 'vitest';
import { EchoEventLog } from './entity-events.ts';

describe('R9 Echo event log', () => {
  it('keeps events newest first with a receipt time', () => {
    const log = new EchoEventLog();
    log.record({ key: 1, objectId: 'button', name: 'Button', eventType: 'single' });
    log.record({ key: 2, objectId: 'sound', name: 'Sound', eventType: 'dog' });
    const events = log.list();
    expect(events.map((event) => event.eventType)).toEqual(['dog', 'single']);
    for (const event of events) expect(Number.isNaN(Date.parse(event.at))).toBe(false);
  });

  it('is bounded and repeatable events are kept', () => {
    const log = new EchoEventLog();
    for (let i = 0; i < 60; i++) {
      log.record({ key: 1, objectId: 'button', name: 'Button', eventType: 'single' });
    }
    expect(log.list()).toHaveLength(50);
    log.clear();
    expect(log.list()).toEqual([]);
  });
});
