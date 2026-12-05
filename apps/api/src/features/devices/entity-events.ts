import type { EchoEventRecord } from '@cortecho/shared';

/** How many events one Echo keeps; a short log for the page, not a history. */
const MAX_EVENTS = 50;

/**
 * R9: the Echo's event entities (button, wake word, sound, Drop In result) as
 * they arrive, newest first. Memory only: the events are live observations, and
 * a restart must not pretend to know the past.
 */
export class EchoEventLog {
  private readonly entries: EchoEventRecord[] = [];

  record(event: Omit<EchoEventRecord, 'at'> & { at?: string }): void {
    this.entries.unshift({
      ...event,
      at: event.at ?? new Date().toISOString(),
    });
    if (this.entries.length > MAX_EVENTS) this.entries.length = MAX_EVENTS;
  }

  list(): EchoEventRecord[] {
    return [...this.entries];
  }

  clear(): void {
    this.entries.length = 0;
  }
}
