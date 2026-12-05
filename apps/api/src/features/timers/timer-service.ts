import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { type EchoTimer, TIMER_LIMITS, type TimerCommand, type TimerStart } from '@cortecho/shared';
import { AppError } from '../../lib/errors.ts';

export type TimerServiceEventType = 'started' | 'updated' | 'cancelled' | 'finished';

export type TimerServiceEvent = {
  deviceId: number;
  type: TimerServiceEventType;
  timer: EchoTimer;
};

type TimerRecord = {
  deviceId: number;
  id: string;
  name: string;
  /** The length it was created with; never changes. */
  createdSeconds: number;
  /** Longest it has ever had left; raised by added time, never lowered. */
  totalSeconds: number;
  /** Epoch ms it ends at while active. */
  endsAt: number | null;
  /** Milliseconds left while paused. */
  remainingMs: number;
  active: boolean;
  timeout: NodeJS.Timeout | null;
};

/**
 * R8: Cortecho's Assist timers, like Home Assistant's intent timers: several
 * named timers per Echo, in memory only, so a restart loses them (documented).
 * This class knows no ESPHome details; it emits a public EchoTimer change and
 * the DeviceManager forwards it to the Echo that owns the timer. Home
 * Assistant's semantics are kept: `createdSeconds` never changes,
 * `totalSeconds` only grows with added time, and the remaining time is the
 * ceiling of what is left.
 */
export class TimerService extends EventEmitter<{ event: [TimerServiceEvent] }> {
  private readonly byDevice = new Map<number, Map<string, TimerRecord>>();
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly maxTimers: number;

  constructor(
    options: {
      /** Tests use vi fake timers; this hook is for a deterministic clock. */
      now?: () => number;
      newId?: () => string;
      maxTimers?: number;
    } = {},
  ) {
    super();
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? randomUUID;
    this.maxTimers = options.maxTimers ?? TIMER_LIMITS.maxTimers;
  }

  start(deviceId: number, input: TimerStart): EchoTimer {
    const seconds = Math.round(input.seconds);
    if (!Number.isFinite(seconds) || seconds < TIMER_LIMITS.minSeconds || seconds > TIMER_LIMITS.maxSeconds) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `Choose a timer between ${TIMER_LIMITS.minSeconds} second and ${TIMER_LIMITS.maxSeconds / 3600} hours.`,
      );
    }
    const timers = this.map(deviceId);
    if (timers.size >= this.maxTimers) {
      throw new AppError(
        409,
        'CONFLICT',
        `This Echo already has ${this.maxTimers} timers; cancel one first.`,
      );
    }
    const now = this.now();
    const record: TimerRecord = {
      deviceId,
      id: this.newId(),
      name: (input.name ?? '').trim().slice(0, TIMER_LIMITS.maxName),
      createdSeconds: seconds,
      totalSeconds: seconds,
      endsAt: now + seconds * 1000,
      remainingMs: seconds * 1000,
      active: true,
      timeout: null,
    };
    timers.set(record.id, record);
    this.schedule(record);
    this.emitEvent(record, 'started');
    return this.view(record);
  }

  /** One owner's change. Returns the timer, or null after a cancel. */
  command(deviceId: number, timerId: string, command: TimerCommand): EchoTimer | null {
    const record = this.map(deviceId).get(timerId);
    if (!record) throw new AppError(404, 'NOT_FOUND', 'That timer is no longer running.');

    switch (command.action) {
      case 'cancel': {
        this.clear(record);
        this.map(deviceId).delete(timerId);
        this.emitEvent(record, 'cancelled');
        return null;
      }
      case 'pause': {
        if (!record.active) return this.view(record);
        record.remainingMs = Math.max(0, (record.endsAt ?? this.now()) - this.now());
        record.endsAt = null;
        record.active = false;
        this.clear(record);
        this.emitEvent(record, 'updated');
        return this.view(record);
      }
      case 'resume': {
        if (record.active) return this.view(record);
        record.endsAt = this.now() + record.remainingMs;
        record.active = true;
        this.schedule(record);
        this.emitEvent(record, 'updated');
        return this.view(record);
      }
      case 'add_time':
      case 'remove_time': {
        if (command.seconds === undefined) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Say how many seconds to add or remove.');
        }
        const deltaMs = command.seconds * 1000 * (command.action === 'add_time' ? 1 : -1);
        const leftMs = record.active
          ? Math.max(0, (record.endsAt ?? this.now()) - this.now())
          : record.remainingMs;
        const nextMs = leftMs + deltaMs;
        if (nextMs <= 0) {
          this.finish(record);
          return null;
        }
        if (Math.ceil(nextMs / 1000) > TIMER_LIMITS.maxSeconds) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            `A timer can be at most ${TIMER_LIMITS.maxSeconds / 3600} hours.`,
          );
        }
        record.remainingMs = nextMs;
        record.totalSeconds = Math.max(record.totalSeconds, Math.ceil(nextMs / 1000));
        if (record.active) {
          record.endsAt = this.now() + nextMs;
          this.schedule(record);
        }
        this.emitEvent(record, 'updated');
        return this.view(record);
      }
    }
  }

  list(deviceId: number): EchoTimer[] {
    return [...this.map(deviceId).values()].map((record) => this.view(record));
  }

  has(deviceId: number, timerId: string): boolean {
    return this.map(deviceId).has(timerId);
  }

  /** A deleted or disabled Echo must not ring later. */
  removeDevice(deviceId: number): void {
    const timers = this.byDevice.get(deviceId);
    if (!timers) return;
    for (const record of timers.values()) this.clear(record);
    this.byDevice.delete(deviceId);
  }

  // -------------------------------------------------------------------------

  private map(deviceId: number): Map<string, TimerRecord> {
    let timers = this.byDevice.get(deviceId);
    if (!timers) {
      timers = new Map();
      this.byDevice.set(deviceId, timers);
    }
    return timers;
  }

  private schedule(record: TimerRecord): void {
    this.clear(record);
    if (!record.active || record.endsAt === null) return;
    const delay = Math.max(0, record.endsAt - this.now());
    record.timeout = setTimeout(() => this.finish(record), delay);
    record.timeout.unref();
  }

  private clear(record: TimerRecord): void {
    if (record.timeout) clearTimeout(record.timeout);
    record.timeout = null;
  }

  /** The timer expired (or removing time took it to zero). */
  private finish(record: TimerRecord): void {
    const timers = this.map(record.deviceId);
    if (!timers.has(record.id)) return;
    this.clear(record);
    timers.delete(record.id);
    this.emitEvent(record, 'finished');
  }

  /** The public shape; cancelled/finished carry no time left, as Home Assistant sends. */
  private view(record: TimerRecord): EchoTimer {
    return {
      id: record.id,
      name: record.name,
      createdSeconds: record.createdSeconds,
      totalSeconds: record.totalSeconds,
      remainingSeconds: this.remaining(record),
      active: record.active,
    };
  }

  private remaining(record: TimerRecord): number {
    const ms = record.active ? Math.max(0, (record.endsAt ?? this.now()) - this.now()) : record.remainingMs;
    return Math.ceil(ms / 1000);
  }

  private emitEvent(record: TimerRecord, type: TimerServiceEventType): void {
    // hassmic/Home Assistant send no time left for a cancelled or finished
    // timer; keeping that shape means the wire mapping stays trivial.
    const done = type === 'cancelled' || type === 'finished';
    this.emit('event', {
      deviceId: record.deviceId,
      type,
      timer: {
        ...this.view(record),
        ...(done ? { remainingSeconds: 0, active: false } : {}),
      },
    });
  }
}
