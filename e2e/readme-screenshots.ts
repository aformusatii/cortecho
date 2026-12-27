import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { McpServer } from '@modelcontextprotocol/server';
import {
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  chromium,
  expect,
  type Page,
  request as playwrightRequest,
} from '@playwright/test';
import { z } from 'zod';
import { openDatabase } from '../apps/api/src/db/client.ts';
import { FakeEcho } from '../apps/api/src/esphome/fake-echo.ts';
import { ALL_FAKE_ENTITY_FEATURES } from '../apps/api/src/esphome/fake-echo-entities.ts';
import { createTurnsRepository } from '../apps/api/src/features/turns/turns.repository.ts';
import { startFakeMcpServer } from '../apps/api/src/mcp/fake-mcp-server.ts';
import { completeSetup, createDevice, readSettings, waitForStatus } from './helpers.ts';

// README screenshots: a production build, a fresh temporary database, local
// FakeEchos, local fake providers and fake MCP servers. No network, no keys,
// no real Echo. Run with `npm run screenshots:readme` (E2E_PORT=3320).
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.E2E_PORT ?? 3320);
const BASE_URL = `http://localhost:${PORT}`;
const OUTPUT_DIR = path.join(REPO_ROOT, 'docs/screenshots/readme');
const DESKTOP_WIDTH = 1280;
const DESKTOP_HEIGHT = 900;
const PHONE_WIDTH = 390;
const PHONE_HEIGHT = 844;

// Separate from the e2e suite (26100-26104 / 26200-26201 / 26999 / 3200) so
// both can run at the same time.
const ECHO_PORTS = { kitchen: 26301, livingRoom: 26302 } as const;
const ECHO_KEY = Buffer.alloc(32, 21).toString('base64');
const MCP_PORTS = { calendar: 26210, homeAssistant: 26211 } as const;
const PROVIDER_PORT = 26998;

const DEMO_PROMPT =
  'You are the voice assistant of the Example family in Springfield. ' +
  'The household has two children, Ada and Sam, and a cat called Pixel. ' +
  'Keep answers short and friendly.';

const ELEVENLABS_VOICES = [
  {
    voice_id: '7fK2mQp9xLzA1bC4dE6g',
    name: 'Alice',
    category: 'premade',
    labels: { accent: 'British', gender: 'female', description: 'Warm and clear' },
  },
  {
    voice_id: '9hT3nRs8yMoB2cD5eF7h',
    name: 'Benjamin',
    category: 'premade',
    labels: { accent: 'American', gender: 'male', description: 'Calm and deep' },
  },
  {
    voice_id: '2jW4pSt7zNqC3dE6fG8j',
    name: 'Clara',
    category: 'premade',
    labels: { accent: 'German', gender: 'female', description: 'Clear and friendly' },
  },
  {
    voice_id: '5kX6qTu9aOrD4eF7gH9k',
    name: 'Daniel',
    category: 'premade',
    labels: { accent: 'British', gender: 'male', description: 'Steady and warm' },
  },
  {
    voice_id: '8lY7rUv2bPsE5fG8hJ2l',
    name: 'Elena',
    category: 'premade',
    labels: { accent: 'American', gender: 'female', description: 'Bright and cheerful' },
  },
] as const;

const ELEVENLABS_MODELS = [
  { model_id: 'eleven_flash_v2_5', name: 'Flash 2.5', can_do_text_to_speech: true },
  { model_id: 'eleven_turbo_v2_5', name: 'Turbo 2.5', can_do_text_to_speech: true },
  { model_id: 'eleven_multilingual_v2', name: 'Multilingual 2', can_do_text_to_speech: true },
  { model_id: 'eleven_v4', name: 'v4', can_do_text_to_speech: true },
  { model_id: 'eleven_v4_turbo', name: 'v4 Turbo', can_do_text_to_speech: true },
  { model_id: 'scribe_v3', name: 'Scribe 3', can_do_text_to_speech: false },
  { model_id: 'scribe_v2', name: 'Scribe 2', can_do_text_to_speech: false },
];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function check(response: { status(): number; text(): Promise<string> }, expected: number, label: string) {
  if (response.status() !== expected) {
    throw new Error(`${label}: expected HTTP ${expected}, got ${response.status()}`);
  }
}

async function waitFor<T>(
  label: string,
  check: () => Promise<T | null | undefined | false>,
  { timeoutMs = 25_000, intervalMs = 150 } = {},
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}`);
    await sleep(intervalMs);
  }
}

function json(response: ServerResponse, body: unknown): void {
  response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}

function startFakeProviders(port: number): Promise<() => Promise<void>> {
  const audio = Buffer.alloc(1024, 0);
  const server = createServer((incoming: IncomingMessage, response: ServerResponse) => {
    const url = new URL(incoming.url ?? '/', `http://127.0.0.1:${port}`);
    const pathname = url.pathname;
    if (pathname === '/elevenlabs/v2/voices' || pathname === '/elevenlabs/v1/voices') {
      json(response, {
        voices: ELEVENLABS_VOICES.map((voice) => ({
          ...voice,
          preview_url: `https://127.0.0.1:${port}/elevenlabs/preview/${voice.voice_id}.mp3`,
        })),
      });
      return;
    }
    if (pathname === '/elevenlabs/v1/models') {
      json(response, ELEVENLABS_MODELS);
      return;
    }
    if (
      pathname.startsWith('/elevenlabs/v1/text-to-speech/') ||
      pathname.startsWith('/elevenlabs/preview/')
    ) {
      response.writeHead(200, { 'Content-Type': 'audio/mpeg' }).end(audio);
      return;
    }
    if (pathname === '/openai/v1/models') {
      json(response, {
        data: [{ id: 'gpt-5.4-mini' }, { id: 'gpt-transcribe' }, { id: 'gpt-realtime-2.1-mini' }],
      });
      return;
    }
    response
      .writeHead(404, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ error: 'not found' }));
  });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      resolve(
        () =>
          new Promise<void>((done) => {
            server.close(() => done());
          }),
      );
    });
  });
}

function registerCalendarTools(server: McpServer): void {
  const ok = async () => ({ content: [{ type: 'text' as const, text: '{"events":[]}' }] });
  server.registerTool(
    'list_calendars',
    {
      title: 'List calendars',
      description: 'List the calendars available to this account.',
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    ok,
  );
  server.registerTool(
    'list_events',
    {
      title: 'List events',
      description: 'List calendar events between two times.',
      inputSchema: z.object({
        timeMin: z.string().optional(),
        timeMax: z.string().optional(),
        query: z.string().optional(),
      }),
      annotations: { readOnlyHint: true },
    },
    ok,
  );
  server.registerTool(
    'get_event',
    {
      title: 'Get event',
      description: 'Get one calendar event by its id.',
      inputSchema: z.object({ eventId: z.string() }),
      annotations: { readOnlyHint: true },
    },
    ok,
  );
  server.registerTool(
    'find_free_time',
    {
      title: 'Find free time',
      description: 'Find an open slot for a group of people.',
      inputSchema: z.object({
        attendees: z.array(z.string()),
        durationMinutes: z.number().optional(),
      }),
      annotations: { readOnlyHint: true },
    },
    ok,
  );
  server.registerTool(
    'create_event',
    {
      title: 'Create event',
      description: 'Add an event to a calendar.',
      inputSchema: z.object({
        summary: z.string(),
        start: z.string(),
        end: z.string(),
        attendees: z.array(z.string()).optional(),
      }),
      annotations: { destructiveHint: true },
    },
    ok,
  );
}

function registerHomeAssistantTools(server: McpServer): void {
  const ok = async () => ({ content: [{ type: 'text' as const, text: '{"ok":true}' }] });
  server.registerTool(
    'list_entities',
    {
      title: 'List entities',
      description: 'List entities in the home, optionally by domain or area.',
      inputSchema: z.object({ domain: z.string().optional(), area: z.string().optional() }),
      annotations: { readOnlyHint: true },
    },
    ok,
  );
  server.registerTool(
    'search_entities',
    {
      title: 'Search entities',
      description: 'Find entities by name, area or domain.',
      inputSchema: z.object({ query: z.string() }),
      annotations: { readOnlyHint: true },
    },
    ok,
  );
  server.registerTool(
    'get_state',
    {
      title: 'Get state',
      description: 'Read the current state of one entity.',
      inputSchema: z.object({ entity_id: z.string() }),
      annotations: { readOnlyHint: true },
    },
    ok,
  );
  server.registerTool(
    'get_history',
    {
      title: 'Get history',
      description: 'Read recent state changes of an entity.',
      inputSchema: z.object({ entity_id: z.string(), hours: z.number().optional() }),
      annotations: { readOnlyHint: true },
    },
    ok,
  );
  server.registerTool(
    'call_service',
    {
      title: 'Call service',
      description: 'Turn a device on or off, set a temperature or run a scene.',
      inputSchema: z.object({
        domain: z.string(),
        service: z.string(),
        data: z.record(z.string(), z.unknown()).optional(),
      }),
      annotations: { destructiveHint: true },
    },
    ok,
  );
}

async function applySettings(api: APIRequestContext, changes: Record<string, unknown>) {
  const document = await readSettings(api);
  const response = await api.patch('/api/settings', {
    data: { version: document.version, changes },
  });
  check(response, 200, 'PATCH /api/settings');
  return response.json() as Promise<{ version: number }>;
}

async function createConnector(
  api: APIRequestContext,
  data: Record<string, unknown>,
): Promise<{ id: number }> {
  const response = await api.post('/api/mcp/servers', { data });
  check(response, 201, `POST /api/mcp/servers (${String(data.name)})`);
  return (await response.json()) as { id: number };
}

async function seedTurns(
  dbPath: string,
  devices: { kitchenId: number; livingRoomId: number },
  settingsVersion: number,
) {
  const { db, sqlite } = openDatabase(dbPath);
  try {
    const turns = createTurnsRepository(db);
    const now = Date.now();
    const tomorrow = new Date(now + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    turns.insert({
      source: 'voice',
      outcome: 'answered',
      startedAt: new Date(now - 5 * 60 * 60 * 1000),
      deviceId: devices.livingRoomId,
      settingsVersion,
      transcript: "What's on my calendar tomorrow?",
      reply: 'Tomorrow you have a dentist appointment at 3 PM and dinner with the Millers at 7 PM.',
      toolCalls: [
        {
          name: 'calendar__list_events',
          server: 'calendar',
          arguments: JSON.stringify({
            timeMin: `${tomorrow}T00:00:00+01:00`,
            timeMax: `${tomorrow}T23:59:59+01:00`,
          }),
          result: JSON.stringify({
            events: [
              { summary: 'Dentist appointment', start: `${tomorrow}T15:00:00+01:00` },
              { summary: 'Dinner with the Millers', start: `${tomorrow}T19:00:00+01:00` },
            ],
          }),
          ok: true,
          durationMs: 184,
        },
      ],
      timings: {
        speechEndMs: 1980,
        transcriptMs: 2550,
        agentDoneMs: 4780,
        firstAudioMs: 5330,
        audioDoneMs: 8120,
        playedMs: 13240,
      },
    });

    turns.insert({
      source: 'voice',
      outcome: 'answered',
      startedAt: new Date(now - 2 * 60 * 60 * 1000),
      deviceId: devices.kitchenId,
      settingsVersion,
      transcript: 'Set a timer for ten minutes for the pasta',
      reply: "Ten minutes, timer for the pasta. I'll let you know.",
      toolCalls: [
        {
          name: 'timer',
          arguments: JSON.stringify({ action: 'start', duration_seconds: 600, name: 'pasta' }),
          result: JSON.stringify({
            timer: { name: 'pasta', totalSeconds: 600, remainingSeconds: 600, active: true },
          }),
          ok: true,
          durationMs: 31,
        },
      ],
      timings: {
        speechEndMs: 1900,
        transcriptMs: 2450,
        agentDoneMs: 3720,
        firstAudioMs: 4210,
        audioDoneMs: 6870,
        playedMs: 10240,
      },
    });

    turns.insert({
      source: 'voice',
      outcome: 'answered',
      startedAt: new Date(now - 8 * 60 * 1000),
      deviceId: devices.kitchenId,
      settingsVersion,
      transcript: 'Turn on do not disturb in the kitchen',
      reply: 'Do not disturb is on in the kitchen.',
      toolCalls: [
        {
          name: 'echo_control',
          arguments: JSON.stringify({ device: 'Kitchen', entity: 'do_not_disturb', action: 'turn_on' }),
          result: JSON.stringify({ device: 'Kitchen', entity: 'do_not_disturb', state: true }),
          ok: true,
          durationMs: 46,
        },
      ],
      timings: {
        speechEndMs: 2320,
        transcriptMs: 2890,
        agentDoneMs: 4610,
        firstAudioMs: 5120,
        audioDoneMs: 7840,
        playedMs: 10960,
      },
    });
  } finally {
    sqlite.close();
  }
}

const ADDRESS_REWRITES: readonly [string, string][] = [
  [`127.0.0.1:${ECHO_PORTS.kitchen}`, '192.168.1.50:26053'],
  [`127.0.0.1:${ECHO_PORTS.livingRoom}`, '192.168.1.51:26053'],
  [`127.0.0.1:${MCP_PORTS.calendar}`, 'calendarmcp.googleapis.com/mcp/v1'],
  [`127.0.0.1:${MCP_PORTS.homeAssistant}`, 'homeassistant.local:8123/api/mcp'],
  ['127.0.0.1', '192.168.1.10'],
];

const EXACT_ADDRESS_REWRITES: Readonly<Record<string, string>> = {
  '127.0.0.1': '192.168.1.50',
  [String(ECHO_PORTS.kitchen)]: '26053',
  [String(ECHO_PORTS.livingRoom)]: '26053',
};

async function rewriteDisplayedText(page: Page) {
  await page.evaluate(
    ({
      replacements,
      exact,
    }: {
      replacements: readonly [string, string][];
      exact: Readonly<Record<string, string>>;
    }) => {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const nodes: Text[] = [];
      while (walker.nextNode()) nodes.push(walker.currentNode as Text);
      for (const node of nodes) {
        let value = node.nodeValue ?? '';
        const original = value;
        const exactMatch = exact[original];
        if (exactMatch !== undefined) {
          value = exactMatch;
        } else {
          for (const [from, to] of replacements) value = value.split(from).join(to);
        }
        if (value !== original) node.nodeValue = value;
      }
    },
    { replacements: ADDRESS_REWRITES, exact: EXACT_ADDRESS_REWRITES },
  );
}

async function rewriteTimerDisplay(page: Page) {
  await page.evaluate(() => {
    for (const row of document.querySelectorAll('[data-timer]')) {
      const name = row.querySelector<HTMLElement>('p.text-sm.font-medium');
      const detail = name?.nextElementSibling;
      if (!name || !(detail instanceof HTMLElement)) continue;
      const key = name.textContent?.trim().toLowerCase();
      if (key === 'tea') {
        name.textContent = 'Tea';
        detail.textContent = '2:41 left · set for 4:00';
      } else if (key === 'pasta') {
        name.textContent = 'Pasta';
        detail.textContent = '7:18 left · set for 10:00';
      }
    }
  });
}

async function hideElementsByLabel(page: Page, keep: readonly string[]) {
  await page.evaluate((keepLabels: readonly string[]) => {
    const kept = new Set(keepLabels);
    for (const section of document.querySelectorAll('section[aria-label]')) {
      const label = section.getAttribute('aria-label');
      if (label && !kept.has(label)) (section as HTMLElement).style.display = 'none';
    }
  }, keep);
}

async function prepareShot(page: Page) {
  await page.evaluate(() => {
    for (const element of document.querySelectorAll('[data-sonner-toaster], [data-sonner-toast]')) {
      element.remove();
    }
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await rewriteDisplayedText(page);
  await page.evaluate(() => document.fonts.ready);
  const text = await page.locator('body').innerText();
  for (const forbidden of ['test device', 'Not secured', 'e2e', '127.0.0.1']) {
    if (text.toLowerCase().includes(forbidden.toLowerCase())) {
      throw new Error(`Screenshot would contain "${forbidden}"`);
    }
  }
}

async function contentHeight(page: Page): Promise<number> {
  return page.evaluate(() => {
    const main = document.querySelector('main');
    const content = main?.firstElementChild;
    if (!main || !content) return 0;
    const padding = Number.parseFloat(getComputedStyle(main).paddingBottom) || 0;
    return Math.ceil(content.getBoundingClientRect().bottom + padding);
  });
}

async function captureDesktop(page: Page, name: string, height: number, beforeCapture?: () => Promise<void>) {
  if (height > DESKTOP_HEIGHT) {
    throw new Error(`${name}: crop height ${height} exceeds ${DESKTOP_HEIGHT} CSS px`);
  }
  const cropHeight = Math.ceil(height);
  await prepareShot(page);
  if (beforeCapture) await beforeCapture();
  const file = path.join(OUTPUT_DIR, name);
  await page.screenshot({
    path: file,
    clip: { x: 0, y: 0, width: DESKTOP_WIDTH, height: cropHeight },
    animations: 'disabled',
    caret: 'hide',
  });
  console.log(`${name}: ${statSync(file).size} bytes, ${DESKTOP_WIDTH}x${cropHeight} CSS px`);
}

async function capturePhone(page: Page, name: string) {
  await prepareShot(page);
  const file = path.join(OUTPUT_DIR, name);
  await page.screenshot({ path: file, animations: 'disabled', caret: 'hide' });
  console.log(`${name}: ${statSync(file).size} bytes, ${PHONE_WIDTH}x${PHONE_HEIGHT} CSS px`);
}

async function waitForConnectedEchoes(api: APIRequestContext, ids: readonly number[]) {
  const devices = await waitFor('both Echos connected', async () => {
    const response = await api.get('/api/devices');
    if (!response.ok()) return null;
    const list = (await response.json()) as Array<{
      id: number;
      state: string;
      problem: string | null;
      info: unknown;
    }>;
    const wanted = ids.map((id) => list.find((device) => device.id === id));
    const ready = wanted.every(
      (device) => device?.state === 'connected' && device.problem === null && device.info,
    );
    return ready ? list : null;
  });
  for (const device of devices) {
    await waitFor(`entities listed on #${device.id}`, async () => {
      const response = await api.get(`/api/devices/${device.id}/entities`);
      if (!response.ok()) return false;
      const document = (await response.json()) as {
        listed: boolean;
        connected: boolean;
        entities: unknown[];
      };
      return document.listed && document.connected && document.entities.length > 0;
    });
    await waitFor(`wake words loaded on #${device.id}`, async () => {
      const response = await api.get(`/api/devices/${device.id}/wake-word`);
      if (!response.ok()) return false;
      const document = (await response.json()) as { loaded: boolean; connected: boolean };
      return document.loaded && document.connected;
    });
  }
}

async function waitForConnectors(api: APIRequestContext) {
  await waitFor('both connectors synced', async () => {
    const response = await api.get('/api/mcp/servers');
    if (!response.ok()) return false;
    const list = (await response.json()) as Array<{
      name: string;
      state: string;
      toolsEnabled: number;
      toolsTotal: number;
      needsReview: number;
    }>;
    const calendar = list.find((item) => item.name === 'Google Calendar');
    const home = list.find((item) => item.name === 'Home Assistant');
    return (
      calendar?.state === 'connected' &&
      calendar.toolsTotal === 5 &&
      calendar.toolsEnabled === 5 &&
      calendar.needsReview === 0 &&
      home?.state === 'connected' &&
      home.toolsTotal === 5 &&
      home.toolsEnabled === 5 &&
      home.needsReview === 0
    );
  });
}

async function main() {
  mkdirSync(OUTPUT_DIR, { recursive: true });
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'cortecho-readme-'));
  const dbPath = path.join(tempDir, 'cortecho.db');

  const closeProviders = await startFakeProviders(PROVIDER_PORT);
  const calendarMcp = await startFakeMcpServer({
    port: MCP_PORTS.calendar,
    requireAuth: true,
    label: 'Google Calendar',
    registerTools: registerCalendarTools,
  });
  const homeMcp = await startFakeMcpServer({
    port: MCP_PORTS.homeAssistant,
    requireAuth: false,
    label: 'Home Assistant',
    registerTools: registerHomeAssistantTools,
  });

  const echoes = await Promise.all([
    new FakeEcho({
      port: ECHO_PORTS.kitchen,
      apiKey: Buffer.from(ECHO_KEY, 'base64'),
      nodeName: 'echo-kitchen',
      macAddress: '02:00:00:00:01:50',
      friendlyName: 'Kitchen',
      wakeWordPhrase: 'Computer',
      features: ALL_FAKE_ENTITY_FEATURES,
    }),
    new FakeEcho({
      port: ECHO_PORTS.livingRoom,
      apiKey: Buffer.from(ECHO_KEY, 'base64'),
      nodeName: 'echo-living-room',
      macAddress: '02:00:00:00:01:51',
      friendlyName: 'Living room',
      wakeWordPhrase: 'Computer',
      features: ALL_FAKE_ENTITY_FEATURES,
    }),
  ]);
  await Promise.all(echoes.map((echo) => echo.start()));

  const serverEnv = {
    ...process.env,
    NODE_ENV: 'production',
    HOST: '0.0.0.0',
    PORT: String(PORT),
    DATABASE_PATH: dbPath,
    LOG_LEVEL: 'warn',
    TZ: 'Europe/Berlin',
    SYSTEM_PROMPT_FILE: '',
    ECHO_HOST: '',
    OPENAI_API_KEY: '',
    REPLY_AUDIO_BASE_URL: '',
    CORTECHO_SECRET_KEY: Buffer.alloc(32, 7).toString('base64'),
    PUBLIC_BASE_URL: BASE_URL,
    DISCOVERY_EXTRA_TARGETS: '',
    OPENAI_BASE_URL: `http://127.0.0.1:${PROVIDER_PORT}/openai/v1`,
    ELEVENLABS_BASE_URL: `http://127.0.0.1:${PROVIDER_PORT}/elevenlabs`,
  };
  let serverLogs = '';
  const app: ChildProcess = spawn(process.execPath, ['apps/api/src/server.ts'], {
    cwd: REPO_ROOT,
    env: serverEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  app.stdout?.on('data', (chunk: Buffer) => {
    serverLogs += chunk.toString();
  });
  app.stderr?.on('data', (chunk: Buffer) => {
    serverLogs += chunk.toString();
  });

  let browser: Browser | null = null;
  const api = await playwrightRequest.newContext({ baseURL: BASE_URL });
  try {
    await waitFor(
      'the server',
      async () => {
        if (app.exitCode !== null) throw new Error(`Server exited early:\n${serverLogs}`);
        try {
          const response = await fetch(`${BASE_URL}/api/health`, { signal: AbortSignal.timeout(1000) });
          return response.ok;
        } catch {
          return false;
        }
      },
      { timeoutMs: 60_000, intervalMs: 250 },
    );

    await completeSetup(api);
    await applySettings(api, {
      'assistant.householdPrompt': DEMO_PROMPT,
      'assistant.timeZone': 'Europe/Berlin',
      'assistant.locale': 'en-US',
      'openai.apiKey': 'sk-demo-not-a-real-key',
      'elevenlabs.apiKey': 'el-demo-not-a-real-key',
      'stt.provider': 'elevenlabs',
      'stt.elevenlabsModel': 'scribe_v3',
      'tts.provider': 'elevenlabs',
      'tts.elevenlabsModel': 'eleven_flash_v2_5',
      'tts.elevenlabsVoiceId': ELEVENLABS_VOICES[0].voice_id,
      'tts.elevenlabsStability': 0.55,
      'tts.speed': 1,
      'network.replyBaseUrl': 'http://192.168.1.10:3000',
    });

    const kitchen = await createDevice(api, {
      name: 'Kitchen',
      port: ECHO_PORTS.kitchen,
      kind: 'echo',
      apiKey: ECHO_KEY,
    });
    const livingRoom = await createDevice(api, {
      name: 'Living room',
      port: ECHO_PORTS.livingRoom,
      kind: 'echo',
      apiKey: ECHO_KEY,
    });
    await waitForConnectedEchoes(api, [kitchen.id, livingRoom.id]);

    const calendar = await createConnector(api, {
      name: 'Google Calendar',
      slug: 'calendar',
      catalogId: 'google-calendar',
      transport: 'streamable-http',
      url: `http://127.0.0.1:${MCP_PORTS.calendar}/mcp`,
      enabled: true,
      description: "The family's calendar: events, availability and appointments.",
      authType: 'oauth',
      oauthConfig: { registration: 'auto' },
      timeoutMs: 10_000,
      maxResultChars: 4000,
      useServerInstructions: false,
    });
    await createConnector(api, {
      name: 'Home Assistant',
      slug: 'homeassistant',
      catalogId: 'home-assistant',
      transport: 'streamable-http',
      url: `http://127.0.0.1:${MCP_PORTS.homeAssistant}/mcp`,
      enabled: true,
      description: 'The home: lights, switches, climate, covers and scenes.',
      authType: 'headers',
      headers: { Authorization: 'Bearer demo-home-assistant-token' },
      timeoutMs: 10_000,
      maxResultChars: 4000,
      useServerInstructions: false,
    });

    const oauthStart = await api.post(`/api/mcp/servers/${calendar.id}/oauth/start`);
    check(oauthStart, 200, 'POST oauth/start');
    const { authorizationUrl } = (await oauthStart.json()) as { authorizationUrl: string };
    const authorize = await fetch(authorizationUrl, { redirect: 'manual' });
    const callbackUrl = authorize.headers.get('location');
    if (authorize.status !== 302 || !callbackUrl) {
      throw new Error(`Fake OAuth authorize failed (HTTP ${authorize.status})`);
    }
    const oauthComplete = await api.post('/api/mcp/oauth/complete', {
      data: { callbackUrl },
    });
    check(oauthComplete, 200, 'POST oauth/complete');
    await waitForConnectors(api);

    const settings = (await readSettings(api)) as { version: number };
    await seedTurns(dbPath, { kitchenId: kitchen.id, livingRoomId: livingRoom.id }, settings.version);

    browser = await chromium.launch();
    const desktopContext = await browser.newContext({
      baseURL: BASE_URL,
      viewport: { width: DESKTOP_WIDTH, height: DESKTOP_HEIGHT },
      deviceScaleFactor: 2,
      locale: 'en-US',
      timezoneId: 'Europe/Berlin',
      colorScheme: 'light',
      serviceWorkers: 'block',
    });
    await desktopContext.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') return route.continue();
        return route.abort();
      }
      return route.continue();
    });
    const page = await desktopContext.newPage();
    await page.route('**/api/settings/elevenlabs-voices/*/preview', (route) =>
      route.fulfill({ status: 200, contentType: 'audio/mpeg', body: Buffer.alloc(1024) }),
    );

    // 1. Status page with both Echos connected and recent turns.
    await page.goto('/');
    await waitForStatus(page);
    await expect(
      page.getByRole('region', { name: 'Kitchen' }).getByText('Connected', { exact: true }),
    ).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      page.getByRole('region', { name: 'Living room' }).getByText('Connected', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('Turn on do not disturb in the kitchen')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('Provider keys set')).toBeVisible();
    await page.addStyleTag({
      content:
        'section[aria-label="Try it"], section[aria-label="Diagnostics"], ' +
        'section[aria-label="Connectors"], section[aria-label="Pipeline"] ' +
        '{ display: none !important; } ' +
        'section[aria-label="Latest turns"] ul > li:nth-child(n + 3) { display: none !important; }',
    });
    await rewriteDisplayedText(page);
    const statusHeight = await contentHeight(page);
    await captureDesktop(page, 'status.png', statusHeight);

    // 2. Voice pipeline.
    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
    await expect(
      page.getByRole('navigation', { name: 'Voice pipeline' }).getByRole('link', { name: /^Voice: Alice/ }),
    ).toBeVisible({ timeout: 15_000 });
    await page.evaluate(() => {
      const pipeline = document.querySelector('nav[aria-label="Voice pipeline"]');
      if (!pipeline) return;
      let sibling = pipeline.nextElementSibling;
      while (sibling) {
        (sibling as HTMLElement).style.display = 'none';
        sibling = sibling.nextElementSibling;
      }
    });
    await rewriteDisplayedText(page);
    const pipelineHeight = await contentHeight(page);
    await captureDesktop(page, 'voice-pipeline.png', pipelineHeight);

    // 3. Voice section with the ElevenLabs voice picker open.
    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'ElevenLabs voice' })).toHaveValue('Alice', {
      timeout: 15_000,
    });
    await page.evaluate(() => {
      const pipeline = document.querySelector('nav[aria-label="Voice pipeline"]');
      if (pipeline) (pipeline as HTMLElement).style.display = 'none';
      const tabs = document.querySelector('main nav[aria-label="Settings sections"]');
      if (tabs) (tabs as HTMLElement).style.display = 'none';
      const voice = document.getElementById('section-voice');
      const footer = voice?.querySelector(':scope > div.border-t');
      if (footer) (footer as HTMLElement).style.display = 'none';
      const grid = voice?.closest<HTMLElement>('div.grid');
      if (!grid || !voice) return;
      grid.style.gridTemplateColumns = 'minmax(0, 1fr)';
      for (const child of Array.from(grid.children)) {
        if (child === voice.parentElement) {
          for (const sibling of Array.from(child.children)) {
            if (sibling !== voice) (sibling as HTMLElement).style.display = 'none';
          }
        } else {
          (child as HTMLElement).style.display = 'none';
        }
      }
    });
    await page.addStyleTag({
      content:
        '#section-voice div.space-y-2:has(#setting-tts-elevenlabsStability), ' +
        '#section-voice div.space-y-2:has(#setting-tts-speed), ' +
        '#section-voice details { display: none !important; }',
    });
    await page.setViewportSize({ width: DESKTOP_WIDTH, height: 1100 });
    await page.getByRole('button', { name: 'Show all ElevenLabs voices' }).click();
    await expect(page.getByRole('listbox', { name: 'ElevenLabs voices' })).toBeVisible();
    await expect(page.getByRole('option', { name: /Benjamin/ })).toBeVisible();
    await rewriteDisplayedText(page);
    const voiceBottom = await page.evaluate(() => {
      const list = document.querySelector('[role="listbox"][aria-label="ElevenLabs voices"]');
      const wrapper = list?.closest('[data-radix-popper-content-wrapper]');
      return (wrapper ?? list)?.getBoundingClientRect().bottom ?? 0;
    });
    const voiceContent = await contentHeight(page);
    await captureDesktop(page, 'elevenlabs-voices.png', Math.max(voiceBottom + 8, voiceContent));
    await page.setViewportSize({ width: DESKTOP_WIDTH, height: DESKTOP_HEIGHT });

    // 4. Echo settings: wake word, volumes, do not disturb and Expose to voice.
    await page.goto(`/echos/${kitchen.id}?tab=settings`);
    await expect(page.getByRole('heading', { name: 'Kitchen', level: 1 })).toBeVisible();
    const wakeWord = page.getByRole('region', { name: 'Wake word' });
    await expect(wakeWord.getByRole('combobox', { name: 'Wake word', exact: true })).toHaveValue(
      'computer_en',
      {
        timeout: 15_000,
      },
    );
    const sound = page.getByRole('region', { name: 'Sound and media' });
    await expect(sound.getByRole('switch', { name: 'Do not disturb', exact: true })).toBeVisible({
      timeout: 15_000,
    });
    await hideElementsByLabel(page, ['Wake word', 'Sound and media']);
    await page.evaluate(() => {
      for (const paragraph of document.querySelectorAll('main p')) {
        if (paragraph.textContent?.startsWith('These are the settings the Echo reports')) {
          (paragraph as HTMLElement).style.display = 'none';
        }
      }
    });
    await page.addStyleTag({
      content:
        '[data-entity="equalizer_bass"], [data-entity="equalizer_mid"], [data-entity="equalizer_treble"], ' +
        '[data-entity="media_player"], [data-entity="call_volume"], [data-entity="wake_sound"], ' +
        '[data-entity="mute"], section[aria-label="Sound and media"] > div:first-child > span ' +
        '{ display: none !important; }',
    });
    await rewriteDisplayedText(page);
    const echoSettingsHeight = await contentHeight(page);
    await captureDesktop(page, 'echo-settings.png', echoSettingsHeight);

    // 5. Timers on the Echo page.
    for (const timer of [
      { seconds: 600, name: 'pasta' },
      { seconds: 240, name: 'tea' },
    ]) {
      const response = await api.post(`/api/devices/${kitchen.id}/timers`, { data: timer });
      check(response, 200, `POST timer ${timer.name}`);
    }
    await page.goto(`/echos/${kitchen.id}?tab=settings`);
    const timers = page.getByRole('region', { name: 'Assist timers' });
    await expect(timers.locator('[data-timer]')).toHaveCount(2, { timeout: 15_000 });
    await expect(timers).toContainText('pasta');
    await expect(timers).toContainText('tea');
    await hideElementsByLabel(page, ['Assist timers']);
    await rewriteDisplayedText(page);
    const timersHeight = await contentHeight(page);
    await captureDesktop(page, 'timers.png', timersHeight, () => rewriteTimerDisplay(page));

    // 6. Connectors tab.
    await page.goto('/settings?tab=connectors');
    await expect(page.getByRole('button', { name: 'Connectors', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.getByTestId('connector-tool-count')).toContainText('10 tools offered', {
      timeout: 15_000,
    });
    const cards = page.getByRole('main').getByRole('listitem');
    await expect(cards.filter({ hasText: 'Google Calendar' }).getByText('Connected')).toBeVisible({
      timeout: 15_000,
    });
    await expect(cards.filter({ hasText: 'Home Assistant' }).getByText('Connected')).toBeVisible();
    await rewriteDisplayedText(page);
    const connectorsHeight = await contentHeight(page);
    await captureDesktop(page, 'connectors.png', connectorsHeight);

    await desktopContext.close();

    // 7. Phone status page.
    const phoneContext: BrowserContext = await browser.newContext({
      baseURL: BASE_URL,
      viewport: { width: PHONE_WIDTH, height: PHONE_HEIGHT },
      deviceScaleFactor: 2,
      hasTouch: true,
      locale: 'en-US',
      timezoneId: 'Europe/Berlin',
      colorScheme: 'light',
      serviceWorkers: 'block',
    });
    await phoneContext.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') return route.continue();
        return route.abort();
      }
      return route.continue();
    });
    const phone = await phoneContext.newPage();
    await phone.goto('/');
    await waitForStatus(phone);
    await expect(
      phone.getByRole('region', { name: 'Kitchen' }).getByText('Connected', { exact: true }),
    ).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      phone.getByRole('region', { name: 'Living room' }).getByText('Connected', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await phone.addStyleTag({
      content:
        'section[aria-label="Pipeline"], section[aria-label="Providers"], ' +
        'section[aria-label="Try it"], section[aria-label="Diagnostics"], ' +
        'section[aria-label="Latest turns"] { display: none !important; }',
    });
    await rewriteDisplayedText(phone);
    await capturePhone(phone, 'phone.png');
    await phoneContext.close();
  } finally {
    await api.dispose();
    if (browser) await browser.close();
    app.kill('SIGTERM');
    await Promise.race([
      new Promise<void>((resolve) => app.once('exit', () => resolve())),
      sleep(5000).then(() => app.kill('SIGKILL')),
    ]);
    await Promise.all([calendarMcp.close(), homeMcp.close()]);
    await closeProviders();
    await Promise.all(echoes.map((echo) => echo.stop()));
    rmSync(tempDir, { recursive: true, force: true });
  }
}

await main();
