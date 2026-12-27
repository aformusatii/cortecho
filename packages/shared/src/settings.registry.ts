import { z } from 'zod';
import { isPrivateIpv4 } from './ip.ts';
import { OPENAI_REALTIME_TTS_MODEL, OPENAI_TTS_VOICES } from './openai-tts.ts';

// ---------------------------------------------------------------------------
// The single description of every setting: the API validates with it and the
// web UI renders its forms from it. A new setting means one descriptor here
// plus the code that reads it (see AGENTS.md "New setting").
//
// Values are flat ('tts.voice'); buildSettings() turns a resolved map into the
// nested Settings object the API uses.
// ---------------------------------------------------------------------------

export const SETTING_SECTIONS = [
  'assistant',
  'understanding',
  'thinking',
  'voice',
  'conversation',
  'listening',
  'timing',
  'network',
  'providers',
  'advanced',
] as const;
export type SectionId = (typeof SETTING_SECTIONS)[number];

export const SETTINGS_SECTION_LABELS: Record<SectionId, string> = {
  assistant: 'Assistant',
  understanding: 'Understanding',
  thinking: 'Thinking',
  voice: 'Voice',
  conversation: 'Conversation',
  listening: 'Listening',
  timing: 'Timing',
  network: 'Network',
  providers: 'Providers',
  advanced: 'Advanced',
};

/** The two audio stages can each use either provider; thinking stays OpenAI. */
export const VOICE_PROVIDERS = ['openai', 'elevenlabs'] as const;
export type VoiceProvider = (typeof VOICE_PROVIDERS)[number];

export const ELEVENLABS_TTS_MODELS = [
  'eleven_flash_v2_5',
  'eleven_turbo_v2_5',
  'eleven_multilingual_v2',
  'eleven_v4',
  'eleven_v4_turbo',
] as const;

/** Models ElevenLabs has deprecated: stored values still validate and display. */
export const ELEVENLABS_DEPRECATED_TTS_MODELS = ['eleven_turbo_v2_5'] as const;

/** Picker suggestions: deprecated models are omitted in favour of eleven_flash_v2_5. */
export const ELEVENLABS_TTS_MODEL_OPTIONS = ELEVENLABS_TTS_MODELS.filter(
  (model) => !(ELEVENLABS_DEPRECATED_TTS_MODELS as readonly string[]).includes(model),
);

export const ELEVENLABS_STT_MODELS = ['scribe_v3', 'scribe_v2'] as const;

/** Premade "George": available on every ElevenLabs account. */
export const DEFAULT_ELEVENLABS_VOICE_ID = 'JBFqnCBsd6RMkjVDRZzb';

export type SettingControl =
  | 'text'
  | 'textarea'
  | 'number'
  | 'slider'
  | 'select'
  | 'combobox'
  | 'tags'
  | 'switch';

export type SettingUnit = 'ms' | 's' | 'dB' | '×' | 'tokens' | 'chars';

export type SettingDescriptor = {
  /** Dotted key, e.g. 'tts.voice'. */
  key: string;
  section: SectionId;
  label: string;
  /** One or two sentences, shown under the field. */
  help: string;
  schema: z.ZodType;
  default: unknown;
  control: SettingControl;
  unit?: SettingUnit;
  /** number/slider: the bounds and step the form renders (they agree with `schema`). */
  min?: number;
  max?: number;
  step?: number;
  /** text/textarea: the schema's character limit, so the field can stop typing there. */
  maxLength?: number;
  /** select: the allowed values; combobox: suggestions. */
  options?: readonly string[];
  /** select: display labels for option values (e.g. openai → OpenAI). */
  optionLabels?: Record<string, string>;
  suggestFrom?: 'openai-models' | 'elevenlabs-models' | 'elevenlabs-voices';
  /**
   * Rendered only while another setting has this value (the selected provider).
   * The value is kept, not cleared, when the field is hidden.
   */
  showWhen?: { key: string; equals: string };
  /** May be overridden per Echo (devices.overrides). */
  perEcho: boolean;
  /** Write-only: the API returns hasKey, never the value. */
  secret?: boolean;
  applies: 'next-turn' | 'next-connect';
  advanced?: boolean;
  /** Stored and validated, but rendered by a dedicated screen (connectors). */
  hidden?: boolean;
  /** The old environment variable, for the one-time import. */
  env?: string;
};

/**
 * Layer 1 is the owner's own text: the household, place and people. The
 * built-in behaviour (identity, answer rules, tool policies) is layer 2 in
 * code, so the default here is empty. The import fills it from SystemPrompt.md.
 */
export const DEFAULT_HOUSEHOLD_PROMPT = '';

export const DEFAULT_APOLOGY_TEXT = 'Sorry, something went wrong. Please try again.';

export const REASONING_EFFORTS = ['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh'] as const;
export type ReasoningEffortSetting = (typeof REASONING_EFFORTS)[number];

export const FOLLOW_UP_MODES = ['tool', 'question', 'always', 'never'] as const;
export type FollowUpMode = (typeof FOLLOW_UP_MODES)[number];

const localeOptions = ['en-GB', 'en-US', 'ro-MD', 'ro-RO', 'ru-RU', 'de-DE', 'fr-FR'] as const;

/**
 * How the Echos reach this app on the LAN (spec §8.1). Empty is allowed (the
 * Echo link's local address is the fallback); otherwise an http(s) URL with no
 * path, query or fragment. A public IPv4 literal is refused: a reply URL must
 * never point outside the local network. A host name is accepted (it may be a
 * LAN-only name the owner set up).
 */
const replyBaseUrlSchema = z
  .string()
  .trim()
  .max(300, 'Use at most 300 characters.')
  .transform((value, ctx) => {
    const trimmed = value.replace(/\/+$/, '');
    if (trimmed === '') return '';
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      ctx.addIssue({
        code: 'custom',
        message: 'Use a full address, for example http://192.168.1.10:3000.',
      });
      return z.NEVER;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      ctx.addIssue({
        code: 'custom',
        message: 'Use a full address, for example http://192.168.1.10:3000.',
      });
      return z.NEVER;
    }
    if ((url.pathname !== '' && url.pathname !== '/') || url.search !== '' || url.hash !== '') {
      ctx.addIssue({
        code: 'custom',
        message: 'Use only the address, with no path, for example http://192.168.1.10:3000.',
      });
      return z.NEVER;
    }
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(url.hostname) && !isPrivateIpv4(url.hostname)) {
      ctx.addIssue({ code: 'custom', message: "Use this computer's address on your network." });
      return z.NEVER;
    }
    return trimmed;
  });

const settings: readonly SettingDescriptor[] = [
  // --- Assistant ------------------------------------------------------------
  {
    key: 'assistant.householdPrompt',
    section: 'assistant',
    label: 'Household prompt',
    help: 'The assistant’s base instructions for every Echo: who it is, the home, its city and conventions, who lives here, how to answer. Each Echo can add its own text on its page. Changes apply to the next request.',
    schema: z.string().max(12000),
    maxLength: 12000,
    default: DEFAULT_HOUSEHOLD_PROMPT,
    control: 'textarea',
    unit: 'chars',
    perEcho: false,
    applies: 'next-turn',
  },
  {
    key: 'assistant.locale',
    section: 'assistant',
    label: 'Locale',
    help: 'Language and formatting of dates, times and numbers the assistant is told about.',
    schema: z.string().min(2).max(20),
    default: 'en-US',
    control: 'select',
    options: localeOptions,
    perEcho: false,
    applies: 'next-turn',
    env: 'AGENT_LOCALE',
  },
  {
    key: 'assistant.timeZone',
    section: 'assistant',
    label: 'Time zone',
    help: 'IANA zone of the home. The Echoes set their clocks from it, and every answer gets the local date and time.',
    schema: z.string().min(1).max(64),
    default: 'UTC',
    control: 'combobox',
    perEcho: false,
    applies: 'next-turn',
    env: 'TZ',
  },
  {
    key: 'assistant.sessionIdleMinutes',
    section: 'assistant',
    label: 'Conversation idle time',
    help: 'A conversation is forgotten after this much silence.',
    schema: z.number().int().min(0).max(1440),
    min: 0,
    max: 1440,
    step: 1,
    default: 5,
    control: 'number',
    perEcho: false,
    applies: 'next-turn',
    env: 'SESSION_IDLE_MINUTES',
  },
  {
    key: 'assistant.apologyText',
    section: 'assistant',
    label: 'Apology',
    help: 'Said when a request fails before any answer.',
    schema: z.string().min(1).max(500),
    maxLength: 500,
    default: DEFAULT_APOLOGY_TEXT,
    control: 'text',
    perEcho: false,
    applies: 'next-turn',
    env: 'APOLOGY_TEXT',
  },
  // --- Understanding --------------------------------------------------------
  {
    key: 'stt.provider',
    section: 'understanding',
    label: 'Speech-to-text provider',
    help: 'Which service turns this Echo’s recorded requests into text. Thinking always uses OpenAI.',
    schema: z.enum(VOICE_PROVIDERS),
    default: 'openai',
    control: 'select',
    options: VOICE_PROVIDERS,
    optionLabels: { openai: 'OpenAI', elevenlabs: 'ElevenLabs' },
    perEcho: true,
    applies: 'next-turn',
  },
  {
    key: 'stt.model',
    section: 'understanding',
    label: 'Speech-to-text model',
    help: 'The OpenAI model that turns this Echo’s recorded requests into text.',
    schema: z.string().min(1).max(100),
    default: 'gpt-transcribe',
    control: 'combobox',
    suggestFrom: 'openai-models',
    perEcho: true,
    applies: 'next-turn',
    showWhen: { key: 'stt.provider', equals: 'openai' },
    env: 'STT_MODEL',
  },
  {
    key: 'stt.elevenlabsModel',
    section: 'understanding',
    label: 'ElevenLabs transcription model',
    help: 'Scribe v3 is the newest and most accurate; Scribe v2 is still available.',
    schema: z.string().min(1).max(100),
    default: 'scribe_v3',
    control: 'combobox',
    options: ELEVENLABS_STT_MODELS,
    perEcho: true,
    applies: 'next-turn',
    showWhen: { key: 'stt.provider', equals: 'elevenlabs' },
  },
  {
    key: 'stt.languages',
    section: 'understanding',
    label: 'Languages',
    help: 'ISO-639-1 hints for recognition (e.g. en, ro). Empty = detect automatically. OpenAI takes them all; ElevenLabs uses the first and, on Scribe v3, the rest as secondary languages.',
    schema: z.array(z.string().regex(/^[a-z]{2}$/)).max(10),
    default: [],
    control: 'tags',
    perEcho: true,
    applies: 'next-turn',
    env: 'STT_LANGUAGES',
  },
  {
    key: 'stt.prompt',
    section: 'understanding',
    label: 'Recognition hints',
    help: 'Names, places and jargon the OpenAI transcriber should expect.',
    schema: z.string().max(1000),
    maxLength: 1000,
    default: '',
    control: 'textarea',
    perEcho: true,
    applies: 'next-turn',
    showWhen: { key: 'stt.provider', equals: 'openai' },
    env: 'STT_PROMPT',
  },
  {
    key: 'stt.eagerSilenceMs',
    section: 'listening',
    label: 'Start transcribing early',
    help: 'Transcription starts after this much silence, before the end of the utterance is decided. 0 = wait for the end.',
    schema: z.number().int().min(0).max(5000),
    min: 0,
    max: 5000,
    step: 100,
    default: 300,
    control: 'number',
    unit: 'ms',
    perEcho: false,
    applies: 'next-turn',
    advanced: true,
    env: 'STT_EAGER_SILENCE_MS',
  },
  {
    key: 'stt.wakeSoundSkipMs',
    section: 'understanding',
    label: 'Skip the Echo’s wake sound when retrying',
    help: 'The Echo’s own ~650 ms chime is captured at the start of every request, and gpt-transcribe can return nothing for such a clip. When an attempt returns nothing, retry it without the first 650 ms of live audio. 0 = no such retry (the other retry still runs).',
    schema: z.number().int().min(0).max(3000),
    min: 0,
    max: 3000,
    step: 50,
    default: 650,
    control: 'number',
    unit: 'ms',
    perEcho: false,
    applies: 'next-turn',
    env: 'STT_WAKE_SOUND_SKIP_MS',
  },
  {
    key: 'stt.retryOnEmpty',
    section: 'understanding',
    label: 'Retry an empty transcript',
    help: 'When speech was heard but the transcriber returned nothing, try once more, then once without the Echo’s wake sound. At most two extra calls, only for a request that was about to fail. Off = end quietly as before.',
    schema: z.boolean(),
    default: true,
    control: 'switch',
    perEcho: false,
    applies: 'next-turn',
    advanced: true,
    env: 'STT_RETRY_ON_EMPTY',
  },
  // --- Thinking -------------------------------------------------------------
  {
    key: 'agent.model',
    section: 'thinking',
    label: 'Model',
    help: 'The model that answers and calls the tools.',
    schema: z.string().min(1).max(100),
    default: 'gpt-5.4-mini',
    control: 'combobox',
    suggestFrom: 'openai-models',
    perEcho: false,
    applies: 'next-turn',
    env: 'AGENT_MODEL',
  },
  {
    key: 'agent.reasoningEffort',
    section: 'thinking',
    label: 'Reasoning effort',
    help: 'How long the model may think. “default” lets it decide.',
    schema: z.enum(REASONING_EFFORTS),
    default: 'low',
    control: 'select',
    options: REASONING_EFFORTS,
    perEcho: false,
    applies: 'next-turn',
    env: 'AGENT_REASONING_EFFORT',
  },
  {
    key: 'agent.webSearch',
    section: 'thinking',
    label: 'Web search',
    help: 'Lets the model search the web for facts it does not know.',
    schema: z.boolean(),
    default: true,
    control: 'switch',
    perEcho: false,
    applies: 'next-turn',
    env: 'AGENT_WEB_SEARCH_ENABLED',
  },
  {
    key: 'agent.maxOutputTokens',
    section: 'thinking',
    label: 'Maximum answer length',
    help: 'Upper bound on the output tokens of one model response. Reasoning and web-search queries count too, not only the spoken words, so a low cap cuts off search answers. This is a safety cap.',
    schema: z.number().int().min(16).max(16000),
    min: 16,
    max: 16000,
    step: 1,
    // 600 cut off a web-search turn on 2026-11-15 (status "incomplete"):
    // reasoning and search queries used up the budget before the answer.
    default: 2000,
    control: 'number',
    unit: 'tokens',
    perEcho: false,
    applies: 'next-turn',
    env: 'AGENT_MAX_OUTPUT_TOKENS',
  },
  {
    key: 'agent.maxToolRounds',
    section: 'thinking',
    label: 'Maximum tool rounds',
    help: 'How many rounds of tool calls the model may make before it has to answer.',
    schema: z.number().int().min(1).max(10),
    min: 1,
    max: 10,
    step: 1,
    default: 4,
    control: 'number',
    perEcho: false,
    applies: 'next-turn',
    env: 'AGENT_MAX_TOOL_ROUNDS',
  },
  {
    key: 'connectors.enabled',
    section: 'thinking',
    label: 'Connected services',
    help: 'Offer the tools of connected services (Settings → Connectors) to the agent. Off = no connector tools for anyone.',
    schema: z.boolean(),
    default: true,
    control: 'switch',
    perEcho: false,
    applies: 'next-turn',
  },
  {
    key: 'connectors.disabled',
    section: 'thinking',
    label: 'Disabled connectors',
    help: 'Connectors this Echo may not use. Edit the list on the Echo’s Connectors tab.',
    schema: z.array(z.string().regex(/^[a-z][a-z0-9]{1,15}$/)).max(50),
    default: [],
    control: 'tags',
    perEcho: true,
    applies: 'next-turn',
    hidden: true,
  },
  {
    key: 'connectors.confirmWindowS',
    section: 'thinking',
    label: 'Confirmation window',
    help: 'How long a “confirm by voice” request stays valid while the user answers yes or no.',
    schema: z.number().int().min(10).max(600),
    min: 10,
    max: 600,
    step: 5,
    default: 60,
    control: 'number',
    unit: 's',
    perEcho: false,
    applies: 'next-turn',
  },
  // --- Voice ----------------------------------------------------------------
  {
    key: 'tts.provider',
    section: 'voice',
    label: 'Text-to-speech provider',
    help: 'Which service speaks this Echo’s answers. The voice, model and sample rate below follow this choice.',
    schema: z.enum(VOICE_PROVIDERS),
    default: 'openai',
    control: 'select',
    options: VOICE_PROVIDERS,
    optionLabels: { openai: 'OpenAI', elevenlabs: 'ElevenLabs' },
    perEcho: true,
    applies: 'next-turn',
  },
  {
    key: 'tts.model',
    section: 'voice',
    label: 'Text-to-speech model',
    help: 'The OpenAI model that speaks this Echo’s answers. On api.openai.com, pre-Realtime models (tts-1, tts-1-hd, gpt-4o-mini-tts and its snapshots) are retired and are spoken with gpt-realtime-2.1-mini instead. With a custom OPENAI_BASE_URL, only gpt-realtime-* models use the Realtime WebSocket; other names use /v1/audio/speech.',
    schema: z.string().min(1).max(100),
    default: OPENAI_REALTIME_TTS_MODEL,
    control: 'combobox',
    suggestFrom: 'openai-models',
    perEcho: true,
    applies: 'next-turn',
    showWhen: { key: 'tts.provider', equals: 'openai' },
    env: 'TTS_MODEL',
  },
  {
    key: 'tts.voice',
    section: 'voice',
    label: 'Voice',
    help: 'The OpenAI voice every Echo uses unless it has its own. Stored fable, nova and onyx play as ballad, shimmer and ash on the Realtime API.',
    schema: z.string().min(1).max(50),
    default: 'marin',
    control: 'combobox',
    options: OPENAI_TTS_VOICES,
    perEcho: true,
    applies: 'next-turn',
    showWhen: { key: 'tts.provider', equals: 'openai' },
    env: 'TTS_VOICE',
  },
  {
    key: 'tts.elevenlabsModel',
    section: 'voice',
    label: 'ElevenLabs model',
    help: 'Eleven Flash v2.5 is recommended and has the lowest latency. Turbo v2.5 is deprecated; existing values still work. v4 models ignore speed and use stability instead.',
    schema: z.string().min(1).max(100),
    default: 'eleven_flash_v2_5',
    control: 'combobox',
    options: ELEVENLABS_TTS_MODEL_OPTIONS,
    suggestFrom: 'elevenlabs-models',
    perEcho: true,
    applies: 'next-turn',
    showWhen: { key: 'tts.provider', equals: 'elevenlabs' },
  },
  {
    key: 'tts.elevenlabsVoiceId',
    section: 'voice',
    label: 'ElevenLabs voice',
    help: 'Pick an ElevenLabs voice by name, or paste a voice id.',
    schema: z.string().min(1).max(100),
    default: DEFAULT_ELEVENLABS_VOICE_ID,
    control: 'combobox',
    suggestFrom: 'elevenlabs-voices',
    perEcho: true,
    applies: 'next-turn',
    showWhen: { key: 'tts.provider', equals: 'elevenlabs' },
  },
  {
    key: 'tts.elevenlabsStability',
    section: 'voice',
    label: 'ElevenLabs stability',
    help: 'Lower is more expressive, higher is steadier.',
    schema: z.number().min(0).max(1),
    min: 0,
    max: 1,
    step: 0.05,
    default: 0.5,
    control: 'slider',
    perEcho: true,
    applies: 'next-turn',
    showWhen: { key: 'tts.provider', equals: 'elevenlabs' },
  },
  {
    key: 'tts.speed',
    section: 'voice',
    label: 'Speed',
    help: 'Speaking rate. Below 1 is slower, above 1 faster. OpenAI is clamped to 1.5 and ElevenLabs to 0.7 to 1.2.',
    schema: z.number().min(0.5).max(2),
    min: 0.5,
    max: 2,
    step: 0.05,
    default: 1,
    control: 'slider',
    unit: '×',
    perEcho: true,
    applies: 'next-turn',
    env: 'TTS_SPEED',
  },
  {
    key: 'tts.instructions',
    section: 'voice',
    label: 'Voice instructions',
    help: 'Style guidance for the OpenAI voice (tone, pace, warmth). It changes only how the voice sounds, never the words read. ElevenLabs has no equivalent.',
    schema: z.string().max(1000),
    maxLength: 1000,
    default: 'Speak clearly, warmly and at a natural pace.',
    control: 'textarea',
    perEcho: true,
    applies: 'next-turn',
    showWhen: { key: 'tts.provider', equals: 'openai' },
    env: 'TTS_INSTRUCTIONS',
  },
  {
    key: 'tts.outputRate',
    section: 'voice',
    label: 'Output sample rate',
    help: 'Resample the reply audio. 0 = leave the provider’s 24 kHz unchanged; hassmic resamples anyway.',
    schema: z.number().int().min(0).max(48000),
    default: 0,
    control: 'select',
    options: ['0', '16000', '22050', '24000', '48000'],
    perEcho: false,
    applies: 'next-turn',
    advanced: true,
    env: 'TTS_OUTPUT_RATE',
  },
  // --- Conversation ---------------------------------------------------------
  {
    key: 'followUp.mode',
    section: 'conversation',
    label: 'Follow-up',
    help: 'When the Echo keeps listening after an answer without the wake word: the model asks (tool), only on a question mark (question), always, or never.',
    schema: z.enum(FOLLOW_UP_MODES),
    default: 'tool',
    control: 'select',
    options: FOLLOW_UP_MODES,
    perEcho: true,
    applies: 'next-turn',
    env: 'FOLLOW_UP_MODE',
  },
  {
    key: 'followUp.questionMarkFallback',
    section: 'conversation',
    label: 'Listen after a question mark',
    help: 'In tool mode, also listen when the answer ends with a question mark.',
    schema: z.boolean(),
    default: false,
    control: 'switch',
    perEcho: false,
    applies: 'next-turn',
    env: 'FOLLOW_UP_QUESTION_MARK_FALLBACK',
  },
  {
    key: 'followUp.minWaitMs',
    section: 'conversation',
    label: 'Shortest wait',
    help: 'Lower bound of the wait the model may pick for an answer.',
    schema: z.number().int().min(1000).max(20000),
    min: 1000,
    max: 20000,
    step: 500,
    default: 4000,
    control: 'slider',
    unit: 'ms',
    perEcho: false,
    applies: 'next-turn',
    env: 'FOLLOW_UP_MIN_WAIT_MS',
  },
  {
    key: 'followUp.maxWaitMs',
    section: 'conversation',
    label: 'Longest wait',
    help: 'Upper bound of the wait. hassmic stops listening after 30 s, so this stays at 20 s or less.',
    schema: z.number().int().min(1000).max(20000),
    min: 1000,
    max: 20000,
    step: 500,
    default: 20000,
    control: 'slider',
    unit: 'ms',
    perEcho: true,
    applies: 'next-turn',
    env: 'FOLLOW_UP_MAX_WAIT_MS',
  },
  // --- Listening ------------------------------------------------------------
  {
    key: 'vad.minSpeechDb',
    section: 'listening',
    label: 'Silence threshold',
    help: 'Frames quieter than this never count as speech.',
    schema: z.number().min(-80).max(-20),
    min: -80,
    max: -20,
    step: 1,
    default: -50,
    control: 'slider',
    unit: 'dB',
    perEcho: true,
    applies: 'next-turn',
    env: 'VAD_MIN_SPEECH_DB',
  },
  {
    key: 'vad.speechMarginDb',
    section: 'listening',
    label: 'Margin above noise',
    help: 'A frame counts as speech when it is this many dB above the room’s noise floor.',
    schema: z.number().min(3).max(30),
    min: 3,
    max: 30,
    step: 1,
    default: 12,
    control: 'slider',
    unit: 'dB',
    perEcho: true,
    applies: 'next-turn',
    env: 'VAD_SPEECH_MARGIN_DB',
  },
  {
    key: 'vad.minSpeechMs',
    section: 'listening',
    label: 'Shortest speech',
    help: 'Speech must last this long before the request counts as spoken.',
    schema: z.number().int().min(0).max(2000),
    min: 0,
    max: 2000,
    step: 10,
    default: 150,
    control: 'number',
    unit: 'ms',
    perEcho: false,
    applies: 'next-turn',
    env: 'VAD_MIN_SPEECH_MS',
  },
  {
    key: 'vad.endSilenceMs',
    section: 'listening',
    label: 'End silence',
    help: 'Silence after speech that ends the request. Lower is faster; too low cuts a pause between sentences.',
    schema: z.number().int().min(100).max(2000),
    min: 100,
    max: 2000,
    step: 50,
    default: 800,
    control: 'slider',
    unit: 'ms',
    perEcho: true,
    applies: 'next-turn',
    env: 'VAD_END_SILENCE_MS',
  },
  {
    key: 'vad.noSpeechTimeoutMs',
    section: 'listening',
    label: 'Wait for speech',
    help: 'Give up when nobody starts speaking for this long.',
    schema: z.number().int().min(500).max(20000),
    min: 500,
    max: 20000,
    step: 500,
    default: 8000,
    control: 'slider',
    unit: 'ms',
    perEcho: true,
    applies: 'next-turn',
    env: 'VAD_NO_SPEECH_TIMEOUT_MS',
  },
  {
    key: 'vad.maxUtteranceMs',
    section: 'listening',
    label: 'Longest request',
    help: 'Hard cap on one spoken request.',
    schema: z.number().int().min(1000).max(25000),
    min: 1000,
    max: 25000,
    step: 500,
    default: 15000,
    control: 'slider',
    unit: 'ms',
    perEcho: false,
    applies: 'next-turn',
    env: 'VAD_MAX_UTTERANCE_MS',
  },
  // --- Timing ---------------------------------------------------------------
  {
    key: 'reply.prebufferMs',
    section: 'timing',
    label: 'Reply pre-buffer',
    help: 'Audio held back before the Echo is given the reply URL, so playback starts without a gap.',
    schema: z.number().int().min(0).max(2000),
    min: 0,
    max: 2000,
    step: 50,
    default: 400,
    control: 'slider',
    unit: 'ms',
    perEcho: true,
    applies: 'next-turn',
    env: 'REPLY_PREBUFFER_MS',
  },
  {
    key: 'pipeline.turnDeadlineMs',
    section: 'timing',
    label: 'Turn deadline',
    help: 'If no answer has reached the Echo this long after speech ends, the turn is aborted with an apology.',
    schema: z.number().int().min(5000).max(60000),
    min: 5000,
    max: 60000,
    step: 1000,
    default: 24000,
    control: 'number',
    unit: 'ms',
    perEcho: false,
    applies: 'next-turn',
    env: 'TURN_DEADLINE_MS',
  },
  // --- Network --------------------------------------------------------------
  {
    key: 'network.replyBaseUrl',
    section: 'network',
    label: 'Reply address',
    help: 'How your Echos reach Cortecho on your network, for example http://192.168.1.10:3000. Every spoken answer is downloaded from here, so it must be a LAN address, not a public URL.',
    schema: replyBaseUrlSchema,
    default: '',
    control: 'text',
    perEcho: false,
    applies: 'next-turn',
    env: 'REPLY_AUDIO_BASE_URL',
  },
  // --- Providers ------------------------------------------------------------
  {
    key: 'openai.apiKey',
    section: 'providers',
    label: 'OpenAI API key',
    help: 'The account key. Thinking always needs it; it also covers understanding and the voice when they are set to OpenAI. It is never shown again after saving; enter a new one to replace it.',
    schema: z.string().min(1).max(200).nullable(),
    default: null,
    control: 'text',
    perEcho: false,
    secret: true,
    applies: 'next-turn',
    env: 'OPENAI_API_KEY',
  },
  {
    key: 'openai.timeoutMs',
    section: 'providers',
    label: 'OpenAI timeout',
    help: 'Per-request timeout for OpenAI calls (understanding, thinking and the OpenAI voice).',
    schema: z.number().int().min(1000).max(120000),
    min: 1000,
    max: 120000,
    step: 1000,
    default: 20000,
    control: 'number',
    unit: 'ms',
    perEcho: false,
    applies: 'next-turn',
    env: 'OPENAI_TIMEOUT_MS',
  },
  {
    key: 'elevenlabs.apiKey',
    section: 'providers',
    label: 'ElevenLabs API key',
    help: 'The account key. It is never sent anywhere except to ElevenLabs and is never shown again after saving; enter a new one to replace it.',
    schema: z.string().min(1).max(200).nullable(),
    default: null,
    control: 'text',
    perEcho: false,
    secret: true,
    applies: 'next-turn',
  },
  {
    key: 'elevenlabs.timeoutMs',
    section: 'providers',
    label: 'ElevenLabs timeout',
    help: 'Per-request timeout for ElevenLabs calls (understanding and the voice).',
    schema: z.number().int().min(1000).max(120000),
    min: 1000,
    max: 120000,
    step: 1000,
    default: 20000,
    control: 'number',
    unit: 'ms',
    perEcho: false,
    applies: 'next-turn',
  },
  // --- Advanced -------------------------------------------------------------
  {
    key: 'echo.duplicateWakeWindowMs',
    section: 'advanced',
    label: 'Duplicate wake window',
    help: 'Two Echos answering the same wake word within this window: the later run is ended quietly. 0 = off.',
    schema: z.number().int().min(0).max(10000),
    min: 0,
    max: 10000,
    step: 100,
    default: 2000,
    control: 'number',
    unit: 'ms',
    perEcho: false,
    applies: 'next-turn',
    advanced: true,
  },
  {
    key: 'echo.reconnectMinMs',
    section: 'advanced',
    label: 'Reconnect delay (min)',
    help: 'Shortest wait before reconnecting a dropped link.',
    schema: z.number().int().min(100).max(60000),
    min: 100,
    max: 60000,
    step: 100,
    default: 1000,
    control: 'number',
    unit: 'ms',
    perEcho: false,
    applies: 'next-connect',
    advanced: true,
    env: 'ECHO_RECONNECT_MIN_MS',
  },
  {
    key: 'echo.reconnectMaxMs',
    section: 'advanced',
    label: 'Reconnect delay (max)',
    help: 'Longest wait before reconnecting a dropped link (the backoff doubles up to this).',
    schema: z.number().int().min(100).max(60000),
    min: 100,
    max: 60000,
    step: 100,
    default: 30000,
    control: 'number',
    unit: 'ms',
    perEcho: false,
    applies: 'next-connect',
    advanced: true,
    env: 'ECHO_RECONNECT_MAX_MS',
  },
  {
    key: 'echo.pingIntervalMs',
    section: 'advanced',
    label: 'Ping interval',
    help: 'How often an idle link is checked with a ping.',
    schema: z.number().int().min(500).max(120000),
    min: 500,
    max: 120000,
    step: 500,
    default: 10000,
    control: 'number',
    unit: 'ms',
    perEcho: false,
    applies: 'next-connect',
    advanced: true,
    env: 'ECHO_PING_INTERVAL_MS',
  },
  {
    key: 'echo.pingTimeoutMs',
    section: 'advanced',
    label: 'Ping timeout',
    help: 'No answer to a ping for this long means the link is dead and is reconnected.',
    schema: z.number().int().min(1000).max(180000),
    min: 1000,
    max: 180000,
    step: 500,
    default: 25000,
    control: 'number',
    unit: 'ms',
    perEcho: false,
    applies: 'next-connect',
    advanced: true,
    env: 'ECHO_PING_TIMEOUT_MS',
  },
  {
    key: 'echo.playedGraceMs',
    section: 'advanced',
    label: 'Playback grace',
    help: 'Extra time to wait for the Echo’s “played” report, on top of the audio’s length.',
    schema: z.number().int().min(500).max(60000),
    min: 500,
    max: 60000,
    step: 500,
    default: 8000,
    control: 'number',
    unit: 'ms',
    perEcho: false,
    applies: 'next-turn',
    advanced: true,
    env: 'ECHO_PLAYED_GRACE_MS',
  },
];

export const SETTING_DESCRIPTORS: readonly SettingDescriptor[] = settings;

export const SETTING_BY_KEY: ReadonlyMap<string, SettingDescriptor> = new Map(
  settings.map((descriptor) => [descriptor.key, descriptor]),
);

/** The built-in defaults, flat. */
export const DEFAULT_SETTINGS: Readonly<Record<string, unknown>> = Object.freeze(
  Object.fromEntries(settings.map((descriptor) => [descriptor.key, descriptor.default])),
);

export const SECRET_SETTING_KEYS: readonly string[] = settings
  .filter((descriptor) => descriptor.secret === true)
  .map((descriptor) => descriptor.key);

export function isSecretSetting(key: string): boolean {
  return SETTING_BY_KEY.get(key)?.secret === true;
}

/** The descriptor's options as values (selects render strings; numbers convert). */
export function settingOptions(descriptor: SettingDescriptor): readonly string[] {
  return descriptor.options ?? [];
}

// ---------------------------------------------------------------------------
// The resolved settings, as the API uses them.
// ---------------------------------------------------------------------------

export type Settings = {
  assistant: {
    householdPrompt: string;
    locale: string;
    timeZone: string;
    sessionIdleMinutes: number;
    apologyText: string;
  };
  stt: {
    provider: VoiceProvider;
    model: string;
    elevenlabsModel: string;
    languages: string[];
    prompt: string;
    eagerSilenceMs: number;
    /** Audio dropped from the start of the retry clip (the Echo's wake chime); 0 = no such retry. */
    wakeSoundSkipMs: number;
    retryOnEmpty: boolean;
  };
  agent: {
    model: string;
    reasoningEffort: ReasoningEffortSetting;
    webSearch: boolean;
    maxOutputTokens: number;
    maxToolRounds: number;
  };
  connectors: { enabled: boolean; disabled: string[]; confirmWindowS: number };
  tts: {
    provider: VoiceProvider;
    model: string;
    voice: string;
    elevenlabsModel: string;
    elevenlabsVoiceId: string;
    elevenlabsStability: number;
    speed: number;
    instructions: string;
    outputRate: number;
  };
  followUp: { mode: FollowUpMode; questionMarkFallback: boolean; minWaitMs: number; maxWaitMs: number };
  vad: {
    minSpeechDb: number;
    speechMarginDb: number;
    minSpeechMs: number;
    endSilenceMs: number;
    noSpeechTimeoutMs: number;
    maxUtteranceMs: number;
  };
  reply: { prebufferMs: number };
  pipeline: { turnDeadlineMs: number };
  network: { replyBaseUrl: string };
  openai: { timeoutMs: number; apiKey: string | null };
  elevenlabs: { timeoutMs: number; apiKey: string | null };
  echo: {
    duplicateWakeWindowMs: number;
    reconnectMinMs: number;
    reconnectMaxMs: number;
    pingIntervalMs: number;
    pingTimeoutMs: number;
    playedGraceMs: number;
  };
};

/** Turns a flat, fully resolved value map into the nested object the API uses. */
export function buildSettings(values: Readonly<Record<string, unknown>>): Settings {
  const get = <T>(key: string): T => values[key] as T;
  return {
    assistant: {
      householdPrompt: get('assistant.householdPrompt'),
      locale: get('assistant.locale'),
      timeZone: get('assistant.timeZone'),
      sessionIdleMinutes: get('assistant.sessionIdleMinutes'),
      apologyText: get('assistant.apologyText'),
    },
    stt: {
      provider: get('stt.provider'),
      model: get('stt.model'),
      elevenlabsModel: get('stt.elevenlabsModel'),
      languages: get('stt.languages'),
      prompt: get('stt.prompt'),
      eagerSilenceMs: get('stt.eagerSilenceMs'),
      wakeSoundSkipMs: get('stt.wakeSoundSkipMs'),
      retryOnEmpty: get('stt.retryOnEmpty'),
    },
    agent: {
      model: get('agent.model'),
      reasoningEffort: get('agent.reasoningEffort'),
      webSearch: get('agent.webSearch'),
      maxOutputTokens: get('agent.maxOutputTokens'),
      maxToolRounds: get('agent.maxToolRounds'),
    },
    connectors: {
      enabled: get('connectors.enabled'),
      disabled: get('connectors.disabled'),
      confirmWindowS: get('connectors.confirmWindowS'),
    },
    tts: {
      provider: get('tts.provider'),
      model: get('tts.model'),
      voice: get('tts.voice'),
      elevenlabsModel: get('tts.elevenlabsModel'),
      elevenlabsVoiceId: get('tts.elevenlabsVoiceId'),
      elevenlabsStability: get('tts.elevenlabsStability'),
      speed: get('tts.speed'),
      instructions: get('tts.instructions'),
      outputRate: get('tts.outputRate'),
    },
    followUp: {
      mode: get('followUp.mode'),
      questionMarkFallback: get('followUp.questionMarkFallback'),
      minWaitMs: get('followUp.minWaitMs'),
      maxWaitMs: get('followUp.maxWaitMs'),
    },
    vad: {
      minSpeechDb: get('vad.minSpeechDb'),
      speechMarginDb: get('vad.speechMarginDb'),
      minSpeechMs: get('vad.minSpeechMs'),
      endSilenceMs: get('vad.endSilenceMs'),
      noSpeechTimeoutMs: get('vad.noSpeechTimeoutMs'),
      maxUtteranceMs: get('vad.maxUtteranceMs'),
    },
    reply: { prebufferMs: get('reply.prebufferMs') },
    pipeline: { turnDeadlineMs: get('pipeline.turnDeadlineMs') },
    network: { replyBaseUrl: get('network.replyBaseUrl') },
    openai: { timeoutMs: get('openai.timeoutMs'), apiKey: get('openai.apiKey') },
    elevenlabs: { timeoutMs: get('elevenlabs.timeoutMs'), apiKey: get('elevenlabs.apiKey') },
    echo: {
      duplicateWakeWindowMs: get('echo.duplicateWakeWindowMs'),
      reconnectMinMs: get('echo.reconnectMinMs'),
      reconnectMaxMs: get('echo.reconnectMaxMs'),
      pingIntervalMs: get('echo.pingIntervalMs'),
      pingTimeoutMs: get('echo.pingTimeoutMs'),
      playedGraceMs: get('echo.playedGraceMs'),
    },
  };
}
