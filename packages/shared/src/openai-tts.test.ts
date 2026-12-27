import { describe, expect, it } from 'vitest';
import {
  clampRealtimeSpeed,
  isOfficialOpenAiBaseUrl,
  mapRealtimeVoice,
  OPENAI_REALTIME_TTS_MODEL,
  resolveOpenAiTtsRoute,
} from './openai-tts.ts';

const tts = (overrides: Partial<{ model: string; voice: string; speed: number }> = {}) => ({
  model: 'gpt-realtime-2.1-mini',
  voice: 'marin',
  speed: 1,
  ...overrides,
});

describe('OpenAI TTS routing', () => {
  it('recognises the official endpoint, with an optional slash', () => {
    expect(isOfficialOpenAiBaseUrl(undefined)).toBe(true);
    expect(isOfficialOpenAiBaseUrl('')).toBe(true);
    expect(isOfficialOpenAiBaseUrl('https://api.openai.com/v1')).toBe(true);
    expect(isOfficialOpenAiBaseUrl('https://api.openai.com/v1/')).toBe(true);
    expect(isOfficialOpenAiBaseUrl('http://127.0.0.1:8080/v1')).toBe(false);
    expect(isOfficialOpenAiBaseUrl('https://gateway.example/v1')).toBe(false);
  });

  it('routes gpt-realtime models to Realtime everywhere, clamping speed and voices', () => {
    const route = resolveOpenAiTtsRoute('http://gateway:8080/v1', tts({ voice: 'nova', speed: 2 }));
    expect(route).toMatchObject({
      transport: 'realtime',
      model: 'gpt-realtime-2.1-mini',
      voice: 'shimmer',
      speed: 1.5,
      legacyModel: false,
      legacyVoice: true,
      customBaseUrl: true,
    });
  });

  it('maps retired Speech models on api.openai.com to the Realtime replacement', () => {
    for (const model of [
      'tts-1',
      'tts-1-hd',
      'gpt-4o-mini-tts',
      'gpt-4o-mini-tts-2025-03-20',
      'gpt-4o-mini-tts-2025-12-15',
    ]) {
      expect(resolveOpenAiTtsRoute(undefined, tts({ model, voice: 'fable', speed: 0.5 }))).toMatchObject({
        transport: 'realtime',
        model: OPENAI_REALTIME_TTS_MODEL,
        voice: 'ballad',
        speed: 0.5,
        legacyModel: true,
        legacyVoice: true,
      });
    }
  });

  it('keeps retired names and custom models on /v1/audio/speech for a custom base URL', () => {
    expect(
      resolveOpenAiTtsRoute('http://gateway:8080/v1', tts({ model: 'tts-1', voice: 'onyx', speed: 2 })),
    ).toMatchObject({
      transport: 'speech',
      model: 'tts-1',
      voice: 'onyx',
      speed: 2,
      legacyModel: false,
      legacyVoice: false,
      customBaseUrl: true,
    });
    expect(
      resolveOpenAiTtsRoute(undefined, tts({ model: 'my-speech-model', voice: 'nova', speed: 2 })),
    ).toMatchObject({
      transport: 'speech',
      model: 'my-speech-model',
      voice: 'nova',
      speed: 2,
      customBaseUrl: false,
    });
  });

  it('has the documented fallbacks and clamp bounds', () => {
    expect(mapRealtimeVoice('fable')).toBe('ballad');
    expect(mapRealtimeVoice('nova')).toBe('shimmer');
    expect(mapRealtimeVoice('onyx')).toBe('ash');
    expect(mapRealtimeVoice('cedar')).toBe('cedar');
    expect(clampRealtimeSpeed(0.1)).toBe(0.25);
    expect(clampRealtimeSpeed(2)).toBe(1.5);
  });
});
