import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../../lib/errors.ts';
import { TimerService, type TimerServiceEvent } from './timer-service.ts';

let service: TimerService;
let events: TimerServiceEvent[];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-05T12:00:00Z'));
  service = new TimerService();
  events = [];
  service.on('event', (event) => events.push(event));
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

function started(name = ''): string {
  return service.start(1, { seconds: 300, ...(name ? { name } : {}) }).id;
}

describe('TimerService', () => {
  it('starts a timer and counts down with the clock', () => {
    const timer = service.start(1, { seconds: 300, name: 'pasta' });
    expect(timer).toMatchObject({
      name: 'pasta',
      createdSeconds: 300,
      totalSeconds: 300,
      remainingSeconds: 300,
      active: true,
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ deviceId: 1, type: 'started', timer: { name: 'pasta' } });
    expect(service.list(1)).toHaveLength(1);

    vi.advanceTimersByTime(61_000);
    expect(service.list(1)[0]?.remainingSeconds).toBe(239);
  });

  it('pauses, keeps the remaining time frozen, then resumes and finishes', () => {
    const id = started('tea');
    vi.advanceTimersByTime(10_000);
    service.command(1, id, { action: 'pause' });
    expect(events.at(-1)?.type).toBe('updated');
    expect(service.list(1)[0]).toMatchObject({ active: false, remainingSeconds: 290 });

    vi.advanceTimersByTime(60_000);
    expect(service.list(1)[0]?.remainingSeconds).toBe(290);

    // Pausing twice is a no-op, not a second event.
    service.command(1, id, { action: 'pause' });
    expect(events.filter((event) => event.type === 'updated')).toHaveLength(1);

    service.command(1, id, { action: 'resume' });
    expect(events.at(-1)?.type).toBe('updated');
    expect(service.list(1)[0]).toMatchObject({ active: true, remainingSeconds: 290 });

    vi.advanceTimersByTime(289_000);
    expect(service.list(1)).toHaveLength(1);
    vi.advanceTimersByTime(1_000);
    expect(service.list(1)).toHaveLength(0);
    expect(events.at(-1)).toMatchObject({
      type: 'finished',
      timer: { remainingSeconds: 0, active: false, name: 'tea' },
    });
  });

  it('adds and removes time like Home Assistant: total only grows', () => {
    const id = service.start(1, { seconds: 120, name: 'soup' }).id;
    vi.advanceTimersByTime(30_000);
    service.command(1, id, { action: 'add_time', seconds: 60 });
    expect(service.list(1)[0]).toMatchObject({ remainingSeconds: 150, totalSeconds: 150 });

    service.command(1, id, { action: 'remove_time', seconds: 60 });
    expect(service.list(1)[0]).toMatchObject({ remainingSeconds: 90, totalSeconds: 150 });
    expect(events.at(-1)?.type).toBe('updated');
  });

  it('finishes when removing more time than is left, even while paused', () => {
    const id = started('rice');
    service.command(1, id, { action: 'pause' });
    service.command(1, id, { action: 'remove_time', seconds: 400 });
    expect(service.list(1)).toHaveLength(0);
    expect(events.at(-1)?.type).toBe('finished');
  });

  it('cancels a timer and never fires it later', () => {
    const id = started('eggs');
    expect(service.command(1, id, { action: 'cancel' })).toBeNull();
    expect(events.at(-1)).toMatchObject({
      type: 'cancelled',
      timer: { remainingSeconds: 0, active: false },
    });
    vi.advanceTimersByTime(600_000);
    expect(events.filter((event) => event.type === 'finished')).toHaveLength(0);
    expect(service.list(1)).toHaveLength(0);
  });

  it('keeps several named timers and refuses a ninth', () => {
    for (let index = 0; index < 8; index += 1) service.start(1, { seconds: 60, name: `timer ${index}` });
    expect(service.list(1)).toHaveLength(8);
    expect(() => service.start(1, { seconds: 60, name: 'one too many' })).toThrow(AppError);
    const id = service.list(1)[0]?.id as string;
    service.command(1, id, { action: 'cancel' });
    expect(service.start(1, { seconds: 60, name: 'again' }).name).toBe('again');
  });

  it('reports an unknown timer as 404', () => {
    try {
      service.command(1, 'missing', { action: 'cancel' });
      throw new Error('expected a 404');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe('NOT_FOUND');
    }
  });

  it('refuses add/remove without seconds', () => {
    const id = started();
    expect(() => service.command(1, id, { action: 'add_time' })).toThrow(AppError);
  });

  it('forgets a device and stops its timers', () => {
    service.start(7, { seconds: 10, name: 'gone' });
    expect(service.list(7)).toHaveLength(1);
    service.removeDevice(7);
    expect(service.list(7)).toHaveLength(0);
    vi.advanceTimersByTime(60_000);
    expect(events.filter((event) => event.type === 'finished')).toHaveLength(0);
  });

  it('trims and caps a name, and keeps the created length', () => {
    const timer = service.start(1, { seconds: 120, name: `  ${'x'.repeat(80)}  ` });
    expect(timer.name).toHaveLength(60);
    expect(timer.createdSeconds).toBe(120);
    service.command(1, timer.id, { action: 'add_time', seconds: 600 });
    expect(service.list(1)[0]).toMatchObject({ createdSeconds: 120, totalSeconds: 720 });
  });
});
