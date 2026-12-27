/** Constants and routing shared by the API, web UI, doctor and smoke harness. */

/** The Realtime model that replaces the Speech API TTS models. */
export const OPENAI_REALTIME_TTS_MODEL = 'gpt-realtime-2.1-mini';

/** Built-in Realtime voices. The Speech API-only fable/nova/onyx are not offered. */
export const OPENAI_TTS_VOICES = [
  'alloy',
  'ash',
  'ballad',
  'coral',
  'echo',
  'sage',
  'shimmer',
  'verse',
  'marin',
  'cedar',
] as const;

/** Voices that exist only on the retired Speech API, and their Realtime fallbacks. */
export const OPENAI_LEGACY_VOICE_FALLBACKS: Readonly<Record<string, string>> = {
  fable: 'ballad',
  nova: 'shimmer',
  onyx: 'ash',
};

/** Speech API models OpenAI retires on 2027-01-06 (including snapshots). */
export const RETIRED_OPENAI_TTS_MODELS: readonly string[] = [
  'tts-1',
  'tts-1-hd',
  'gpt-4o-mini-tts',
  'gpt-4o-mini-tts-2025-03-20',
  'gpt-4o-mini-tts-2025-12-15',
];

/** The default OpenAI API base URL. */
export const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';

export type OpenAiTtsRoute = {
  transport: 'realtime' | 'speech';
  /** The model sent to the selected transport. */
  model: string;
  /** The voice sent to the selected transport (Realtime fallbacks applied). */
  voice: string;
  /** The speed sent to the selected transport (Realtime clamped to 1.5). */
  speed: number;
  /** True when a stored retired model was mapped to the Realtime default. */
  legacyModel: boolean;
  /** True when a Speech-only voice was mapped to a Realtime voice. */
  legacyVoice: boolean;
  /** True when OPENAI_BASE_URL is a custom (non-default) endpoint. */
  customBaseUrl: boolean;
};

/** True for the default OpenAI endpoint, including a trailing slash. */
export function isOfficialOpenAiBaseUrl(baseUrl?: string): boolean {
  const raw = baseUrl?.trim();
  if (!raw) return true;
  try {
    const url = new URL(raw);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    return (
      url.protocol === 'https:' &&
      url.hostname === 'api.openai.com' &&
      url.port === '' &&
      path === '/v1' &&
      url.search === '' &&
      url.hash === ''
    );
  } catch {
    return false;
  }
}

export function isRealtimeTtsModel(model: string): boolean {
  return model.startsWith('gpt-realtime');
}

export function isRetiredSpeechTtsModel(model: string): boolean {
  return RETIRED_OPENAI_TTS_MODELS.includes(model);
}

export function mapRealtimeVoice(voice: string): string {
  return OPENAI_LEGACY_VOICE_FALLBACKS[voice] ?? voice;
}

export function clampRealtimeSpeed(speed: number): number {
  return Math.min(1.5, Math.max(0.25, speed));
}

/**
 * Chooses the OpenAI TTS transport from the stored model and base URL.
 *
 * Explicit `gpt-realtime-*` models always use Realtime, even behind a custom
 * gateway. On api.openai.com, retired Speech API models route to the Realtime
 * replacement so stored installs keep speaking. Every other model - including
 * retired names behind a custom OPENAI_BASE_URL - keeps the legacy
 * `/v1/audio/speech` path so OpenAI-compatible servers keep working.
 */
export function resolveOpenAiTtsRoute(
  baseUrl: string | undefined,
  tts: { model: string; voice: string; speed: number },
): OpenAiTtsRoute {
  const customBaseUrl = !isOfficialOpenAiBaseUrl(baseUrl);
  const realtimeModel = isRealtimeTtsModel(tts.model);
  const mappedRetired = !customBaseUrl && isRetiredSpeechTtsModel(tts.model);

  if (realtimeModel || mappedRetired) {
    const mappedVoice = mapRealtimeVoice(tts.voice);
    return {
      transport: 'realtime',
      model: realtimeModel ? tts.model : OPENAI_REALTIME_TTS_MODEL,
      voice: mappedVoice,
      speed: clampRealtimeSpeed(tts.speed),
      legacyModel: mappedRetired,
      legacyVoice: mappedVoice !== tts.voice,
      customBaseUrl,
    };
  }

  return {
    transport: 'speech',
    model: tts.model,
    voice: tts.voice,
    speed: tts.speed,
    legacyModel: false,
    legacyVoice: false,
    customBaseUrl,
  };
}
