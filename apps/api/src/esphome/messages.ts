import { ProtoMessage, ProtoWriter } from './protobuf.ts';

/**
 * The ESPHome native API messages this app uses, with the message ids and
 * field numbers of esphome/components/api/api.proto (as hassmic implements
 * them in proto_esphome.c). Both directions are here: the client needs one
 * half, the fake Echo in the tests the other.
 */
export const MSG = {
  HELLO_REQUEST: 1,
  HELLO_RESPONSE: 2,
  CONNECT_REQUEST: 3,
  CONNECT_RESPONSE: 4,
  DISCONNECT_REQUEST: 5,
  DISCONNECT_RESPONSE: 6,
  PING_REQUEST: 7,
  PING_RESPONSE: 8,
  DEVICE_INFO_REQUEST: 9,
  DEVICE_INFO_RESPONSE: 10,
  LIST_ENTITIES_REQUEST: 11,
  LIST_BINARY_SENSOR: 12,
  LIST_LIGHT: 15,
  LIST_SENSOR: 16,
  LIST_SWITCH: 17,
  LIST_TEXT_SENSOR: 18,
  LIST_ENTITIES_DONE: 19,
  SUBSCRIBE_STATES: 20,
  BINARY_SENSOR_STATE: 21,
  LIGHT_STATE: 24,
  SENSOR_STATE: 25,
  SWITCH_STATE: 26,
  TEXT_SENSOR_STATE: 27,
  LIGHT_COMMAND: 32,
  SWITCH_COMMAND: 33,
  GET_TIME_REQUEST: 36,
  SUBSCRIBE_HOMEASSISTANT_SERVICES_REQUEST: 34,
  HOMEASSISTANT_ACTION_REQUEST: 35,
  /**
   * R10: hassmic asks us to subscribe (38) or to send one state (39), and our
   * answer is 40. ESPHome names the two odd ones from the device's side:
   * 39 is SubscribeHomeAssistantStateResponse, 40 is HomeAssistantStateResponse.
   */
  SUBSCRIBE_HOMEASSISTANT_STATES_REQUEST: 38,
  SUBSCRIBE_HOMEASSISTANT_STATE_RESPONSE: 39,
  HOMEASSISTANT_STATE_RESPONSE: 40,
  LIST_SERVICE: 41,
  EXECUTE_SERVICE: 42,
  LIST_NUMBER: 49,
  NUMBER_STATE: 50,
  NUMBER_COMMAND: 51,
  LIST_SELECT: 52,
  SELECT_STATE: 53,
  SELECT_COMMAND: 54,
  LIST_BUTTON: 61,
  BUTTON_COMMAND: 62,
  LIST_MEDIA_PLAYER: 63,
  MEDIA_PLAYER_STATE: 64,
  MEDIA_PLAYER_COMMAND: 65,
  LIST_EVENT: 107,
  EVENT: 108,
  LIST_UPDATE: 116,
  UPDATE_STATE: 117,
  UPDATE_COMMAND: 118,
  GET_TIME_RESPONSE: 37,
  SUBSCRIBE_VOICE_ASSISTANT_REQUEST: 89,
  VOICE_ASSISTANT_REQUEST: 90,
  VOICE_ASSISTANT_RESPONSE: 91,
  VOICE_ASSISTANT_EVENT_RESPONSE: 92,
  VOICE_ASSISTANT_AUDIO: 106,
  /** R8: started/updated/cancelled/finished timer events from the client. */
  VOICE_ASSISTANT_TIMER_EVENT_RESPONSE: 115,
  VOICE_ASSISTANT_ANNOUNCE_REQUEST: 119,
  VOICE_ASSISTANT_ANNOUNCE_FINISHED: 120,
  VOICE_ASSISTANT_CONFIGURATION_REQUEST: 121,
  VOICE_ASSISTANT_CONFIGURATION_RESPONSE: 122,
  VOICE_ASSISTANT_SET_CONFIGURATION: 123,
  NOISE_ENCRYPTION_SET_KEY_REQUEST: 124,
  NOISE_ENCRYPTION_SET_KEY_RESPONSE: 125,
} as const;

/** Readable names for logs. */
export const MSG_NAMES: Record<number, string> = Object.fromEntries(
  Object.entries(MSG).map(([name, id]) => [id, name.toLowerCase()]),
);

/** VoiceAssistantEvent (api.proto). hassmic acts on the ones marked in voice-pipeline.ts. */
export const VA_EVENT = {
  ERROR: 0,
  RUN_START: 1,
  RUN_END: 2,
  STT_START: 3,
  STT_END: 4,
  INTENT_START: 5,
  INTENT_END: 6,
  TTS_START: 7,
  TTS_END: 8,
  WAKE_WORD_START: 9,
  WAKE_WORD_END: 10,
  STT_VAD_START: 11,
  STT_VAD_END: 12,
  TTS_STREAM_START: 98,
  TTS_STREAM_END: 99,
  INTENT_PROGRESS: 100,
} as const;
export type VaEventType = (typeof VA_EVENT)[keyof typeof VA_EVENT];

export const VA_EVENT_NAMES: Record<number, string> = Object.fromEntries(
  Object.entries(VA_EVENT).map(([name, id]) => [id, name.toLowerCase()]),
);

/** VoiceAssistantFeature bits in DeviceInfoResponse.voice_assistant_feature_flags. */
export const VA_FEATURE = {
  VOICE_ASSISTANT: 1,
  SPEAKER: 2,
  API_AUDIO: 4,
  TIMERS: 8,
  ANNOUNCE: 16,
  START_CONVERSATION: 32,
} as const;

/** SubscribeVoiceAssistantRequest.flags: the mic audio comes over this connection. */
export const VA_SUBSCRIBE_API_AUDIO = 1;

/**
 * VoiceAssistantTimerEvent (api.proto): 0-based, as hassmic's `on_timer`
 * reads it (0 started, 1 updated, 2 cancelled, 3 finished).
 */
export const VA_TIMER_EVENT = {
  STARTED: 0,
  UPDATED: 1,
  CANCELLED: 2,
  FINISHED: 3,
} as const;
export type VaTimerEventType = (typeof VA_TIMER_EVENT)[keyof typeof VA_TIMER_EVENT];

export const VA_TIMER_EVENT_NAMES: Record<number, string> = Object.fromEntries(
  Object.entries(VA_TIMER_EVENT).map(([name, id]) => [id, name.toLowerCase()]),
);

/** VoiceAssistantRequest.flags */
export const VA_REQUEST_FLAG = { USE_VAD: 1, USE_WAKE_WORD: 2 } as const;

const empty = () => Buffer.alloc(0);

// ---------------------------------------------------------------------------
// Client → Echo
// ---------------------------------------------------------------------------

export function encodeHelloRequest(clientInfo: string, major = 1, minor = 10): Buffer {
  return new ProtoWriter().string(1, clientInfo).uint(2, major).uint(3, minor).finish();
}

export function encodeSubscribeVoiceAssistant(subscribe: boolean): Buffer {
  return new ProtoWriter()
    .bool(1, subscribe)
    .uint(2, subscribe ? VA_SUBSCRIBE_API_AUDIO : 0)
    .finish();
}

/** port 0 = the audio comes over the API connection; error = refuse the run. */
export function encodeVoiceAssistantResponse({ port = 0, error = false } = {}): Buffer {
  return new ProtoWriter().uint(1, port).bool(2, error).finish();
}

export type VaEventData = Record<string, string>;

export function encodeVoiceAssistantEvent(type: VaEventType, data: VaEventData = {}): Buffer {
  const w = new ProtoWriter().uint(1, type);
  for (const [name, value] of Object.entries(data)) {
    w.message(2, new ProtoWriter().string(1, name).string(2, value).finish());
  }
  return w.finish();
}

/** VoiceAssistantTimerEventResponse (115): what hassmic rings and republishes. */
export type VoiceAssistantTimerEvent = {
  type: VaTimerEventType;
  id: string;
  name: string;
  totalSeconds: number;
  remainingSeconds: number;
  active: boolean;
};

export function encodeVoiceAssistantTimerEvent(event: VoiceAssistantTimerEvent): Buffer {
  return new ProtoWriter()
    .uint(1, event.type)
    .string(2, event.id)
    .string(3, event.name)
    .uint(4, event.totalSeconds)
    .uint(5, event.remainingSeconds)
    .bool(6, event.active)
    .finish();
}

export function decodeVoiceAssistantTimerEvent(data: Buffer): VoiceAssistantTimerEvent {
  const m = new ProtoMessage(data);
  return {
    type: m.uint(1) as VaTimerEventType,
    id: m.string(2),
    name: m.string(3),
    totalSeconds: m.uint(4),
    remainingSeconds: m.uint(5),
    active: m.bool(6),
  };
}

export type AnnounceRequest = {
  mediaId: string;
  text?: string;
  preannounceMediaId?: string;
  startConversation?: boolean;
};

export function encodeAnnounceRequest(req: AnnounceRequest): Buffer {
  return new ProtoWriter()
    .string(1, req.mediaId)
    .string(2, req.text ?? '')
    .string(3, req.preannounceMediaId ?? '')
    .bool(4, req.startConversation ?? false)
    .finish();
}

/** epoch_seconds is a fixed32 (hassmic reads only wire type 5), timezone a POSIX TZ rule. */
export function encodeGetTimeResponse(epochSeconds: number, timezone: string): Buffer {
  return new ProtoWriter().fixed32(1, epochSeconds).string(2, timezone).finish();
}

/** The key as Home Assistant sends it: base64 text, as bytes. Empty clears it. */
export function encodeSetKeyRequest(keyBase64: string): Buffer {
  return new ProtoWriter().bytes(1, Buffer.from(keyBase64, 'ascii')).finish();
}

export const encodeEmpty = empty;

// ---------------------------------------------------------------------------
// Echo → client
// ---------------------------------------------------------------------------

export type HelloResponse = { apiMajor: number; apiMinor: number; serverInfo: string; name: string };

export function decodeHelloResponse(data: Buffer): HelloResponse {
  const m = new ProtoMessage(data);
  return { apiMajor: m.uint(1), apiMinor: m.uint(2), serverInfo: m.string(3), name: m.string(4) };
}

export type DeviceInfo = {
  name: string;
  macAddress: string;
  esphomeVersion: string;
  model: string;
  projectName: string;
  projectVersion: string;
  manufacturer: string;
  friendlyName: string;
  voiceAssistantFeatureFlags: number;
  apiEncryptionSupported: boolean;
  /** DeviceInfoResponse field 5 (hassmic's BUILD_TIME); not read by the client. */
  buildTime?: string;
  /** DeviceInfoResponse field 26 (api_encryption_provisionable = no key set). */
  provisionable?: boolean;
};

export function decodeDeviceInfo(data: Buffer): DeviceInfo {
  const m = new ProtoMessage(data);
  return {
    name: m.string(2),
    macAddress: m.string(3),
    esphomeVersion: m.string(4),
    model: m.string(6),
    projectName: m.string(8),
    projectVersion: m.string(9),
    manufacturer: m.string(12),
    friendlyName: m.string(13),
    voiceAssistantFeatureFlags: m.uint(17),
    apiEncryptionSupported: m.bool(19),
    // Only sent while the Echo has no key; absent on a keyed Echo.
    provisionable: m.bool(26) || undefined,
  };
}

export type VoiceAssistantRequest = {
  start: boolean;
  conversationId: string;
  flags: number;
  wakeWordPhrase: string;
};

export function decodeVoiceAssistantRequest(data: Buffer): VoiceAssistantRequest {
  const m = new ProtoMessage(data);
  return { start: m.bool(1), conversationId: m.string(2), flags: m.uint(3), wakeWordPhrase: m.string(5) };
}

export type WakeWordInfo = { id: string; wakeWord: string; languages: string[] };

export type VoiceAssistantConfiguration = {
  available: WakeWordInfo[];
  active: string[];
  maxActive: number;
};

export function decodeVoiceAssistantConfiguration(data: Buffer): VoiceAssistantConfiguration {
  const m = new ProtoMessage(data);
  return {
    available: m.repeated(1).map((item) => {
      const word = new ProtoMessage(item);
      return {
        id: word.string(1),
        wakeWord: word.string(2),
        languages: word.repeated(3).map((language) => language.toString('utf8')),
      };
    }),
    active: m.repeated(2).map((id) => id.toString('utf8')),
    maxActive: m.uint(3),
  };
}

/** VoiceAssistantSetConfiguration: repeated active id field 1, first first. Never empty. */
export function encodeVoiceAssistantSetConfiguration(active: string[]): Buffer {
  const w = new ProtoWriter();
  for (const id of active) w.string(1, id);
  return w.finish();
}

export function decodeVoiceAssistantSetConfiguration(data: Buffer): string[] {
  return new ProtoMessage(data).repeated(1).map((id) => id.toString('utf8'));
}

export type VoiceAssistantAudio = { data: Buffer; end: boolean };

export function decodeVoiceAssistantAudio(data: Buffer): VoiceAssistantAudio {
  const m = new ProtoMessage(data);
  return { data: m.bytes(1), end: m.bool(2) };
}

export function decodeAnnounceFinished(data: Buffer): { success: boolean } {
  return { success: new ProtoMessage(data).bool(1) };
}

export function decodeSetKeyResponse(data: Buffer): { success: boolean } {
  return { success: new ProtoMessage(data).bool(1) };
}

// ---------------------------------------------------------------------------
// R10: Home Assistant actions and state requests (hassmic's arb.c, bt_ask,
// arb_scan). HomeassistantActionRequest is ESPHome's
// HomeassistantServiceResponse: field 1 service, 2 data, 3 data_template,
// 4 variables, 5 is_event. 39 asks for one state (entity_id 1, once 3); 40
// answers it (entity_id 1, state 2, attributes 3).
// ---------------------------------------------------------------------------

export type HomeAssistantAction = {
  service: string;
  data: Record<string, string>;
  dataTemplate: Record<string, string>;
  variables: Record<string, string>;
  isEvent: boolean;
};

function serviceMap(field: Buffer[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of field) {
    const kv = new ProtoMessage(item);
    out[kv.string(1)] = kv.string(2);
  }
  return out;
}

export function decodeHomeAssistantAction(data: Buffer): HomeAssistantAction {
  const m = new ProtoMessage(data);
  return {
    service: m.string(1),
    data: serviceMap(m.repeated(2)),
    dataTemplate: serviceMap(m.repeated(3)),
    variables: serviceMap(m.repeated(4)),
    isEvent: m.bool(5),
  };
}

/** The Echo half (FakeEcho): a service request, and the event flag. */
export function encodeHomeAssistantAction(action: Partial<HomeAssistantAction>): Buffer {
  const w = new ProtoWriter().string(1, action.service ?? '');
  for (const [key, value] of Object.entries(action.data ?? {})) {
    w.message(2, new ProtoWriter().string(1, key).string(2, value).finish());
  }
  for (const [key, value] of Object.entries(action.dataTemplate ?? {})) {
    w.message(3, new ProtoWriter().string(1, key).string(2, value).finish());
  }
  for (const [key, value] of Object.entries(action.variables ?? {})) {
    w.message(4, new ProtoWriter().string(1, key).string(2, value).finish());
  }
  if (action.isEvent) w.uint(5, 1);
  return w.finish();
}

export type HomeAssistantStateRequest = { entityId: string; once: boolean };

export function decodeHomeAssistantStateRequest(data: Buffer): HomeAssistantStateRequest {
  const m = new ProtoMessage(data);
  return { entityId: m.string(1), once: m.bool(3) };
}

/** The Echo half: "send me this state once" (39), as hassmic's arb_request does. */
export function encodeHomeAssistantStateRequest(request: HomeAssistantStateRequest): Buffer {
  return new ProtoWriter().string(1, request.entityId).bool(3, request.once).finish();
}

export type HomeAssistantState = { entityId: string; state: string };

/** Our answer (40). hassmic ignores an attributes map (field 3), so it is omitted. */
export function encodeHomeAssistantState(state: HomeAssistantState): Buffer {
  return new ProtoWriter().string(1, state.entityId).string(2, state.state).finish();
}

export function decodeHomeAssistantState(data: Buffer): HomeAssistantState {
  const m = new ProtoMessage(data);
  return { entityId: m.string(1), state: m.string(2) };
}

// ---------------------------------------------------------------------------
// The other halves, for the fake Echo (tests and `npm run fake-echo`)
// ---------------------------------------------------------------------------

export function encodeHelloResponse(name: string, serverInfo = 'hassmic test'): Buffer {
  return new ProtoWriter().uint(1, 1).uint(2, 10).string(3, serverInfo).string(4, name).finish();
}

export function encodeDeviceInfo(info: Partial<DeviceInfo>): Buffer {
  const w = new ProtoWriter()
    .string(2, info.name ?? '')
    .string(3, info.macAddress ?? '')
    .string(4, info.esphomeVersion ?? '')
    .string(6, info.model ?? '')
    .string(8, info.projectName ?? '')
    .string(9, info.projectVersion ?? '')
    .string(12, info.manufacturer ?? '')
    .string(13, info.friendlyName ?? '')
    .uint(17, info.voiceAssistantFeatureFlags ?? 0)
    .bool(19, info.apiEncryptionSupported ?? false);
  if (info.buildTime) w.string(5, info.buildTime);
  if (info.provisionable) w.bool(26, true);
  return w.finish();
}

export function encodeVoiceAssistantConfiguration(config: VoiceAssistantConfiguration): Buffer {
  const w = new ProtoWriter();
  for (const word of config.available) {
    const item = new ProtoWriter().string(1, word.id).string(2, word.wakeWord);
    for (const language of word.languages) item.string(3, language);
    w.message(1, item.finish());
  }
  for (const id of config.active) w.string(2, id);
  w.uint(3, config.maxActive);
  return w.finish();
}

export function encodeVoiceAssistantRequest(req: Partial<VoiceAssistantRequest>): Buffer {
  const w = new ProtoWriter()
    .bool(1, req.start ?? false)
    .string(2, req.conversationId ?? '')
    .uint(3, req.flags ?? 0);
  // hassmic's start() sends the audio settings (volume_multiplier 1.0); the
  // abort (start=false) is an empty message.
  if (req.start) w.message(4, encodeVoiceAssistantAudioSettings(1.0));
  return w.string(5, req.wakeWordPhrase ?? '').finish();
}

/** VoiceAssistantAudioSettings: volume_multiplier only (field 3), as hassmic's start(). */
export function encodeVoiceAssistantAudioSettings(volumeMultiplier: number): Buffer {
  return new ProtoWriter().float(3, volumeMultiplier).finish();
}

export function encodeVoiceAssistantAudio(audio: Partial<VoiceAssistantAudio>): Buffer {
  return new ProtoWriter()
    .bytes(1, audio.data ?? empty())
    .bool(2, audio.end ?? false)
    .finish();
}

export function encodeAnnounceFinished(success: boolean): Buffer {
  return new ProtoWriter().bool(1, success).finish();
}

export function decodeSubscribeVoiceAssistant(data: Buffer): { subscribe: boolean; flags: number } {
  const m = new ProtoMessage(data);
  return { subscribe: m.bool(1), flags: m.uint(2) };
}

export function decodeVoiceAssistantEvent(data: Buffer): { type: number; data: VaEventData } {
  const m = new ProtoMessage(data);
  const out: VaEventData = {};
  for (const item of m.repeated(2)) {
    const kv = new ProtoMessage(item);
    out[kv.string(1)] = kv.string(2);
  }
  return { type: m.uint(1), data: out };
}

export function decodeAnnounceRequest(data: Buffer): Required<AnnounceRequest> {
  const m = new ProtoMessage(data);
  return {
    mediaId: m.string(1),
    text: m.string(2),
    preannounceMediaId: m.string(3),
    startConversation: m.bool(4),
  };
}

export function decodeGetTimeResponse(data: Buffer): { epochSeconds: number; timezone: string } {
  const m = new ProtoMessage(data);
  return { epochSeconds: m.fixed32(1), timezone: m.string(2) };
}

export function decodeVoiceAssistantResponse(data: Buffer): { port: number; error: boolean } {
  const m = new ProtoMessage(data);
  return { port: m.uint(1), error: m.bool(2) };
}
