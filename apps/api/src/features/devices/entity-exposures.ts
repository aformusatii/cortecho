import type { EchoEntityCategory, EchoEntityType } from '@cortecho/shared';
import { eq } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import { entityExposures } from '../../db/schema.ts';

/** The shape the store needs from an entity (or a wake-word select). */
export type Exposable = {
  objectId: string;
  type: EchoEntityType;
  secret: boolean;
  entityCategory?: EchoEntityCategory;
};

/**
 * D3: Home Assistant's defaults — the light, switches and the media player,
 * but never an entity the Echo marks config or diagnostic (Home Assistant's
 * Expose list skips those: exposed_entities.py `entity_category is not None`).
 */
const EXPOSED_BY_DEFAULT: ReadonlySet<EchoEntityType> = new Set(['light', 'switch', 'media_player']);

export function createEntityExposuresRepository(db: Db) {
  return {
    list() {
      return db.select().from(entityExposures).all();
    },

    set(deviceId: number, objectId: string, exposed: boolean): void {
      const now = new Date().toISOString();
      db.insert(entityExposures)
        .values({ deviceId, objectId, exposed, updatedAt: now })
        .onConflictDoUpdate({
          target: [entityExposures.deviceId, entityExposures.objectId],
          set: { exposed, updatedAt: now },
        })
        .run();
    },

    removeDevice(deviceId: number): void {
      db.delete(entityExposures).where(eq(entityExposures.deviceId, deviceId)).run();
    },
  };
}

export type EntityExposuresRepository = ReturnType<typeof createEntityExposuresRepository>;

/**
 * R7: the owner's Expose list, read from memory on every turn (a tool snapshot
 * must not wait for SQLite) and written through to the row on a change.
 */
export class EntityExposureStore {
  private readonly repository: EntityExposuresRepository;
  /** deviceId -> objectId -> explicit owner choice; absent = the default. */
  private readonly byDevice = new Map<number, Map<string, boolean>>();

  constructor(repository: EntityExposuresRepository) {
    this.repository = repository;
    for (const row of repository.list()) {
      let choices = this.byDevice.get(row.deviceId);
      if (!choices) {
        choices = new Map();
        this.byDevice.set(row.deviceId, choices);
      }
      choices.set(row.objectId, row.exposed);
    }
  }

  /** True only for an entity the owner may expose at all (secrets never). */
  isExposed(deviceId: number, entity: Exposable): boolean {
    if (entity.secret) return false;
    if (this.byDevice.get(deviceId)?.has(entity.objectId)) {
      // The owner's explicit choice wins, including one for a config entity.
      return this.isExposedObject(deviceId, entity.objectId, false);
    }
    if (entity.entityCategory === 'config' || entity.entityCategory === 'diagnostic') return false;
    return EXPOSED_BY_DEFAULT.has(entity.type);
  }

  isExposedObject(deviceId: number, objectId: string, fallback: boolean): boolean {
    return this.byDevice.get(deviceId)?.get(objectId) ?? fallback;
  }

  set(deviceId: number, objectId: string, exposed: boolean): void {
    this.repository.set(deviceId, objectId, exposed);
    let choices = this.byDevice.get(deviceId);
    if (!choices) {
      choices = new Map();
      this.byDevice.set(deviceId, choices);
    }
    choices.set(objectId, exposed);
  }

  /** A deleted Echo must not leave its exposure cache behind. */
  removeDevice(deviceId: number): void {
    this.repository.removeDevice(deviceId);
    this.byDevice.delete(deviceId);
  }
}
