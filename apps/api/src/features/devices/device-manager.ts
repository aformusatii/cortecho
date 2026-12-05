import { randomBytes } from 'node:crypto';
import type {
  ApiErrorCode,
  DeviceKind,
  DeviceStatus,
  DropInResult,
  EchoEntitiesDocument,
  EchoEntity,
  EchoEntityCommand,
  EchoEventsDocument,
  EchoProbeFailure,
  EchoProbeResult,
  EchoProblem,
  EchoTimer,
  EchoTimersDocument,
  EntityExposureResult,
  RingLedsResult,
  TimerCommand,
  TimerStart,
  WakeWordDocument,
} from '@cortecho/shared';
import { canExposeEntity, canExposeObjectId, WAKE_WORD_SELECT_OBJECT_IDS } from '@cortecho/shared';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { Config } from '../../config.ts';
import { env, isProduction } from '../../env.ts';
import { probeEcho, setKeyOnUnkeyedEcho } from '../../esphome/adopt.ts';
import { EsphomeClient } from '../../esphome/client.ts';
import type { EntityCommand } from '../../esphome/entity-messages.ts';
import { normalizeMac } from '../../esphome/mac.ts';
import {
  type DeviceInfo,
  type HomeAssistantAction,
  type HomeAssistantStateRequest,
  VA_TIMER_EVENT,
  type VoiceAssistantConfiguration,
  type VoiceAssistantTimerEvent,
} from '../../esphome/messages.ts';
import { parseApiKey } from '../../esphome/noise.ts';
import { posixTimezone } from '../../esphome/timezone.ts';
import { AppError } from '../../lib/errors.ts';
import { createLogger, errorMessage } from '../../lib/logger.ts';
import type { AgentSessions } from '../../pipeline/agent-sessions.ts';
import type { ReplyAudioStore } from '../../pipeline/reply-audio.ts';
import type { VoiceServices } from '../../pipeline/services.ts';
import { VoicePipeline } from '../../pipeline/voice-pipeline.ts';
import type { ToolRegistry } from '../../tools/registry.ts';
import type { SettingsStore } from '../settings/settings-store.ts';
import type { TimerService, TimerServiceEvent } from '../timers/timer-service.ts';
import type { TurnsRepository } from '../turns/turns.repository.ts';
import { type Device, type DevicesRepository, DuplicateDeviceError } from './devices.repository.ts';
import { EchoEventLog } from './entity-events.ts';
import type { EntityExposureStore } from './entity-exposures.ts';
import { EntityStore } from './entity-store.ts';
import { TagScanStore } from './home-assistant-tags.ts';
import { checkHost, resolveHost } from './host.ts';

const log = createLogger('devices');

/** How long adoption/secure wait for the encrypted link before returning the status anyway. */
const ADOPT_LINK_TIMEOUT_MS = 10_000;

/** How long a stateful write waits for the Echo to report the requested state. */
const ENTITY_CONFIRM_TIMEOUT_MS = 4000;

/** One write waiting for the Echo's state message. */
type PendingConfirmation = {
  matches: (entity: EchoEntity) => boolean;
  resolve: (entity: EchoEntity) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

/** One Echo's live pieces. `device` is replaced on rename/prompt edits, so read it per use. */
export type DeviceRuntime = {
  device: Device;
  client: EsphomeClient;
  pipeline: VoicePipeline;
  /** The node name the Echo reported at its last connect (for "accept new device"). */
  reportedNodeName: string | null;
  /** The MAC the Echo reported at its last connect (accepted together with the node name). */
  reportedMac: string | null;
  /** The entity list and latest states from this link (never the database). */
  entities: EntityStore;
  /** R9: the Echo's event entities as they arrived (memory only, bounded). */
  events: EchoEventLog;
  /** The VoiceAssistantConfigurationResponse from this link. */
  wakeWord: VoiceAssistantConfiguration | null;
  wakeWordLoaded: boolean;
  /** Writes waiting for the Echo's state message, by entity key. */
  pending: Map<number, Set<PendingConfirmation>>;
};

export type DeviceManagerOptions = {
  repository: DevicesRepository;
  settings: SettingsStore;
  services: VoiceServices;
  turns: TurnsRepository;
  replies: ReplyAudioStore;
  sessions: AgentSessions;
  config: Pick<Config, 'reply' | 'debug'>;
  /** Plugins + connectors, snapshotted per turn. */
  tools: ToolRegistry;
  /**
   * Whether this process runs as the deployed app (Docker / NODE_ENV=production).
   * Missing = the current environment; tests inject it.
   */
  production?: boolean;
  /** How long adoption/secure wait for the encrypted link before returning the status anyway. */
  linkTimeoutMs?: number;
  /** How long a stateful entity write waits for the Echo's state (tests shorten it). */
  confirmTimeoutMs?: number;
  /** R7: the owner's per-entity Expose list, kept in memory and SQLite. */
  exposures: EntityExposureStore;
  /** R8: the in-memory Assist timers, one set per Echo. */
  timers: TimerService;
};

/** POST /api/devices/:id/accept-device without a reported name. */
export class NoReportedDeviceError extends Error {
  constructor() {
    super('This Echo has not reported a node name yet.');
    this.name = 'NoReportedDeviceError';
  }
}

/**
 * A probe, adoption or "secure now" ended without a device. The routes turn it
 * into the standard `{ error: { code, message, fields? } }` body; the codes are
 * the ones in spec §7.3/§7.4.
 */
export class DeviceSetupError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: ApiErrorCode;
  readonly fields: Record<string, string> | undefined;

  constructor(
    status: ContentfulStatusCode,
    code: ApiErrorCode,
    message: string,
    fields?: Record<string, string>,
  ) {
    super(message);
    this.name = 'DeviceSetupError';
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

export type ProbeInput = {
  host: string;
  port: number;
  /** Base64, to check a pasted key against an Echo someone else secured. */
  apiKey?: string | null;
};

export type AdoptInput = {
  host: string;
  port: number;
  name?: string;
  kind: DeviceKind;
  /** Only for an Echo that already has a key: use this one instead of SetKey. */
  apiKey?: string | null;
};

/**
 * Owns one runtime per Echo: its client and pipeline. Starting, stopping and
 * replacing is per device, so a change to one Echo never disturbs another.
 * The manager also keeps the identity checks: the node name learned at the
 * first connect, the "unexpected device" guard and duplicate node names.
 */
export class DeviceManager {
  private readonly options: DeviceManagerOptions;
  /** The rows; the routes use it for CRUD, the manager for its lifecycle. */
  readonly repository: DevicesRepository;
  private readonly runtimes = new Map<number, DeviceRuntime>();
  /** Problems the manager found itself; they win over the client's. */
  private readonly problems = new Map<number, EchoProblem>();
  /**
   * `host:port` of an adoption or "secure now" in flight. One at a time, so two
   * clicks can never open two connections to one Echo (spec §7.4).
   */
  private readonly setups = new Set<string>();
  /** R2: one wake-word write in flight per Echo (see setWakeWord). */
  private readonly wakeWordSets = new Map<number, Promise<unknown>>();
  /** R10: tag scan times, shared because one Echo asks for another Echo's tag. */
  private readonly tags = new TagScanStore();
  private started = false;

  constructor(options: DeviceManagerOptions) {
    this.options = options;
    this.repository = options.repository;
    for (const device of options.repository.list()) {
      options.settings.registerDevice(device.id, device.name, device.overrides);
      this.runtimes.set(device.id, this.createRuntime(device));
    }
    // One listener for the whole process: a timer change goes to the Echo
    // that owns it, over that Echo's one link. The service itself knows no
    // ESPHome details.
    options.timers.on('event', (event) => this.onTimerServiceEvent(event));
  }

  /** Starts every enabled device. Call once, after the routes are built. */
  async start(): Promise<void> {
    this.started = true;
    await Promise.all(
      [...this.runtimes.values()]
        .filter((runtime) => runtime.device.enabled)
        .map((runtime) => this.startRuntime(runtime)),
    );
  }

  async stopAll(): Promise<void> {
    this.started = false;
    await Promise.all([...this.runtimes.values()].map((runtime) => this.stopRuntime(runtime)));
  }

  /** Every known device, as rows (fresh overrides, key included: never send these out). */
  listDevices(): Device[] {
    return this.options.repository.list();
  }

  /** Every known device as status, in device order. */
  list(): DeviceStatus[] {
    return this.listDevices().map((device) => this.status(device));
  }

  /** The live runtime, if the device exists (enabled or not: ask works without a link). */
  runtime(deviceId: number): DeviceRuntime | null {
    return this.runtimes.get(deviceId) ?? null;
  }

  pipeline(deviceId: number): VoicePipeline | null {
    return this.runtimes.get(deviceId)?.pipeline ?? null;
  }

  /** One Echo's entities and states, secrets masked, plus the R7 exposure map. */
  entitiesDocument(deviceId: number): EchoEntitiesDocument {
    const runtime = this.runtimes.get(deviceId);
    return {
      connected: runtime?.client.isConnected ?? false,
      listed: runtime?.entities.listed ?? false,
      updatedAt: runtime?.entities.updatedAt ?? null,
      entities: runtime?.entities.publicList() ?? [],
      exposures: this.entityExposures(deviceId),
    };
  }

  /** R9: the Echo's recent event entities, newest first (memory only). */
  eventsDocument(deviceId: number): EchoEventsDocument {
    return { events: this.runtimes.get(deviceId)?.events.list() ?? [] };
  }

  /** The effective "Expose to voice" values for every control the store knows. */
  entityExposures(deviceId: number): Record<string, boolean> {
    const runtime = this.runtimes.get(deviceId);
    const entities = runtime?.entities.publicList() ?? [];
    const exposures: Record<string, boolean> = {};
    for (const entity of entities) {
      if (!canExposeObjectId(entities, entity.objectId)) continue;
      exposures[entity.objectId] = this.options.exposures.isExposed(deviceId, entity);
    }
    const wake = this.wakeWordDocument(deviceId);
    if (wake.connected && wake.loaded && wake.available.length > 0) {
      exposures[WAKE_WORD_SELECT_OBJECT_IDS.first] = this.options.exposures.isExposedObject(
        deviceId,
        WAKE_WORD_SELECT_OBJECT_IDS.first,
        false,
      );
      if (wake.maxActive > 1) {
        exposures[WAKE_WORD_SELECT_OBJECT_IDS.second] = this.options.exposures.isExposedObject(
          deviceId,
          WAKE_WORD_SELECT_OBJECT_IDS.second,
          false,
        );
      }
    }
    return exposures;
  }

  /**
   * R7: one owner's Expose switch. The object id must be a listed entity the
   * tool can handle, or one of the app-side wake-word selects; secrets and
   * service/event entities are refused.
   */
  setEntityExposure(deviceId: number, objectId: string, exposed: boolean): EntityExposureResult {
    const runtime = this.runtimes.get(deviceId);
    const matches = runtime?.entities.list().filter((entity) => entity.objectId === objectId) ?? [];
    if (matches.length > 0) {
      if (matches.some((entity) => entity.secret)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Secrets are never exposed to voice.');
      }
      if (!matches.every(canExposeEntity)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'This entity cannot be exposed to voice yet.');
      }
      this.options.exposures.set(deviceId, objectId, exposed);
      return { objectId, exposed };
    }

    const wake = this.wakeWordDocument(deviceId);
    const isWakeWord =
      wake.connected &&
      wake.loaded &&
      wake.available.length > 0 &&
      (objectId === WAKE_WORD_SELECT_OBJECT_IDS.first ||
        (wake.maxActive > 1 && objectId === WAKE_WORD_SELECT_OBJECT_IDS.second));
    if (!isWakeWord) {
      throw new AppError(404, 'NOT_FOUND', 'The Echo does not list that entity.');
    }
    this.options.exposures.set(deviceId, objectId, exposed);
    return { objectId, exposed };
  }

  /** One secret's raw state, only from the explicit reveal route. Never logged. */
  revealEntitySecret(deviceId: number, key: number): string | null {
    const entity = this.runtimes.get(deviceId)?.entities.get(key);
    if (!entity?.secret || entity.type !== 'text_sensor') return null;
    return entity.state;
  }

  /** The Echo's wake word configuration plus where its own settings page is. */
  wakeWordDocument(deviceId: number): WakeWordDocument {
    const runtime = this.runtimes.get(deviceId);
    const web = runtime?.entities.findByObjectId('web_ui_address');
    const address =
      web?.type === 'text_sensor' && typeof web.state === 'string' && /^https?:\/\//.test(web.state)
        ? web.state
        : null;
    return {
      available: runtime?.wakeWord?.available ?? [],
      active: runtime?.wakeWord?.active ?? [],
      maxActive: runtime?.wakeWord?.maxActive ?? 0,
      connected: runtime?.client.isConnected ?? false,
      loaded: runtime?.wakeWordLoaded ?? false,
      webUiAddress: address,
    };
  }

  /**
   * R10: the per-Echo "Allow the device to perform Home Assistant actions"
   * switch. It gates only what we perform for the Echo (announce, arbitration
   * key); its tag-scanned events are recorded either way. The link reads the
   * row live, so nothing reconnects.
   */
  setAllowHomeAssistantActions(deviceId: number, allow: boolean): DeviceStatus {
    const updated = this.options.repository.setAllowHomeAssistantActions(deviceId, allow);
    if (!updated) throw new AppError(404, 'NOT_FOUND', `No device #${deviceId}.`);
    const runtime = this.runtimes.get(deviceId);
    if (runtime) runtime.device = updated;
    log.info(`device ${deviceId}: Home Assistant actions ${allow ? 'allowed' : 'refused'}`);
    return this.status(updated);
  }

  /**
   * An owner's wake word choice: send the ids in order, then ask the Echo what
   * it actually reports. Empty lists are refused (hassmic ignores them).
   * Choices are serialized per Echo: two in flight would interleave 123/121
   * and both report the same (older) answer.
   */
  async setWakeWord(deviceId: number, active: string[]): Promise<WakeWordDocument> {
    const previous = this.wakeWordSets.get(deviceId) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(() => this.applyWakeWord(deviceId, active));
    this.wakeWordSets.set(deviceId, run);
    try {
      return await run;
    } finally {
      if (this.wakeWordSets.get(deviceId) === run) this.wakeWordSets.delete(deviceId);
    }
  }

  private async applyWakeWord(deviceId: number, active: string[]): Promise<WakeWordDocument> {
    const runtime = this.runtimes.get(deviceId);
    if (!runtime?.device.enabled || !runtime.client.isConnected) {
      throw new AppError(409, 'ECHO_UNAVAILABLE', 'This Echo is not connected.');
    }
    const config = runtime.wakeWord;
    if (!runtime.wakeWordLoaded || !config || config.available.length === 0) {
      throw new AppError(
        409,
        'ECHO_UNAVAILABLE',
        'This Echo has no wake words Cortecho can choose. Use its settings page to set the engine and install models.',
      );
    }
    const unique = [...new Set(active)];
    if (unique.length === 0) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Pick at least one wake word.');
    }
    const max = config.maxActive > 0 ? Math.min(config.maxActive, 2) : 2;
    if (unique.length > max) {
      throw new AppError(400, 'VALIDATION_ERROR', `This Echo can listen for at most ${max} wake words.`, {
        active: `Pick at most ${max}.`,
      });
    }
    const available = new Set(config.available.map((word) => word.id));
    const unknown = unique.find((id) => !available.has(id));
    if (unknown !== undefined) {
      throw new AppError(400, 'VALIDATION_ERROR', `The Echo does not offer the wake word ${unknown}.`, {
        active: 'Pick a wake word from the list.',
      });
    }
    if (!runtime.client.sendWakeWordConfiguration(unique)) {
      throw new AppError(409, 'ECHO_UNAVAILABLE', 'This Echo is not connected.');
    }
    try {
      const reported = await runtime.client.requestWakeWordConfiguration(3000);
      runtime.wakeWord = reported;
      runtime.wakeWordLoaded = true;
    } catch {
      throw new AppError(409, 'ECHO_UNAVAILABLE', 'The Echo did not confirm the new wake word.');
    }
    return this.wakeWordDocument(deviceId);
  }

  // -------------------------------------------------------------------------
  // R8: Assist timers. The timers themselves live in the TimerService; the
  // manager owns the one link, the TIMERS feature check and the ring's stop.
  // -------------------------------------------------------------------------

  /** The Echo advertises the TIMERS voice-assistant feature. */
  supportsTimers(deviceId: number): boolean {
    return this.runtimes.get(deviceId)?.client.supportsTimers ?? false;
  }

  /**
   * The timers Cortecho runs for this Echo, plus the ringing state the Echo
   * itself reports. No timer state is stored twice: ringing only exists in the
   * Echo's entities, as Home Assistant leaves the ring to the satellite.
   */
  timerDocument(deviceId: number): EchoTimersDocument {
    const runtime = this.runtimes.get(deviceId);
    const entities = runtime?.entities.list() ?? [];
    const ringingEntity = entities.find((entity) => entity.objectId === 'timer_ringing');
    const namesEntity = entities.find((entity) => entity.objectId === 'ringing_timers');
    // hassmic joins the names with ", " (core_timers_ringing), so this is the
    // only shape there is. A timer name that itself contains ", " is
    // indistinguishable from two timers: the split matches the format, and the
    // ring's authoritative state is the timer_ringing binary sensor.
    const names =
      namesEntity?.type === 'text_sensor' && namesEntity.state
        ? namesEntity.state.split(', ').filter((name) => name.length > 0)
        : [];
    const active =
      ringingEntity?.type === 'binary_sensor' && ringingEntity.state !== null
        ? ringingEntity.state
        : names.length > 0;
    return {
      supported: runtime?.client.supportsTimers ?? false,
      connected: runtime?.client.isConnected ?? false,
      timers: this.options.timers.list(deviceId),
      ringing: { active, names },
    };
  }

  /** Start one timer on this Echo; the started event goes out before it returns. */
  startTimer(deviceId: number, input: TimerStart): EchoTimer {
    this.requireTimerEcho(deviceId);
    return this.options.timers.start(deviceId, input);
  }

  /** Pause/resume/add/remove/cancel one timer; null after a cancel. */
  timerCommand(deviceId: number, timerId: string, command: TimerCommand): EchoTimer | null {
    this.requireTimerEcho(deviceId);
    return this.options.timers.command(deviceId, timerId, command);
  }

  /**
   * Ends a ring the way Home Assistant's "Stop ringing" button does. hassmic
   * also stops a ring on the media player's stop; that is the fallback for a
   * build without the button.
   */
  async stopTimerRinging(deviceId: number): Promise<{ ringing: boolean }> {
    const runtime = this.runtimes.get(deviceId);
    if (!runtime?.device.enabled || !runtime.client.isConnected) {
      throw new AppError(409, 'ECHO_UNAVAILABLE', 'This Echo is not connected.');
    }
    const stop = runtime.entities.findByObjectId('stop_ringing');
    if (stop?.type === 'button') {
      await this.commandEntity(deviceId, stop.key, { type: 'button' });
      return { ringing: false };
    }
    const media = runtime.entities.findByObjectId('media_player');
    if (media?.type === 'media_player') {
      await this.commandEntity(deviceId, media.key, { type: 'media_player', command: 'stop' });
      return { ringing: false };
    }
    throw new AppError(409, 'ECHO_ACTION_REFUSED', 'This Echo has no way to stop a ring.');
  }

  private requireTimerEcho(deviceId: number): DeviceRuntime {
    const runtime = this.runtimes.get(deviceId);
    if (!runtime?.device.enabled || !runtime.client.isConnected) {
      throw new AppError(409, 'ECHO_UNAVAILABLE', 'This Echo is not connected.');
    }
    if (!runtime.client.supportsTimers) {
      throw new AppError(409, 'ECHO_ACTION_REFUSED', 'This Echo does not offer Assist timers.');
    }
    return runtime;
  }

  /** A TimerService change: forward it to the Echo that owns the timer. */
  private onTimerServiceEvent({ deviceId, type, timer }: TimerServiceEvent): void {
    const runtime = this.runtimes.get(deviceId);
    if (!runtime?.device.enabled || !runtime.client.isConnected || !runtime.client.supportsTimers) {
      return;
    }
    const wireType =
      type === 'started'
        ? VA_TIMER_EVENT.STARTED
        : type === 'updated'
          ? VA_TIMER_EVENT.UPDATED
          : type === 'cancelled'
            ? VA_TIMER_EVENT.CANCELLED
            : VA_TIMER_EVENT.FINISHED;
    const event: VoiceAssistantTimerEvent = {
      type: wireType,
      id: timer.id,
      name: timer.name,
      totalSeconds: timer.totalSeconds,
      remainingSeconds: timer.remainingSeconds,
      active: timer.active,
    };
    if (!runtime.client.sendTimerEvent(event)) {
      log.debug(`device ${deviceId}: timer ${type} event dropped (the link closed)`);
    }
  }

  /** The generic command path later milestones use (no HTTP write route yet). */
  sendEntityCommand(deviceId: number, command: EntityCommand): void {
    const runtime = this.runtimes.get(deviceId);
    if (!runtime?.device.enabled || !runtime.client.isConnected) {
      throw new AppError(409, 'ECHO_UNAVAILABLE', 'This Echo is not connected.');
    }
    const entity = runtime.entities.get(command.key);
    if (!entity) throw new AppError(404, 'NOT_FOUND', 'The Echo does not list that entity.');
    if (entity.type !== command.type) {
      throw new AppError(400, 'VALIDATION_ERROR', 'The command does not match the entity type.');
    }
    if (entity.secret) {
      throw new AppError(400, 'VALIDATION_ERROR', 'This entity cannot be changed.');
    }
    if (!runtime.client.sendEntityCommand(command)) {
      throw new AppError(409, 'ECHO_UNAVAILABLE', 'This Echo is not connected.');
    }
  }

  /**
   * R3-R6: one owner action on the Echo. The body is checked against the live
   * entity (type, range, step, options) before anything is sent. A stateful
   * write resolves only when the Echo reports the requested state; a target
   * that already matches is an idempotent success.
   */
  async commandEntity(deviceId: number, key: number, body: EchoEntityCommand): Promise<EchoEntity> {
    const runtime = this.runtimes.get(deviceId);
    if (!runtime?.device.enabled || !runtime.client.isConnected) {
      throw new AppError(409, 'ECHO_UNAVAILABLE', 'This Echo is not connected.');
    }
    const entity = runtime.entities.get(key);
    if (!entity) throw new AppError(404, 'NOT_FOUND', 'The Echo does not list that entity.');
    if (entity.type !== body.type) {
      throw new AppError(400, 'VALIDATION_ERROR', 'The command does not match the entity type.');
    }
    if (entity.secret) {
      throw new AppError(400, 'VALIDATION_ERROR', 'This entity cannot be changed.');
    }
    const command = this.entityCommand(entity, body);
    if (entity.type === 'update' && body.type === 'update' && body.action === 'install') {
      if (runtime.client.encryption !== 'noise') {
        throw new AppError(
          409,
          'ECHO_ACTION_REFUSED',
          'Installing firmware needs the encrypted link. Secure this Echo first.',
        );
      }
    }

    if (body.type === 'button') {
      this.sendEntityCommand(deviceId, command);
      const result = publicEntity(runtime, key);
      if (entity.objectId === 'factory_reset') await this.markFactoryReset(deviceId);
      return result;
    }

    const confirmation = confirmationFor(entity, body);
    if (confirmation === null || confirmation.already) {
      this.sendEntityCommand(deviceId, command);
      return publicEntity(runtime, key);
    }

    return new Promise<EchoEntity>((resolve, reject) => {
      const waiters = this.pendingFor(runtime, key);
      // A newer write supersedes earlier waits: their goal was replaced, not
      // refused, so resolving with the current state avoids a false error.
      for (const older of waiters) {
        clearTimeout(older.timer);
        older.resolve(publicEntity(runtime, key));
      }
      waiters.clear();

      const timeoutMs = this.options.confirmTimeoutMs ?? ENTITY_CONFIRM_TIMEOUT_MS;
      const waiter: PendingConfirmation = {
        matches: (current) => confirmation.matches(current),
        resolve,
        reject,
        timer: setTimeout(() => {
          waiters.delete(waiter);
          reject(
            new AppError(409, 'ECHO_UNCONFIRMED', `The Echo did not confirm the change to ${entity.name}.`),
          );
        }, timeoutMs),
      };
      waiters.add(waiter);

      try {
        this.sendEntityCommand(deviceId, command);
      } catch (error) {
        clearTimeout(waiter.timer);
        waiters.delete(waiter);
        reject(error as Error);
      }
    });
  }

  // -------------------------------------------------------------------------
  // R11: Drop In and the light ring LEDs (ExecuteServiceRequest over the
  // Echo's one link). hassmic accepts Drop In only over the keyed link.
  // -------------------------------------------------------------------------

  /** Calls another Echo by name: the target's learned node name is what hassmic matches. */
  dropIn(deviceId: number, targetName: string): DropInResult {
    const runtime = this.requireServiceEcho(deviceId, 'drop_in', 'This Echo does not offer Drop In.');
    if (runtime.client.encryption !== 'noise') {
      throw new AppError(
        409,
        'ECHO_ACTION_REFUSED',
        'Drop In needs the encrypted link. Secure this Echo first.',
      );
    }
    const target = this.resolveEchoByName(targetName);
    if (target.id === deviceId) {
      throw new AppError(400, 'VALIDATION_ERROR', 'An Echo cannot drop in on itself.');
    }
    if (!target.enabled) {
      throw new AppError(409, 'ECHO_UNAVAILABLE', `${target.name} is disabled.`);
    }
    if (!target.nodeName) {
      throw new AppError(
        409,
        'ECHO_UNAVAILABLE',
        `${target.name} has not connected yet, so Cortecho does not know its node name.`,
      );
    }
    const service = runtime.entities
      .list()
      .find(
        (entity): entity is Extract<EchoEntity, { type: 'service' }> =>
          entity.type === 'service' && entity.objectId === 'drop_in',
      );
    if (!service) throw new AppError(409, 'ECHO_ACTION_REFUSED', 'This Echo does not offer Drop In.');
    this.sendEntityCommand(deviceId, {
      type: 'service',
      key: service.key,
      args: [{ kind: 'string', value: target.nodeName }],
    });
    log.info(`device ${deviceId}: dropped in on ${target.name}`);
    return { target: target.name };
  }

  /** Sets the ring LED by LED (one '#rrggbb' or '' per LED, from the fill's start). */
  setRingLeds(deviceId: number, colors: string[]): RingLedsResult {
    const runtime = this.requireServiceEcho(
      deviceId,
      'light_ring_leds',
      'This Echo does not offer per-LED ring colours. Switch the per-LED feature on in its settings.',
    );
    if (colors.length === 0) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Set at least one LED.');
    }
    if (colors.length > 24) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Set at most 24 LEDs.');
    }
    const service = runtime.entities
      .list()
      .find(
        (entity): entity is Extract<EchoEntity, { type: 'service' }> =>
          entity.type === 'service' && entity.objectId === 'light_ring_leds',
      );
    if (!service) {
      throw new AppError(409, 'ECHO_ACTION_REFUSED', 'This Echo does not offer per-LED ring colours.');
    }
    this.sendEntityCommand(deviceId, {
      type: 'service',
      key: service.key,
      args: [{ kind: 'string_array', values: colors }],
    });
    return { sent: true };
  }

  /** A connected Echo that lists one service, or a 409 with the reason. */
  private requireServiceEcho(deviceId: number, objectId: string, missing: string): DeviceRuntime {
    const runtime = this.runtimes.get(deviceId);
    if (!runtime?.device.enabled || !runtime.client.isConnected) {
      throw new AppError(409, 'ECHO_UNAVAILABLE', 'This Echo is not connected.');
    }
    if (!runtime.entities.listed) {
      throw new AppError(409, 'ECHO_UNAVAILABLE', 'The Echo has not listed its entities yet.');
    }
    if (
      !runtime.entities.list().some((entity) => entity.type === 'service' && entity.objectId === objectId)
    ) {
      throw new AppError(409, 'ECHO_ACTION_REFUSED', missing);
    }
    return runtime;
  }

  private resolveEchoByName(name: string): Device {
    const wanted = name.trim().toLowerCase();
    const all = this.options.repository.list();
    const matches = all.filter((device) => device.name.trim().toLowerCase() === wanted);
    if (matches.length === 0) {
      throw new AppError(
        404,
        'NOT_FOUND',
        `No Echo named "${name}". Echos: ${all.map((device) => device.name).join(', ') || 'none'}.`,
      );
    }
    const match = matches[0];
    if (!match) throw new AppError(404, 'NOT_FOUND', `No Echo named "${name}".`);
    return match;
  }

  // -------------------------------------------------------------------------
  // R10: what the Echo asks Home Assistant to do. The allow switch gates the
  // actions we perform; tag scans are data and are always recorded.
  // -------------------------------------------------------------------------

  private async onHomeAssistantAction(deviceId: number, action: HomeAssistantAction): Promise<void> {
    if (action.service === 'esphome.tag_scanned') {
      const tagId = action.data.tag_id ?? '';
      if (tagId) this.tags.record(tagId);
      return;
    }

    const runtime = this.runtimes.get(deviceId);
    if (!runtime?.device.enabled) return;
    if (!runtime.device.allowHomeAssistantActions) {
      log.debug(`device ${deviceId}: ignoring "${action.service}" (Home Assistant actions are off)`);
      return;
    }

    if (action.service === 'assist_satellite.announce') {
      const message = (action.data.message ?? action.dataTemplate.message ?? '').trim();
      if (!message) return;
      await this.announce(deviceId, runtime, message);
      return;
    }

    if (action.service.endsWith('_arbitration_key') && action.service.startsWith('esphome.')) {
      this.handOverArbitrationKey(deviceId, action);
      return;
    }

    log.debug(`device ${deviceId}: ignoring Home Assistant action "${action.service}"`);
  }

  /**
   * A Bluetooth message: Home Assistant speaks it on the satellite that asked.
   * hassmic queues one at a time; we give a busy Echo a few seconds, then drop
   * it rather than talk over a turn the way a chime-less announcement would.
   */
  private async announce(deviceId: number, runtime: DeviceRuntime, message: string): Promise<void> {
    for (let attempt = 0; attempt < 50 && runtime.pipeline.state !== 'idle'; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (runtime.pipeline.state !== 'idle' || !runtime.client.isConnected) {
      log.debug(`device ${deviceId}: dropped an announcement (${message.length} chars, the Echo is busy)`);
      return;
    }
    try {
      await runtime.pipeline.say(message);
      log.info(`device ${deviceId}: announced a Home Assistant message (${message.length} chars)`);
    } catch (error) {
      // Never log the message itself: it can be private.
      log.warn(`device ${deviceId}: the announcement failed: ${errorMessage(error)}`);
    }
  }

  /**
   * `esphome.<node>_arbitration_key`: hand the network key to another Echo we
   * manage, as Home Assistant's service call would. Only over keyed links; the
   * key is never logged.
   */
  private handOverArbitrationKey(deviceId: number, action: HomeAssistantAction): void {
    const network = action.data.network ?? '';
    const key = action.data.key ?? '';
    if (!network || !key) return;
    const service = action.service;
    const wanted = service.slice('esphome.'.length, -'_arbitration_key'.length);
    if (!wanted) return;

    const target = this.options.repository
      .list()
      .find(
        (device) =>
          device.id !== deviceId &&
          device.nodeName !== null &&
          device.nodeName.replaceAll('-', '_') === wanted,
      );
    if (!target) {
      log.debug(`device ${deviceId}: no managed Echo named "${wanted}" for an arbitration key`);
      return;
    }
    const runtime = this.runtimes.get(target.id);
    if (!runtime?.device.enabled || !runtime.client.isConnected || runtime.client.encryption !== 'noise') {
      log.debug(
        `device ${deviceId}: ${target.name} cannot take an arbitration key (not connected or plaintext)`,
      );
      return;
    }
    const arb = runtime.entities
      .list()
      .find((entity) => entity.type === 'service' && entity.objectId === 'arbitration_key');
    if (!arb) {
      log.debug(`device ${deviceId}: ${target.name} does not list arbitration_key`);
      return;
    }
    try {
      this.sendEntityCommand(target.id, {
        type: 'service',
        key: arb.key,
        args: [
          { kind: 'string', value: network },
          { kind: 'string', value: key },
        ],
      });
      log.info(`device ${deviceId}: handed an arbitration key to ${target.name}`);
    } catch (error) {
      log.warn(
        `device ${deviceId}: could not hand the arbitration key to ${target.name}: ${errorMessage(error)}`,
      );
    }
  }

  private onHomeAssistantStateRequest(deviceId: number, request: HomeAssistantStateRequest): void {
    const runtime = this.runtimes.get(deviceId);
    if (!runtime?.client.isConnected) return;
    const state = this.tags.stateForEntity(request.entityId);
    if (state === null) return;
    if (!runtime.client.sendHomeAssistantState(request.entityId, state)) {
      log.debug(`device ${deviceId}: the state answer for ${request.entityId} was dropped`);
    }
  }

  /** The API body plus the path key, as the internal command type. */
  private entityCommand(entity: EchoEntity, body: EchoEntityCommand): EntityCommand {
    switch (body.type) {
      case 'switch':
        return { type: 'switch', key: entity.key, state: body.state };
      case 'number': {
        if (entity.type !== 'number') throw commandTypeError();
        if (body.value < entity.min || body.value > entity.max) {
          throw validation(
            `Choose a value between ${entity.min} and ${entity.max}${entity.unit ? ` ${entity.unit}` : ''}.`,
            'value',
          );
        }
        if (entity.step > 0) {
          const steps = (body.value - entity.min) / entity.step;
          if (Math.abs(steps - Math.round(steps)) > 1e-4) {
            throw validation(`Choose a value in steps of ${entity.step}.`, 'value');
          }
        }
        return { type: 'number', key: entity.key, value: body.value };
      }
      case 'select': {
        if (entity.type !== 'select') throw commandTypeError();
        if (!entity.options.includes(body.option)) {
          throw validation('Choose one of the options the Echo lists.', 'option');
        }
        return { type: 'select', key: entity.key, option: body.option };
      }
      case 'button':
        return { type: 'button', key: entity.key };
      case 'light': {
        if (entity.type !== 'light') throw commandTypeError();
        if (
          body.state === undefined &&
          body.brightness === undefined &&
          body.rgb === undefined &&
          body.colorBrightness === undefined &&
          body.effect === undefined
        ) {
          throw validation('Choose a change for the light.', '_root');
        }
        if (body.colorMode !== undefined && !entity.colorModes.includes(body.colorMode)) {
          throw validation('This light does not support that colour mode.', 'colorMode');
        }
        if (body.effect !== undefined && entity.effects.length > 0 && !entity.effects.includes(body.effect)) {
          throw validation('Choose one of the effects the Echo lists.', 'effect');
        }
        return {
          type: 'light',
          key: entity.key,
          ...(body.state === undefined ? {} : { state: body.state }),
          ...(body.brightness === undefined ? {} : { brightness: body.brightness }),
          ...(body.rgb === undefined ? {} : { rgb: body.rgb }),
          ...(body.colorBrightness === undefined ? {} : { colorBrightness: body.colorBrightness }),
          ...(body.colorMode === undefined ? {} : { colorMode: body.colorMode }),
          ...(body.effect === undefined ? {} : { effect: body.effect }),
        };
      }
      case 'media_player': {
        if (entity.type !== 'media_player') throw commandTypeError();
        if (body.command === undefined && body.volume === undefined && body.mediaUrl === undefined) {
          throw validation('Choose a media player action.', '_root');
        }
        if (body.mediaUrl !== undefined) {
          let url: URL;
          try {
            url = new URL(body.mediaUrl);
          } catch {
            throw validation('Enter a full HTTP or HTTPS URL.', 'mediaUrl');
          }
          if (url.protocol !== 'http:' && url.protocol !== 'https:') {
            throw validation('Enter a full HTTP or HTTPS URL.', 'mediaUrl');
          }
        }
        return {
          type: 'media_player',
          key: entity.key,
          ...(body.command === undefined ? {} : { command: body.command }),
          ...(body.volume === undefined ? {} : { volume: body.volume }),
          ...(body.mediaUrl === undefined ? {} : { mediaUrl: body.mediaUrl }),
          ...(body.announcement === undefined ? {} : { announcement: body.announcement }),
        };
      }
      case 'update':
        return { type: 'update', key: entity.key, action: body.action };
    }
  }

  private pendingFor(runtime: DeviceRuntime, key: number): Set<PendingConfirmation> {
    const existing = runtime.pending.get(key);
    if (existing) return existing;
    const created = new Set<PendingConfirmation>();
    runtime.pending.set(key, created);
    return created;
  }

  /** A factory reset forgets the Echo's key; the row keeps the existing adoption state. */
  private async markFactoryReset(deviceId: number): Promise<void> {
    const before = this.device(deviceId);
    if (!before || before.apiKey === null) return;
    const after = this.options.repository.update(deviceId, {
      name: before.name,
      kind: before.kind,
      host: before.host,
      port: before.port,
      apiKey: null,
      enabled: before.enabled,
      prompt: before.prompt,
    });
    if (!after) return;
    await this.update(before, after);
    log.info(`device ${deviceId} factory reset: marked as needing adoption`);
  }

  /** The current row for a device (a runtime's copy may be older). */
  device(deviceId: number): Device | null {
    return this.options.repository.get(deviceId) ?? this.runtimes.get(deviceId)?.device ?? null;
  }

  /** Adds a new device: starts its link when enabled. */
  async add(device: Device): Promise<void> {
    this.options.settings.registerDevice(device.id, device.name, device.overrides);
    const runtime = this.createRuntime(device);
    this.runtimes.set(device.id, runtime);
    if (this.started && device.enabled) await this.startRuntime(runtime);
  }

  /**
   * Applies an edit. Only host, port, key or enabled need a new link; a
   * rename or a new prompt reaches the next turn through `runtime.device`.
   */
  async update(before: Device, after: Device): Promise<void> {
    const runtime = this.runtimes.get(after.id);
    const linkChanged =
      before.host !== after.host ||
      before.port !== after.port ||
      before.apiKey !== after.apiKey ||
      before.enabled !== after.enabled;
    this.options.settings.renameDevice(after.id, after.name);

    if (!runtime) {
      const created = this.createRuntime(after);
      this.runtimes.set(after.id, created);
      if (this.started && after.enabled) await this.startRuntime(created);
      return;
    }

    if (!linkChanged) {
      runtime.device = after;
      this.recomputeDuplicateNames();
      return;
    }

    // Replacing a runtime: stop the old client before the new one opens a link.
    await this.stopRuntime(runtime);
    const replaced = this.createRuntime(after);
    this.runtimes.set(after.id, replaced);
    if (this.started && after.enabled) await this.startRuntime(replaced);
  }

  /** Drops and reopens the link (after `echo-set-key`, or from the UI). */
  async reconnect(deviceId: number): Promise<boolean> {
    const runtime = this.runtimes.get(deviceId);
    if (!runtime) return false;
    await this.stopRuntime(runtime);
    const fresh = this.createRuntime(runtime.device);
    this.runtimes.set(deviceId, fresh);
    if (fresh.device.enabled) await this.startRuntime(fresh);
    return true;
  }

  /** Deletes a device's runtime: a running turn is aborted and its reply revoked. */
  async remove(deviceId: number): Promise<void> {
    const runtime = this.runtimes.get(deviceId);
    this.runtimes.delete(deviceId);
    this.problems.delete(deviceId);
    this.options.settings.removeDevice(deviceId);
    this.options.exposures.removeDevice(deviceId);
    this.options.timers.removeDevice(deviceId);
    if (runtime) await this.stopRuntime(runtime);
    this.recomputeDuplicateNames();
  }

  /** "Accept new device": stores the node name (and MAC) the Echo reported and reconnects. */
  async acceptDevice(deviceId: number): Promise<Device> {
    const runtime = this.runtimes.get(deviceId);
    const reported = runtime?.reportedNodeName ?? null;
    if (!reported) throw new NoReportedDeviceError();
    let updated = this.options.repository.setNodeName(deviceId, reported);
    if (!updated) throw new Error('No such device.');
    const reportedMac = runtime?.reportedMac ?? null;
    if (reportedMac) {
      try {
        updated = this.options.repository.setMac(deviceId, reportedMac) ?? updated;
      } catch (error) {
        if (!(error instanceof DuplicateDeviceError)) throw error;
        throw new DeviceSetupError(
          409,
          'CONFLICT',
          'Another Echo already has this MAC address. Delete the other one first.',
        );
      }
      if (runtime) runtime.device = updated;
    }
    this.problems.delete(deviceId);
    if (runtime) {
      runtime.device = updated;
      await runtime.client.stop();
      if (updated.enabled) runtime.client.start();
    } else {
      const created = this.createRuntime(updated);
      this.runtimes.set(deviceId, created);
      if (this.started && updated.enabled) await this.startRuntime(created);
    }
    this.recomputeDuplicateNames();
    return updated;
  }

  /** The status document for one device (live bits from its runtime). */
  status(device: Device): DeviceStatus {
    const runtime = this.runtimes.get(device.id);
    const client = runtime?.client;
    return {
      id: device.id,
      name: device.name,
      kind: device.kind,
      host: device.host,
      port: device.port,
      enabled: device.enabled,
      prompt: device.prompt,
      nodeName: device.nodeName,
      allowHomeAssistantActions: device.allowHomeAssistantActions,
      mac: device.mac,
      hasKey: device.apiKey !== null,
      state: device.enabled ? (client?.state ?? 'disconnected') : 'disabled',
      encryption: device.apiKey ? 'noise' : 'plaintext',
      problem: this.problems.get(device.id) ?? client?.problem ?? this.replyAddressProblem(device),
      connectedSince: client?.connectedSince?.toISOString() ?? null,
      lastPongAt: client?.lastPongAt?.toISOString() ?? null,
      reconnects: client?.reconnects ?? 0,
      lastTimeSyncAt: client?.lastTimeSyncAt?.toISOString() ?? null,
      info: client?.echoInfo ?? null,
      pipeline: { state: runtime?.pipeline.state ?? 'idle' },
      hasSession: device.enabled ? this.options.sessions.has(`device:${device.id}`) : false,
      overrideCount: Object.keys(device.overrides).length,
    };
  }

  // -------------------------------------------------------------------------

  /**
   * What answers at this address (spec §7.3). Refuses an enabled device's
   * address: its own link already tells us everything, and we never open a
   * second connection to an Echo we serve.
   */
  async probe(input: ProbeInput): Promise<EchoProbeResult> {
    const host = input.host.trim();
    const setupKey = listenKey(host, input.port);
    if (this.setups.has(setupKey)) {
      throw new DeviceSetupError(409, 'CONFLICT', 'This Echo is already being added.');
    }
    await this.assertHostAllowed(host);
    const owner = this.options.repository.findByHostPort(host, input.port);
    if (owner?.enabled) throw this.alreadyAddedError(owner);
    return probeEcho({
      host,
      port: input.port,
      apiKey: input.apiKey ?? null,
      clientInfo: 'cortecho-setup',
    });
  }

  /**
   * Adds an Echo (spec §7.4). The key is generated here, stored on a disabled
   * row **before** SetKey is sent, and never logged or returned.
   */
  async adopt(input: AdoptInput): Promise<Device> {
    const host = input.host.trim();
    const setupKey = listenKey(host, input.port);
    this.beginSetup(setupKey);
    let createdId: number | null = null;
    /** Set once the Echo may hold our key: from then on the row must survive every failure. */
    let keepRow = false;
    try {
      await this.assertHostAllowed(host);
      const existing = this.options.repository.findByHostPort(host, input.port);
      if (existing) throw this.alreadyAddedError(existing);

      const probe = await probeEcho({ host, port: input.port, clientInfo: 'cortecho-setup' });
      if (!probe.reachable) throw probeFailure(probe, host, input.port);
      if (probe.isVoiceAssistant === false) throw notAnEchoError(host, input.port);
      if (probe.mac) {
        const byMac = this.options.repository.findByMac(probe.mac);
        if (byMac) throw this.alreadyAddedError(byMac);
      }

      let keyText: string;
      let storeKey: boolean;
      if (probe.keyState === 'none') {
        keyText = randomBytes(32).toString('base64');
        storeKey = true;
      } else {
        // Someone else (often Home Assistant) already secured this Echo.
        if (!input.apiKey) throw keySetError();
        try {
          parseApiKey(input.apiKey);
        } catch {
          throw keyInvalidError();
        }
        const keyed = await probeEcho({
          host,
          port: input.port,
          apiKey: input.apiKey,
          clientInfo: 'cortecho-setup',
        });
        if (!keyed.reachable || keyed.keyState !== 'matches') throw keyInvalidError();
        keyText = input.apiKey.trim();
        storeKey = false;
      }

      const baseName = input.name ?? probe.friendlyName ?? probe.nodeName ?? `Echo ${host}`;
      const created = this.createRow({
        name: baseName,
        kind: input.kind,
        host,
        port: input.port,
        apiKey: keyText,
        nodeName: probe.nodeName,
        mac: probe.mac,
      });
      createdId = created.id;

      let outcome: 'secured' | 'unverified' = 'secured';
      if (storeKey) outcome = await this.setKeyWithRecovery(host, input.port, keyText);
      keepRow = true;
      if (outcome === 'unverified') {
        log.warn(`device ${created.id}: adoption answer lost, keeping the key`);
      }

      const enabled = this.options.repository.update(created.id, {
        name: created.name,
        kind: created.kind,
        host: created.host,
        port: created.port,
        apiKey: created.apiKey,
        enabled: true,
        prompt: created.prompt,
      });
      if (!enabled) throw new Error('The device row disappeared during adoption.');
      await this.add(enabled);
      const connected = await this.waitForLink(
        enabled.id,
        this.options.linkTimeoutMs ?? ADOPT_LINK_TIMEOUT_MS,
      );
      log.info(
        `device ${enabled.id} adopted (mac ${enabled.mac ?? 'unknown'}, ${connected ? 'secured' : 'not connected yet'})`,
      );
      return this.device(enabled.id) ?? enabled;
    } catch (error) {
      // Deleting is only safe when the Echo provably does not hold our key.
      if (createdId !== null && !keepRow) this.options.repository.remove(createdId);
      throw error;
    } finally {
      this.setups.delete(setupKey);
    }
  }

  /**
   * "Secure now" for an existing unkeyed row (spec §7.4): the same key steps,
   * with the row's runtime stopped so no second connection ever opens.
   */
  async secure(deviceId: number): Promise<Device> {
    const before = this.device(deviceId);
    if (!before) throw new DeviceSetupError(404, 'NOT_FOUND', `No device #${deviceId}.`);
    if (before.apiKey !== null) {
      throw new DeviceSetupError(409, 'ECHO_KEY_SET', 'This Echo already has a key in Cortecho.');
    }
    const setupKey = listenKey(before.host, before.port);
    this.beginSetup(setupKey);
    /** Set once the Echo may hold our key: from then on the row's key is never reverted. */
    let keepRow = false;
    try {
      await this.assertHostAllowed(before.host);
      const runtime = this.runtimes.get(deviceId);
      // A running turn is aborted: SetKey needs the Echo to itself, like a probe.
      if (runtime) {
        await this.stopRuntime(runtime);
        // Let the Echo process the closed link before the probe opens one.
        await new Promise((resolve) => setImmediate(resolve));
      }

      const probe = await probeEcho({
        host: before.host,
        port: before.port,
        apiKey: null,
        clientInfo: 'cortecho-setup',
      });
      if (!probe.reachable) throw probeFailure(probe, before.host, before.port);
      if (probe.isVoiceAssistant === false) throw notAnEchoError(before.host, before.port);
      if (probe.keyState !== 'none') {
        throw new DeviceSetupError(
          409,
          'ECHO_KEY_SET',
          'This Echo is already secured by another app. Paste its key on the Connection tab instead.',
        );
      }
      if (before.mac && probe.mac && before.mac !== probe.mac) {
        throw new DeviceSetupError(
          409,
          'CONFLICT',
          'The device at this address reports a different MAC: it is not the Echo this device was added as.',
        );
      }

      const keyText = randomBytes(32).toString('base64');
      let after = this.options.repository.update(deviceId, {
        name: before.name,
        kind: before.kind,
        host: before.host,
        port: before.port,
        apiKey: keyText,
        enabled: before.enabled,
        prompt: before.prompt,
      });
      if (!after) throw new DeviceSetupError(404, 'NOT_FOUND', `No device #${deviceId}.`);
      if (!before.mac && probe.mac) {
        try {
          after = this.options.repository.setMac(deviceId, probe.mac) ?? after;
        } catch (error) {
          if (error instanceof DuplicateDeviceError) throw this.alreadyAddedErrorForMac();
          throw error;
        }
      }

      const outcome = await this.setKeyWithRecovery(before.host, before.port, keyText);
      keepRow = true;
      if (outcome === 'unverified') {
        log.warn(`device ${deviceId}: secure answer lost, keeping the key`);
      }
      await this.update(before, after);
      await this.waitForLink(deviceId, this.options.linkTimeoutMs ?? ADOPT_LINK_TIMEOUT_MS);
      log.info(`device ${deviceId} secured (mac ${after.mac ?? 'unknown'})`);
      return this.device(deviceId) ?? after;
    } catch (error) {
      // Only undo the key when the Echo provably did not take it.
      if (!keepRow) await this.revertSecure(before);
      throw error;
    } finally {
      this.setups.delete(setupKey);
    }
  }

  // -------------------------------------------------------------------------

  private beginSetup(setupKey: string): void {
    if (this.setups.has(setupKey)) {
      throw new DeviceSetupError(409, 'CONFLICT', 'This Echo is already being added.');
    }
    this.setups.add(setupKey);
  }

  private async assertHostAllowed(host: string): Promise<void> {
    const result = await checkHost(host);
    if (!result.ok) {
      throw new DeviceSetupError(400, 'VALIDATION_ERROR', result.message, { host: result.message });
    }
  }

  private alreadyAddedError(device: Device): DeviceSetupError {
    return new DeviceSetupError(409, 'ALREADY_ADDED', `Already added as ${device.name}.`, {
      deviceId: String(device.id),
      name: device.name,
    });
  }

  private alreadyAddedErrorForMac(): DeviceSetupError {
    return new DeviceSetupError(409, 'ALREADY_ADDED', 'Another Echo already has this MAC address.');
  }

  /**
   * Creates the disabled row, appending " 2", " 3"… to a taken name. The
   * second attempt covers a name taken between the check and the insert.
   */
  private createRow(input: {
    name: string;
    kind: DeviceKind;
    host: string;
    port: number;
    apiKey: string;
    nodeName: string | null;
    mac: string | null;
  }): Device {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return this.options.repository.create({
          name: this.uniqueName(input.name),
          kind: input.kind,
          host: input.host,
          port: input.port,
          apiKey: input.apiKey,
          enabled: false,
          prompt: '',
          nodeName: input.nodeName,
          mac: input.mac,
        });
      } catch (error) {
        if (error instanceof DuplicateDeviceError && error.field === 'name' && attempt === 0) continue;
        if (error instanceof DuplicateDeviceError && error.field !== 'name') {
          const owner =
            error.field === 'mac' && input.mac
              ? this.options.repository.findByMac(input.mac)
              : this.options.repository.findByHostPort(input.host, input.port);
          throw owner
            ? this.alreadyAddedError(owner)
            : new DeviceSetupError(409, 'ALREADY_ADDED', error.message);
        }
        throw error;
      }
    }
    throw new DeviceSetupError(409, 'CONFLICT', 'Could not find an unused name for this Echo.');
  }

  private uniqueName(base: string): string {
    const trimmed = base.trim().slice(0, 80) || 'Echo';
    const names = new Set(this.options.repository.list().map((device) => device.name));
    if (!names.has(trimmed)) return trimmed;
    for (let n = 2; n < 1000; n++) {
      const suffix = ` ${n}`;
      const candidate = `${trimmed.slice(0, 80 - suffix.length)}${suffix}`;
      if (!names.has(candidate)) return candidate;
    }
    return `${trimmed.slice(0, 72)} ${randomBytes(3).toString('hex')}`;
  }

  /**
   * The key was stored before it is sent; the Echo's answer decides whether we
   * can trust that. `'unverified'` means the SetKey was written and the Echo
   * cannot be probed (rebooting): the key is kept, because deleting it could
   * lock the owner out of an Echo that stored it.
   */
  private async setKeyWithRecovery(
    host: string,
    port: number,
    key: string,
  ): Promise<'secured' | 'unverified'> {
    const first = await setKeyOnUnkeyedEcho({ host, port, key, clientInfo: 'cortecho-setup' });
    if (first === 'ok') return 'secured';
    if (first === 'unreachable') {
      throw new DeviceSetupError(
        502,
        'ECHO_UNREACHABLE',
        `Could not reach ${host}:${port}: no key was sent.`,
      );
    }
    if (first === 'refused') {
      // Our key can only be there from a retry: a refused handshake means the
      // SetKey in this call was never written.
      if ((await this.probeKeyState(host, port, key)) === 'matches') return 'secured';
      throw new DeviceSetupError(502, 'ADOPT_FAILED', 'Could not secure the Echo. Nothing was changed.');
    }

    // 'lost': the request reached the Echo; it may or may not have stored it.
    const afterLost = await this.probeKeyState(host, port, key);
    if (afterLost === 'matches') return 'secured';
    if (afterLost === 'unverified') return 'unverified';
    if (afterLost === 'set') throw keySetError();

    // Reachable and still unkeyed: one retry, as spec §7.4 says.
    const retry = await setKeyOnUnkeyedEcho({ host, port, key, clientInfo: 'cortecho-setup' });
    if (retry === 'ok') return 'secured';
    if (retry === 'unreachable') return 'unverified';
    const final = await this.probeKeyState(host, port, key);
    if (final === 'matches') return 'secured';
    if (final === 'unverified') return 'unverified';
    if (final === 'set') throw keySetError();
    throw new DeviceSetupError(502, 'ADOPT_FAILED', 'Could not secure the Echo. Nothing was changed.');
  }

  /** Our key on the Echo? `unverified` = unreachable, so neither answer is safe. */
  private async probeKeyState(
    host: string,
    port: number,
    key: string,
  ): Promise<'matches' | 'none' | 'set' | 'unverified'> {
    const probe = await probeEcho({ host, port, apiKey: key, clientInfo: 'cortecho-setup' });
    if (!probe.reachable) return 'unverified';
    return probe.keyState;
  }

  /** Puts the row back as it was and restarts its (plaintext) link. */
  private async revertSecure(before: Device): Promise<void> {
    try {
      this.options.repository.update(before.id, {
        name: before.name,
        kind: before.kind,
        host: before.host,
        port: before.port,
        apiKey: before.apiKey,
        enabled: before.enabled,
        prompt: before.prompt,
      });
      this.options.repository.setMac(before.id, before.mac);
    } catch (error) {
      log.error(`could not restore device ${before.id} after a failed secure: ${errorMessage(error)}`);
    }
    await this.reconnect(before.id);
  }

  /** Waits for an encrypted link; the caller returns the status even when it is not up yet. */
  private async waitForLink(deviceId: number, timeoutMs: number): Promise<boolean> {
    const started = Date.now();
    for (;;) {
      const runtime = this.runtimes.get(deviceId);
      if (runtime?.client.isConnected && runtime.client.encryption === 'noise') return true;
      if (Date.now() - started >= timeoutMs) return false;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  // -------------------------------------------------------------------------

  private createRuntime(device: Device): DeviceRuntime {
    const { settings, config, services, turns, replies, sessions, tools } = this.options;
    let apiKey: Buffer | null = null;
    if (device.apiKey) {
      try {
        apiKey = parseApiKey(device.apiKey);
      } catch (error) {
        log.error(
          `device "${device.name}" has an invalid key; connecting in plaintext: ${errorMessage(error)}`,
        );
      }
    }
    const snapshot = () => settings.forDevice(device.id);
    const client = new EsphomeClient({
      host: device.host,
      port: device.port,
      apiKey,
      clientInfo: 'cortecho',
      // Checked before every (re)connect, and the client connects to the literal.
      resolveHost,
      reconnectMinMs: () => snapshot().settings.echo.reconnectMinMs,
      reconnectMaxMs: () => snapshot().settings.echo.reconnectMaxMs,
      pingIntervalMs: () => snapshot().settings.echo.pingIntervalMs,
      pingTimeoutMs: () => snapshot().settings.echo.pingTimeoutMs,
      timezone: () => posixTimezone(snapshot().settings.assistant.timeZone),
    });
    const pipeline = new VoicePipeline({
      client,
      services,
      turns,
      replies,
      config,
      settings: snapshot,
      sessions,
      deviceId: device.id,
      // Only what the prompt needs: the row (and its key) never reaches the agent.
      device: () => {
        const current = this.runtimes.get(device.id)?.device ?? device;
        return { name: current.name, prompt: current.prompt };
      },
      // R9: the whisper sensor, read just before the agent runs.
      whispered: () => {
        const runtime = this.runtimes.get(device.id);
        const sensor = runtime?.entities.findByObjectId('last_request_whispered');
        return sensor?.type === 'binary_sensor' && sensor.state === true;
      },
      // Without a reply address setting: this machine as the Echo's connection sees it.
      fallbackReplyBaseUrl: () => `http://${client.localAddress ?? '127.0.0.1'}:${env.PORT}`,
      tools,
    });
    const runtime: DeviceRuntime = {
      device,
      client,
      pipeline,
      reportedNodeName: null,
      reportedMac: null,
      entities: new EntityStore(),
      events: new EchoEventLog(),
      wakeWord: null,
      wakeWordLoaded: false,
      pending: new Map(),
    };

    client.on('device-info', (info) => this.onDeviceInfo(device.id, info));
    client.on('home-assistant-action', (action) => {
      void this.onHomeAssistantAction(device.id, action).catch((error: unknown) => {
        log.warn(`device ${device.id}: a Home Assistant action failed: ${errorMessage(error)}`);
      });
    });
    client.on('home-assistant-state-request', (request) => {
      this.onHomeAssistantStateRequest(device.id, request);
    });
    client.on('connected', () => {
      runtime.entities.reset();
      runtime.events.clear();
      runtime.wakeWord = null;
      runtime.wakeWordLoaded = false;
      this.rejectPending(runtime, 'This Echo is not connected.');
      this.recomputeDuplicateNames();
    });
    client.on('disconnected', () => {
      runtime.entities.reset();
      runtime.wakeWord = null;
      runtime.wakeWordLoaded = false;
      this.rejectPending(runtime, 'This Echo is not connected.');
      this.recomputeDuplicateNames();
    });
    client.on('entity-list', (entity) => runtime.entities.upsert(entity));
    client.on('entity-list-done', () => runtime.entities.markListed());
    client.on('entity-state', (update) => {
      runtime.entities.setState(update);
      // R9: every event message is one occurrence, even with a repeated type.
      if (update.type === 'event' && update.state !== null && update.state !== '') {
        const entity = runtime.entities.get(update.key);
        if (entity?.type === 'event') {
          runtime.events.record({
            key: entity.key,
            objectId: entity.objectId,
            name: entity.name,
            eventType: update.state,
          });
        }
      }
      const waiters = runtime.pending.get(update.key);
      if (!waiters || waiters.size === 0) return;
      const entity = runtime.entities.get(update.key);
      if (!entity) return;
      for (const waiter of [...waiters]) {
        if (!waiter.matches(entity)) continue;
        clearTimeout(waiter.timer);
        waiters.delete(waiter);
        waiter.resolve(publicEntity(runtime, update.key));
      }
      if (waiters.size === 0) runtime.pending.delete(update.key);
    });
    client.on('wake-word-config', (config) => {
      runtime.wakeWord = config;
      runtime.wakeWordLoaded = true;
    });
    return runtime;
  }

  private async startRuntime(runtime: DeviceRuntime): Promise<void> {
    if (!runtime.device.enabled) return;
    runtime.client.start();
  }

  private async stopRuntime(runtime: DeviceRuntime): Promise<void> {
    runtime.pipeline.stop();
    await runtime.client.stop();
    this.rejectPending(runtime, 'This Echo is not connected.');
  }

  /** A dropped link must not leave an HTTP command waiting until its timeout. */
  private rejectPending(runtime: DeviceRuntime, message: string): void {
    for (const waiters of runtime.pending.values()) {
      for (const waiter of waiters) {
        clearTimeout(waiter.timer);
        waiter.reject(new AppError(409, 'ECHO_UNAVAILABLE', message));
      }
    }
    runtime.pending.clear();
  }

  /**
   * First connect stores the node name and MAC; either one changing later
   * means another Echo is at that address. A MAC that another row already
   * owns is the same situation (two rows, one Echo).
   */
  private onDeviceInfo(deviceId: number, info: DeviceInfo): void {
    const runtime = this.runtimes.get(deviceId);
    if (!runtime) return;
    runtime.reportedNodeName = info.name;
    runtime.reportedMac = normalizeMac(info.macAddress) ?? runtime.reportedMac;

    const knownName = runtime.device.nodeName;
    const knownMac = runtime.device.mac;
    const reportedMac = runtime.reportedMac;
    const nameMismatch = knownName !== null && knownName !== info.name;
    const macMismatch = knownMac !== null && reportedMac !== null && knownMac !== reportedMac;
    if (nameMismatch || macMismatch) {
      log.error(
        `device "${runtime.device.name}" was accepted as ${knownName ?? 'any name'}` +
          `${knownMac ? ` (${knownMac})` : ''} but reports "${info.name}"` +
          `${reportedMac ? ` (${reportedMac})` : ''}: closing the link ` +
          '(accept the new device if this is expected)',
      );
      this.problems.set(deviceId, 'unexpected-device');
      void runtime.client.stop();
      return;
    }

    let updated = runtime.device;
    if (knownName === null) {
      updated = this.options.repository.setNodeName(deviceId, info.name) ?? updated;
      log.info(`device "${updated.name}" is "${info.name}" (node name learned)`);
    }
    if (knownMac === null && reportedMac !== null) {
      try {
        updated = this.options.repository.setMac(deviceId, reportedMac) ?? updated;
        log.info(`device "${updated.name}" reports MAC ${reportedMac} (learned)`);
      } catch (error) {
        // Another row already has this MAC: two rows for one Echo. Same guard as
        // a changed node name; the owner accepts or deletes one of them.
        log.error(
          `device "${updated.name}" reports MAC ${reportedMac}, which another device already has: closing the link ` +
            `(${errorMessage(error)})`,
        );
        this.problems.set(deviceId, 'unexpected-device');
        void runtime.client.stop();
        return;
      }
    }
    runtime.device = updated;
    this.recomputeDuplicateNames();
  }

  /**
   * Two connected Echos with the same node name break hassmic's Echo network
   * (arbitration cannot tell them apart), so both show the problem.
   */
  private recomputeDuplicateNames(): void {
    const byName = new Map<string, number[]>();
    for (const [id, runtime] of this.runtimes) {
      if (!runtime.client.isConnected) continue;
      const name = runtime.device.nodeName;
      if (!name) continue;
      const ids = byName.get(name) ?? [];
      ids.push(id);
      byName.set(name, ids);
    }
    for (const [id] of this.runtimes) {
      if (this.problems.get(id) === 'duplicate-node-name') this.problems.delete(id);
    }
    for (const ids of byName.values()) {
      if (ids.length < 2) continue;
      for (const id of ids) {
        if (this.problems.get(id) === 'unexpected-device') continue;
        this.problems.set(id, 'duplicate-node-name');
      }
    }
  }

  /**
   * spec §5.4: a production install must tell the Echo a URL it can reach.
   * Without the reply address the link's local address is used, which inside
   * Docker is the container (the Echo hears the wake word and plays nothing).
   * Computed per status call, so saving the setting clears it immediately.
   */
  private replyAddressProblem(device: Device): EchoProblem | null {
    if (!device.enabled || device.kind !== 'echo') return null;
    if (!(this.options.production ?? isProduction)) return null;
    if (this.options.settings.current().settings.network.replyBaseUrl !== '') return null;
    return 'reply-address-missing';
  }
}

/** The in-flight adoption lock's key: one per address and port. */
function listenKey(host: string, port: number): string {
  return `${host.trim().toLowerCase()}:${port}`;
}

function probeFailure(probe: EchoProbeFailure, host: string, port: number): DeviceSetupError {
  if (probe.code === 'not-esphome') {
    return new DeviceSetupError(
      409,
      'NOT_AN_ECHO',
      `The device at ${host}:${port} is not an Echo with echo-dot-assist.`,
    );
  }
  return new DeviceSetupError(
    502,
    'ECHO_UNREACHABLE',
    probe.code === 'timeout'
      ? `Nothing answered at ${host}:${port} in time.`
      : `Nothing answered at ${host}:${port}.`,
  );
}

function notAnEchoError(host: string, port: number): DeviceSetupError {
  return new DeviceSetupError(
    409,
    'NOT_AN_ECHO',
    `The device at ${host}:${port} answers, but it does not offer a voice assistant.`,
  );
}

function keySetError(): DeviceSetupError {
  return new DeviceSetupError(
    409,
    'ECHO_KEY_SET',
    'This Echo is already secured. Paste its key, or remove the key on the Echo and try again.',
  );
}

function keyInvalidError(): DeviceSetupError {
  const message = "This is not the Echo's key.";
  return new DeviceSetupError(409, 'ECHO_KEY_INVALID', message, { apiKey: message });
}

/** The entity as the HTTP layer may show it: secrets never carry their state. */
function publicEntity(runtime: DeviceRuntime, key: number): EchoEntity {
  const entity = runtime.entities.publicList().find((candidate) => candidate.key === key);
  if (!entity) throw new AppError(404, 'NOT_FOUND', 'The Echo does not list that entity.');
  return entity;
}

function commandTypeError(): AppError {
  return new AppError(400, 'VALIDATION_ERROR', 'The command does not match the entity type.');
}

function validation(message: string, field: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, { [field]: message });
}

/**
 * How a command's confirmation is recognised. null = no state to wait for
 * (buttons, update check/install, a media URL that may play for minutes).
 */
function confirmationFor(
  entity: EchoEntity,
  body: EchoEntityCommand,
): { matches: (current: EchoEntity) => boolean; already: boolean } | null {
  switch (body.type) {
    case 'switch': {
      if (entity.type !== 'switch') return null;
      return {
        matches: (current) => current.type === 'switch' && current.state === body.state,
        already: entity.state === body.state,
      };
    }
    case 'number': {
      if (entity.type !== 'number') return null;
      const tolerance = entity.step > 0 ? Math.max(entity.step / 2, 1e-4) : 1e-4;
      const same = (value: number | null) => value !== null && Math.abs(value - body.value) <= tolerance;
      return {
        matches: (current) => current.type === 'number' && same(current.state),
        already: same(entity.state),
      };
    }
    case 'select': {
      if (entity.type !== 'select') return null;
      return {
        matches: (current) => current.type === 'select' && current.state === body.option,
        already: entity.state === body.option,
      };
    }
    case 'light': {
      if (entity.type !== 'light') return null;
      return {
        matches: (current) => current.type === 'light' && lightMatches(current, body),
        already: lightMatches(entity, body),
      };
    }
    case 'media_player': {
      if (entity.type !== 'media_player') return null;
      if (body.command === undefined && body.volume === undefined) return null;
      return {
        matches: (current) => current.type === 'media_player' && mediaMatches(current, body),
        already: mediaMatches(entity, body),
      };
    }
    case 'button':
    case 'update':
      return null;
  }
}

type LightCommand = Extract<EchoEntityCommand, { type: 'light' }>;
type MediaCommand = Extract<EchoEntityCommand, { type: 'media_player' }>;

function lightMatches(entity: Extract<EchoEntity, { type: 'light' }>, body: LightCommand): boolean {
  const state = entity.state;
  if (!state) return false;
  const near = (a: number, b: number) => Math.abs(a - b) <= 0.01;
  if (body.state !== undefined && state.on !== body.state) return false;
  if (body.brightness !== undefined && !near(state.brightness, body.brightness)) return false;
  if (
    body.rgb !== undefined &&
    (!near(state.red, body.rgb.r) || !near(state.green, body.rgb.g) || !near(state.blue, body.rgb.b))
  ) {
    return false;
  }
  if (body.colorBrightness !== undefined && !near(state.colorBrightness, body.colorBrightness)) {
    return false;
  }
  if (body.colorMode !== undefined && state.colorMode !== body.colorMode) return false;
  if (body.effect !== undefined && state.effect !== body.effect) return false;
  return true;
}

function mediaMatches(entity: Extract<EchoEntity, { type: 'media_player' }>, body: MediaCommand): boolean {
  const state = entity.state;
  if (!state) return false;
  if (body.command === 'stop' && state.state !== 1) return false;
  if (body.command === 'mute' && !state.muted) return false;
  if (body.command === 'unmute' && state.muted) return false;
  if (body.volume !== undefined && Math.abs(state.volume - body.volume) > 0.01) return false;
  return true;
}
