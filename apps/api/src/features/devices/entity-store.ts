import type { EchoEntity } from '@cortecho/shared';
import type { EntityStateUpdate } from '../../esphome/entity-messages.ts';

/** The one secret hassmic lists. Its state is never returned until explicitly revealed. */
export const SECRET_ENTITY_OBJECTS: ReadonlySet<string> = new Set(['sendspin_pairing_token']);

/**
 * One Echo's entity list and latest states, from the link only. It lives in
 * the DeviceManager runtime: never in SQLite, never in a turn's prompt.
 * Key order is the Echo's list order; the UI groups it.
 */
export class EntityStore {
  private readonly entities = new Map<number, EchoEntity>();
  private isListed = false;
  private changedAt: string | null = null;

  reset(): void {
    this.entities.clear();
    this.isListed = false;
    this.changedAt = null;
  }

  upsert(entity: EchoEntity): void {
    this.entities.set(entity.key, {
      ...entity,
      secret: SECRET_ENTITY_OBJECTS.has(entity.objectId),
    });
    this.changedAt = new Date().toISOString();
  }

  setState(update: EntityStateUpdate): void {
    const entity = this.entities.get(update.key);
    if (!entity || entity.type !== update.type) return;
    switch (update.type) {
      case 'binary_sensor':
        entity.state = update.state;
        break;
      case 'sensor':
        entity.state = update.state;
        break;
      case 'text_sensor':
        entity.state = update.state;
        break;
      case 'switch':
        entity.state = update.state;
        break;
      case 'number':
        entity.state = update.state;
        break;
      case 'select':
        entity.state = update.state;
        break;
      case 'light':
        entity.state = update.state;
        break;
      case 'media_player':
        entity.state = update.state;
        break;
      case 'update':
        entity.state = update.state;
        break;
      case 'event':
        entity.state = update.state;
        break;
    }
    this.changedAt = new Date().toISOString();
  }

  markListed(): void {
    this.isListed = true;
    this.changedAt = new Date().toISOString();
  }

  list(): EchoEntity[] {
    return [...this.entities.values()];
  }

  /** What GET /entities returns: secrets carry no state, only `secret: true`. */
  publicList(): EchoEntity[] {
    return this.list().map((entity) => (entity.secret ? ({ ...entity, state: null } as EchoEntity) : entity));
  }

  get(key: number): EchoEntity | null {
    return this.entities.get(key) ?? null;
  }

  findByObjectId(objectId: string): EchoEntity | null {
    for (const entity of this.entities.values()) {
      if (entity.objectId === objectId) return entity;
    }
    return null;
  }

  get listed(): boolean {
    return this.isListed;
  }

  get updatedAt(): string | null {
    return this.changedAt;
  }
}
