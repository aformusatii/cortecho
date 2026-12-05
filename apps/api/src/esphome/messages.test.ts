import { describe, expect, it } from 'vitest';
import {
  decodeHomeAssistantAction,
  decodeHomeAssistantState,
  decodeHomeAssistantStateRequest,
  decodeVoiceAssistantConfiguration,
  decodeVoiceAssistantSetConfiguration,
  decodeVoiceAssistantTimerEvent,
  encodeAnnounceFinished,
  encodeAnnounceRequest,
  encodeDeviceInfo,
  encodeGetTimeResponse,
  encodeHelloRequest,
  encodeHelloResponse,
  encodeHomeAssistantAction,
  encodeHomeAssistantState,
  encodeHomeAssistantStateRequest,
  encodeSetKeyRequest,
  encodeSubscribeVoiceAssistant,
  encodeVoiceAssistantAudio,
  encodeVoiceAssistantConfiguration,
  encodeVoiceAssistantEvent,
  encodeVoiceAssistantRequest,
  encodeVoiceAssistantResponse,
  encodeVoiceAssistantSetConfiguration,
  encodeVoiceAssistantTimerEvent,
  MSG,
  VA_EVENT,
  VA_FEATURE,
  VA_REQUEST_FLAG,
  VA_TIMER_EVENT,
} from './messages.ts';
import { ProtoMessage } from './protobuf.ts';

/**
 * Guards the simulator's fidelity against proto_esphome.c (the code wins over
 * docs). Every message id and field number the simulator uses is listed here
 * with the C line it comes from, and checked against `messages.ts` — so the
 * two sides cannot drift together.
 */

describe('message ids (proto_esphome.c enum, line 97)', () => {
  const cases: [keyof typeof MSG, number][] = [
    ['HELLO_REQUEST', 1],
    ['HELLO_RESPONSE', 2],
    ['CONNECT_REQUEST', 3],
    ['CONNECT_RESPONSE', 4],
    ['DISCONNECT_REQUEST', 5],
    ['DISCONNECT_RESPONSE', 6],
    ['PING_REQUEST', 7],
    ['PING_RESPONSE', 8],
    ['DEVICE_INFO_REQUEST', 9],
    ['DEVICE_INFO_RESPONSE', 10],
    ['LIST_ENTITIES_REQUEST', 11],
    ['LIST_BINARY_SENSOR', 12],
    ['LIST_LIGHT', 15],
    ['LIST_SENSOR', 16],
    ['LIST_SWITCH', 17],
    ['LIST_TEXT_SENSOR', 18],
    ['LIST_ENTITIES_DONE', 19],
    ['SUBSCRIBE_STATES', 20],
    ['BINARY_SENSOR_STATE', 21],
    ['LIGHT_STATE', 24],
    ['SENSOR_STATE', 25],
    ['SWITCH_STATE', 26],
    ['TEXT_SENSOR_STATE', 27],
    ['LIGHT_COMMAND', 32],
    ['SWITCH_COMMAND', 33],
    ['GET_TIME_REQUEST', 36],
    ['SUBSCRIBE_HOMEASSISTANT_SERVICES_REQUEST', 34],
    ['HOMEASSISTANT_ACTION_REQUEST', 35],
    ['SUBSCRIBE_HOMEASSISTANT_STATES_REQUEST', 38],
    ['SUBSCRIBE_HOMEASSISTANT_STATE_RESPONSE', 39],
    ['HOMEASSISTANT_STATE_RESPONSE', 40],
    ['LIST_SERVICE', 41],
    ['EXECUTE_SERVICE', 42],
    ['LIST_NUMBER', 49],
    ['NUMBER_STATE', 50],
    ['NUMBER_COMMAND', 51],
    ['LIST_SELECT', 52],
    ['SELECT_STATE', 53],
    ['SELECT_COMMAND', 54],
    ['LIST_BUTTON', 61],
    ['BUTTON_COMMAND', 62],
    ['LIST_MEDIA_PLAYER', 63],
    ['MEDIA_PLAYER_STATE', 64],
    ['MEDIA_PLAYER_COMMAND', 65],
    ['LIST_EVENT', 107],
    ['EVENT', 108],
    ['LIST_UPDATE', 116],
    ['UPDATE_STATE', 117],
    ['UPDATE_COMMAND', 118],
    ['GET_TIME_RESPONSE', 37],
    ['SUBSCRIBE_VOICE_ASSISTANT_REQUEST', 89],
    ['VOICE_ASSISTANT_REQUEST', 90],
    ['VOICE_ASSISTANT_RESPONSE', 91],
    ['VOICE_ASSISTANT_EVENT_RESPONSE', 92],
    ['VOICE_ASSISTANT_AUDIO', 106],
    ['VOICE_ASSISTANT_TIMER_EVENT_RESPONSE', 115],
    ['VOICE_ASSISTANT_ANNOUNCE_REQUEST', 119],
    ['VOICE_ASSISTANT_ANNOUNCE_FINISHED', 120],
    ['VOICE_ASSISTANT_CONFIGURATION_REQUEST', 121],
    ['VOICE_ASSISTANT_CONFIGURATION_RESPONSE', 122],
    ['VOICE_ASSISTANT_SET_CONFIGURATION', 123],
    ['NOISE_ENCRYPTION_SET_KEY_REQUEST', 124],
    ['NOISE_ENCRYPTION_SET_KEY_RESPONSE', 125],
  ];
  for (const [name, id] of cases) {
    it(`${name} is ${id}`, () => {
      expect(MSG[name]).toBe(id);
    });
  }
});

describe('voice assistant event ids (proto_esphome.c enum, line 121)', () => {
  const cases: [keyof typeof VA_EVENT, number][] = [
    ['ERROR', 0],
    ['RUN_START', 1],
    ['RUN_END', 2],
    ['STT_START', 3],
    ['STT_END', 4],
    ['INTENT_START', 5],
    ['INTENT_END', 6],
    ['TTS_START', 7],
    ['TTS_END', 8],
    ['WAKE_WORD_START', 9],
    ['WAKE_WORD_END', 10],
    ['STT_VAD_START', 11],
    ['STT_VAD_END', 12],
    ['TTS_STREAM_START', 98],
    ['TTS_STREAM_END', 99],
    ['INTENT_PROGRESS', 100],
  ];
  for (const [name, id] of cases) {
    it(`${name} is ${id}`, () => {
      expect(VA_EVENT[name]).toBe(id);
    });
  }
});

describe('feature and request flags (proto_esphome.c enum, line 123)', () => {
  it('matches the VoiceAssistantFeature bits', () => {
    expect(VA_FEATURE).toEqual({
      VOICE_ASSISTANT: 1,
      SPEAKER: 2,
      API_AUDIO: 4,
      TIMERS: 8,
      ANNOUNCE: 16,
      START_CONVERSATION: 32,
    });
  });
  it('matches the VoiceAssistantRequest flags (USE_VAD, USE_WAKE_WORD)', () => {
    expect(VA_REQUEST_FLAG).toEqual({ USE_VAD: 1, USE_WAKE_WORD: 2 });
  });
});

function fieldsOf(buffer: Buffer): number[] {
  return [...new Set(new ProtoMessage(buffer).fields.map((field) => field.field))].sort((a, b) => a - b);
}

describe('field numbers (proto_esphome.c send_* / encode functions)', () => {
  it('HelloRequest (send to us: encodeHelloRequest)', () => {
    expect(fieldsOf(encodeHelloRequest('cortecho'))).toEqual([1, 2, 3]);
  });

  it('HelloResponse (handle HELLO_REQ, line 1621)', () => {
    expect(fieldsOf(encodeHelloResponse('echo', 'hassmic 1'))).toEqual([1, 2, 3, 4]);
  });

  it('SubscribeVoiceAssistantRequest (encodeSubscribeVoiceAssistant)', () => {
    expect(fieldsOf(encodeSubscribeVoiceAssistant(true))).toEqual([1, 2]);
  });

  it('VoiceAssistantResponse (encodeVoiceAssistantResponse)', () => {
    expect(fieldsOf(encodeVoiceAssistantResponse({ port: 0, error: true }))).toEqual([2]);
  });

  it('VoiceAssistantEvent (send_va VA_EVENT; the data is name/value pairs)', () => {
    const event = encodeVoiceAssistantEvent(VA_EVENT.INTENT_END, { continue_conversation: '1' });
    expect(fieldsOf(event)).toEqual([1, 2]);
    const data = new ProtoMessage(event).repeated(2)[0];
    expect(data).toBeDefined();
    expect(fieldsOf(data as Buffer)).toEqual([1, 2]);
  });

  it('VoiceAssistantAnnounceRequest (on_announce, line 1459)', () => {
    expect(
      fieldsOf(
        encodeAnnounceRequest({ mediaId: 'a', text: 'b', preannounceMediaId: 'c', startConversation: true }),
      ),
    ).toEqual([1, 2, 3, 4]);
  });

  it('GetTimeResponse (handle GET_TIME_RESP, line 1631)', () => {
    expect(fieldsOf(encodeGetTimeResponse(1_700_000_000, 'UTC0'))).toEqual([1, 2]);
  });

  it('NoiseEncryptionSetKeyRequest (SET_KEY_REQ, line 1732)', () => {
    expect(fieldsOf(encodeSetKeyRequest('a2V5'))).toEqual([1]);
  });

  it('VoiceAssistantSetConfiguration (VA_SET_CONFIG, line 1650)', () => {
    expect(fieldsOf(encodeVoiceAssistantSetConfiguration(['a', 'b']))).toEqual([1]);
    expect(decodeVoiceAssistantSetConfiguration(encodeVoiceAssistantSetConfiguration(['a', 'b']))).toEqual([
      'a',
      'b',
    ]);
  });

  it('VoiceAssistantConfigurationResponse (send_va_config, line 1528)', () => {
    const config = {
      available: [{ id: 'computer_en', wakeWord: 'Computer', languages: ['en'] }],
      active: ['computer_en'],
      maxActive: 2,
    };
    const encoded = encodeVoiceAssistantConfiguration(config);
    expect(fieldsOf(encoded)).toEqual([1, 2, 3]);
    expect(decodeVoiceAssistantConfiguration(encoded)).toEqual(config);
  });

  it('DeviceInfoResponse (send_device_info, line 1494)', () => {
    const info = encodeDeviceInfo({
      name: 'echo-dot-2-505cd5',
      macAddress: '50:5C:D5:00:00:00',
      esphomeVersion: '2025.5.0',
      model: 'Echo Dot 2 (biscuit)',
      projectName: 'hassmic.echo-dot-2',
      projectVersion: '2026.11.08.115848',
      manufacturer: 'Amazon',
      friendlyName: 'Echo Dot 2 505cd5',
      buildTime: 'Nov  8 2026 12:00:00',
      provisionable: false,
      voiceAssistantFeatureFlags: VA_FEATURE.VOICE_ASSISTANT,
      apiEncryptionSupported: true,
    });
    expect(fieldsOf(info)).toEqual([2, 3, 4, 5, 6, 8, 9, 12, 13, 17, 19]);
  });

  it('VoiceAssistantRequest (start, line 1302): fields 1-5 with the audio settings', () => {
    const start = encodeVoiceAssistantRequest({
      start: true,
      flags: VA_REQUEST_FLAG.USE_VAD,
      wakeWordPhrase: 'Computer',
    });
    expect(fieldsOf(start)).toEqual([1, 3, 4, 5]);
    const audioSettings = new ProtoMessage(start).bytes(4);
    expect(fieldsOf(audioSettings)).toEqual([3]); // volume_multiplier, a float
  });

  it('VoiceAssistantAudio (audio / end_audio, line 1318)', () => {
    expect(fieldsOf(encodeVoiceAssistantAudio({ data: Buffer.alloc(4), end: true }))).toEqual([1, 2]);
  });

  it('VoiceAssistantAnnounceFinished (played, line 1362)', () => {
    expect(fieldsOf(encodeAnnounceFinished(true))).toEqual([1]);
  });

  it('VoiceAssistantTimerEventResponse (on_timer, line 1444): all four types', () => {
    const cases = [
      VA_TIMER_EVENT.STARTED,
      VA_TIMER_EVENT.UPDATED,
      VA_TIMER_EVENT.CANCELLED,
      VA_TIMER_EVENT.FINISHED,
    ] as const;
    for (const type of cases) {
      const encoded = encodeVoiceAssistantTimerEvent({
        type,
        id: '0123456789abcdef0123456789abcdef0123',
        name: 'pasta',
        totalSeconds: 300,
        remainingSeconds: type < 2 ? 240 : 0,
        active: type < 2,
      });
      // 1 type (0 is omitted, proto3), 2 id, 3 name, 4 total, 5 left (absent
      // when 0), 6 active (absent when false)
      expect(fieldsOf(encoded)).toEqual(
        type === VA_TIMER_EVENT.STARTED ? [2, 3, 4, 5, 6] : type < 2 ? [1, 2, 3, 4, 5, 6] : [1, 2, 3, 4],
      );
      expect(decodeVoiceAssistantTimerEvent(encoded)).toMatchObject({
        type,
        id: '0123456789abcdef0123456789abcdef0123',
        name: 'pasta',
        totalSeconds: 300,
        remainingSeconds: type < 2 ? 240 : 0,
        active: type < 2,
      });
    }
  });

  it('VoiceAssistantTimerEventResponse: an unnamed, paused timer', () => {
    const encoded = encodeVoiceAssistantTimerEvent({
      type: VA_TIMER_EVENT.UPDATED,
      id: 't1',
      name: '',
      totalSeconds: 90,
      remainingSeconds: 60,
      active: false,
    });
    expect(fieldsOf(encoded)).toEqual([1, 2, 4, 5]);
    expect(decodeVoiceAssistantTimerEvent(encoded)).toEqual({
      type: VA_TIMER_EVENT.UPDATED,
      id: 't1',
      name: '',
      totalSeconds: 90,
      remainingSeconds: 60,
      active: false,
    });
  });
});

describe('R10 Home Assistant actions and state requests (proto_esphome.c)', () => {
  it('HomeassistantServiceResponse: service, data, data_template, is_event', () => {
    const encoded = encodeHomeAssistantAction({
      service: 'assist_satellite.announce',
      data: { message: 'Dinner is ready' },
      dataTemplate: { entity_id: 'assist_satellite.kitchen', preannounce: '{{ false }}' },
      isEvent: false,
    });
    expect(fieldsOf(encoded)).toEqual([1, 2, 3]);
    expect(decodeHomeAssistantAction(encoded)).toEqual({
      service: 'assist_satellite.announce',
      data: { message: 'Dinner is ready' },
      dataTemplate: { entity_id: 'assist_satellite.kitchen', preannounce: '{{ false }}' },
      variables: {},
      isEvent: false,
    });

    const tag = encodeHomeAssistantAction({
      service: 'esphome.tag_scanned',
      data: { tag_id: 'hassmic_abc' },
      isEvent: true,
    });
    expect(fieldsOf(tag)).toEqual([1, 2, 5]);
    expect(decodeHomeAssistantAction(tag)).toMatchObject({
      service: 'esphome.tag_scanned',
      data: { tag_id: 'hassmic_abc' },
      isEvent: true,
    });
  });

  it('SubscribeHomeAssistantStateResponse (39): entity id and once', () => {
    const encoded = encodeHomeAssistantStateRequest({ entityId: 'tag.hassmic_abc', once: true });
    expect(fieldsOf(encoded)).toEqual([1, 3]);
    expect(decodeHomeAssistantStateRequest(encoded)).toEqual({
      entityId: 'tag.hassmic_abc',
      once: true,
    });
  });

  it('HomeAssistantStateResponse (40): entity id and state, no attributes', () => {
    const encoded = encodeHomeAssistantState({
      entityId: 'tag.hassmic_abc',
      state: '2026-12-05T12:00:00.000Z',
    });
    expect(fieldsOf(encoded)).toEqual([1, 2]);
    expect(decodeHomeAssistantState(encoded)).toEqual({
      entityId: 'tag.hassmic_abc',
      state: '2026-12-05T12:00:00.000Z',
    });
  });
});
