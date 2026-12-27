import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import https from 'node:https';
import { type Duplex, Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';

/**
 * The only container with internet access: the AI gateway for the integration
 * suite. OpenAI stays on /v1/*; ElevenLabs is mounted on /elevenlabs/* (the
 * prefix is stripped) so the two /v1/models endpoints never collide.
 *
 * In real mode each provider's key is injected here; in mock mode the answers
 * are deterministic. Bodies, audio, transcripts and keys are never logged or
 * stored: /calls only knows service, method, path, status, time and model.
 */

const OPENAI_MODE = process.env.OPENAI_MODE ?? 'mock';
const ELEVENLABS_MODE = process.env.ELEVENLABS_MODE ?? 'mock';
const OPENAI_KEY = process.env.OPENAI_API_KEY ?? '';
const ELEVENLABS_KEY = process.env.ELEVENLABS_API_KEY ?? '';
const PORT = 8080;
const OPENAI_UPSTREAM = 'https://api.openai.com';
const ELEVENLABS_UPSTREAM = 'https://api.elevenlabs.io';
/** A sentinel the Providers-tab check uses for a scoped key (never a real key). */
const MISSING_PERMISSIONS_KEY = 'missing-permissions-key';

for (const [name, value] of [
  ['OPENAI_MODE', OPENAI_MODE],
  ['ELEVENLABS_MODE', ELEVENLABS_MODE],
] as const) {
  if (value !== 'mock' && value !== 'real' && !(name === 'ELEVENLABS_MODE' && value === 'skip')) {
    console.error(`ai-gw: ${name} must be "mock", "real"${name === 'ELEVENLABS_MODE' ? ' or "skip"' : ''}`);
    process.exit(1);
  }
}
if (OPENAI_MODE === 'real' && OPENAI_KEY.trim() === '') {
  console.error('ai-gw: OPENAI_MODE=real needs OPENAI_API_KEY');
  process.exit(1);
}
if (ELEVENLABS_MODE === 'real' && ELEVENLABS_KEY.trim() === '') {
  console.error('ai-gw: ELEVENLABS_MODE=real needs ELEVENLABS_API_KEY');
  process.exit(1);
}

type Service = 'openai' | 'elevenlabs';
type Call = {
  at: string;
  service: Service;
  method: string;
  path: string;
  status: number;
  ms: number;
  model?: string;
};
/** Since the last POST /calls/reset, for one scenario's assertions. */
const calls: Call[] = [];
/** Every provider call in the whole run, for summary.md (never reset). */
const history: Call[] = [];
/**
 * The follow-up scenario, armed by the runner (`POST /scenario`): the next
 * `/v1/responses` answers with a question and a `listen_for_reply` call, the
 * one after it answers normally. Mock only: the test needs a deterministic
 * model turn that keeps the microphone open.
 */
let followUpResponses = 0;

const server = createServer((req, res) => {
  const startedAt = Date.now();
  const method = req.method ?? 'GET';
  const url = new URL(req.url ?? '/', 'http://gateway');
  const service: Service = url.pathname.startsWith('/elevenlabs/') ? 'elevenlabs' : 'openai';
  const call: Call = {
    at: new Date().toISOString(),
    service,
    method,
    path: url.pathname,
    status: 0,
    ms: 0,
  };
  // Only provider traffic belongs in /calls; health checks and /calls itself
  // would otherwise be noise in the report.
  if (
    url.pathname.startsWith('/v1/') ||
    url.pathname.startsWith('/elevenlabs/v1/') ||
    url.pathname.startsWith('/elevenlabs/v2/')
  ) {
    calls.push(call);
    history.push(call);
  }
  res.on('finish', () => {
    call.status = res.statusCode;
    call.ms = Date.now() - startedAt;
  });
  void handle(req, res, method, url.pathname, url.search, call).catch((error) => {
    sendJson(res, 502, { error: { message: String(error) } });
  });
});
server.on('upgrade', (req, socket, head) => {
  handleUpgrade(req, socket, head);
});
server.listen(PORT, '0.0.0.0');

async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  path: string,
  search: string,
  call: Call,
): Promise<void> {
  if (method === 'GET' && path === '/health') {
    sendJson(res, 200, { ok: true, mode: OPENAI_MODE, elevenlabs: ELEVENLABS_MODE });
    return;
  }
  if (method === 'GET' && path === '/calls') {
    sendJson(res, 200, calls);
    return;
  }
  if (method === 'GET' && path === '/calls/all') {
    sendJson(res, 200, history);
    return;
  }
  if (method === 'POST' && path === '/calls/reset') {
    calls.length = 0;
    sendJson(res, 200, { ok: true });
    return;
  }
  // The runner arms the one-shot follow-up scenario. Not provider traffic, so
  // it never appears in /calls.
  if (method === 'POST' && path === '/scenario') {
    const body = await readBody(req);
    let followUp = false;
    try {
      followUp = (JSON.parse(body) as { follow_up?: unknown }).follow_up === true;
    } catch {
      followUp = false;
    }
    followUpResponses = followUp ? 1 : 0;
    sendJson(res, 200, { ok: true, follow_up: followUp });
    return;
  }
  if (method === 'DELETE' && path === '/scenario') {
    followUpResponses = 0;
    sendJson(res, 200, { ok: true });
    return;
  }
  if (path.startsWith('/elevenlabs/')) {
    await handleElevenLabs(req, res, method, path.slice('/elevenlabs'.length), search, call);
    return;
  }
  if (!path.startsWith('/v1/')) {
    sendJson(res, 404, { error: { message: 'not found' } });
    return;
  }
  if (OPENAI_MODE === 'real') {
    await proxy(req, res, method, OPENAI_UPSTREAM, path + search, 'authorization', `Bearer ${OPENAI_KEY}`);
    return;
  }
  await mockOpenAi(req, res, method, path, call);
}

async function handleElevenLabs(
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  path: string,
  search: string,
  call: Call,
): Promise<void> {
  if (ELEVENLABS_MODE === 'skip') {
    sendJson(res, 503, { detail: { message: 'ElevenLabs is disabled in this run' } });
    return;
  }
  if (ELEVENLABS_MODE === 'real') {
    await proxy(req, res, method, ELEVENLABS_UPSTREAM, path + search, 'xi-api-key', ELEVENLABS_KEY);
    return;
  }
  await mockElevenLabs(req, res, method, path, call);
}

/** The same proxy for both providers: stream the body, replace only the key. */
async function proxy(
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  upstreamBase: string,
  path: string,
  keyHeader: 'authorization' | 'xi-api-key',
  keyValue: string,
): Promise<void> {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    const lower = name.toLowerCase();
    if (['host', 'authorization', 'xi-api-key', 'connection', 'transfer-encoding'].includes(lower)) {
      continue;
    }
    if (Array.isArray(value)) for (const item of value) headers.append(name, item);
    else headers.set(name, value);
  }
  headers.set(keyHeader, keyValue);

  const init = { method, headers } as RequestInit & { duplex?: 'half' };
  if (method !== 'GET' && method !== 'HEAD') {
    init.body = Readable.toWeb(req) as unknown as NonNullable<RequestInit['body']>;
    init.duplex = 'half';
  }

  const upstream = await fetch(`${upstreamBase}${path}`, init);
  const outHeaders: Record<string, string> = {};
  upstream.headers.forEach((value, name) => {
    if (['content-encoding', 'content-length', 'transfer-encoding', 'connection'].includes(name)) return;
    outHeaders[name] = value;
  });
  res.writeHead(upstream.status, outHeaders);
  if (!upstream.body) {
    res.end();
    return;
  }
  Readable.fromWeb(upstream.body as NodeReadableStream).pipe(res);
}

async function mockOpenAi(
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  path: string,
  call: Call,
): Promise<void> {
  if (path === '/v1/models' && (method === 'GET' || method === 'HEAD')) {
    call.model = 'gpt-mock';
    if (method === 'HEAD') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end();
      return;
    }
    sendJson(res, 200, {
      object: 'list',
      data: [{ id: 'gpt-mock', object: 'model', created: 0, owned_by: 'onboarding-gw' }],
    });
    return;
  }

  if (path === '/v1/audio/transcriptions' && method === 'POST') {
    const body = await readBody(req);
    call.model = extractModel(body, req.headers['content-type'] ?? '');
    sendJson(res, 200, { text: 'What time is it?' });
    return;
  }

  if (path === '/v1/responses' && method === 'POST') {
    const body = await readBody(req);
    call.model = extractModel(body, req.headers['content-type'] ?? '');
    const followUp = followUpResponses > 0;
    if (followUp) followUpResponses -= 1;
    sendResponses(res, call.model ?? 'gpt-mock', followUp);
    return;
  }

  if (path === '/v1/audio/speech' && method === 'POST') {
    const body = await readBody(req);
    call.model = extractModel(body, req.headers['content-type'] ?? '');
    const pcm = tone(24_000, 1);
    res.writeHead(200, { 'content-type': 'audio/pcm', 'content-length': pcm.length });
    res.end(pcm);
    return;
  }

  sendJson(res, 404, { error: { message: `mock: no route for ${method} ${path}` } });
}

async function mockElevenLabs(
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  path: string,
  call: Call,
): Promise<void> {
  const key = req.headers['xi-api-key'];
  if (key === MISSING_PERMISSIONS_KEY && (path === '/v2/voices' || path === '/v1/models')) {
    sendJson(res, 401, {
      detail: {
        status: 'missing_permissions',
        message: 'missing permission voices_read',
      },
    });
    return;
  }

  if (path === '/v2/voices' && method === 'GET') {
    sendJson(res, 200, {
      voices: [
        {
          voice_id: 'mock-voice',
          name: 'Mock Voice',
          category: 'premade',
          description: 'The deterministic integration-suite voice.',
        },
      ],
    });
    return;
  }

  if (path === '/v1/models' && method === 'GET') {
    sendJson(res, 200, [
      { model_id: 'eleven_flash_v2_5', name: 'Flash v2.5', can_do_text_to_speech: true },
      { model_id: 'eleven_multilingual_v2', name: 'Multilingual v2', can_do_text_to_speech: true },
      { model_id: 'scribe_v3', name: 'Scribe v3', can_do_text_to_speech: false },
    ]);
    return;
  }

  if (path === '/v1/speech-to-text' && method === 'POST') {
    const body = await readBody(req);
    call.model = /name="model_id"\r?\n\r?\n([^\r\n]+)/.exec(body)?.[1];
    sendJson(res, 200, { text: 'What time is it?' });
    return;
  }

  const tts = /^\/v1\/text-to-speech\/[^/]+\/stream$/.exec(path);
  if (tts && method === 'POST') {
    const body = await readBody(req);
    try {
      const parsed = JSON.parse(body) as { model_id?: unknown };
      call.model = typeof parsed.model_id === 'string' ? parsed.model_id : undefined;
    } catch {
      call.model = undefined;
    }
    // A different pitch from OpenAI's mock tone proves which provider spoke.
    const pcm = tone(24_000, 1, 880);
    res.writeHead(200, { 'content-type': 'audio/pcm', 'content-length': pcm.length });
    res.end(pcm);
    return;
  }

  sendJson(res, 404, { detail: { message: `mock: no route for ${method} /elevenlabs${path}` } });
}

/** The events `openai.ts` and the Responses agent consume from the SDK stream. */
function sendResponses(res: ServerResponse, model: string, followUp = false): void {
  // The follow-up scenario: a spoken question plus the tool call that keeps
  // the Echo listening. The next call (the answer) uses the normal reply.
  const text = followUp ? 'Do you want the time here, or in Chisinau?' : "It's 14:05.";
  const message = {
    id: 'msg_onboarding_mock',
    type: 'message',
    status: 'completed',
    role: 'assistant',
    content: [{ type: 'output_text', text, annotations: [] }],
  };
  // The same shape the Responses API uses for a function call. The agent
  // answers `listen_for_reply` itself and replays a function_call_output.
  const listenCall = {
    id: 'fc_onboarding_mock',
    type: 'function_call',
    status: 'completed',
    call_id: 'call_onboarding_mock',
    name: 'listen_for_reply',
    arguments: '{"wait_seconds":5}',
  };
  const output = followUp ? [message, listenCall] : [message];
  const response = {
    id: 'resp_onboarding_mock',
    object: 'response',
    created_at: Math.floor(Date.now() / 1000),
    status: 'completed',
    model,
    output,
    output_text: text,
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  };

  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
  sse(res, 'response.created', {
    type: 'response.created',
    response: { ...response, status: 'in_progress', output: [], output_text: '' },
  });
  sse(res, 'response.output_item.added', {
    type: 'response.output_item.added',
    output_index: 0,
    item: { ...message, status: 'in_progress', content: [] },
  });
  const first = followUp ? 'Do you want the time here, ' : "It's ";
  const second = followUp ? 'or in Chisinau?' : '14:05.';
  for (const delta of [first, second]) {
    sse(res, 'response.output_text.delta', {
      type: 'response.output_text.delta',
      item_id: message.id,
      output_index: 0,
      content_index: 0,
      delta,
    });
  }
  sse(res, 'response.output_item.done', {
    type: 'response.output_item.done',
    output_index: 0,
    item: message,
  });
  if (followUp) {
    sse(res, 'response.output_item.added', {
      type: 'response.output_item.added',
      output_index: 1,
      item: { ...listenCall, status: 'in_progress', arguments: '' },
    });
    sse(res, 'response.output_item.done', {
      type: 'response.output_item.done',
      output_index: 1,
      item: listenCall,
    });
  }
  sse(res, 'response.completed', { type: 'response.completed', response });
  res.end();
}

function sse(res: ServerResponse, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/** A quiet tone as 16-bit signed LE PCM (440 Hz for OpenAI, 880 Hz for ElevenLabs). */
function tone(sampleRate: number, seconds: number, hz = 440): Buffer {
  const samples = sampleRate * seconds;
  const out = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    const value = Math.round(Math.sin((2 * Math.PI * hz * i) / sampleRate) * 0.2 * 32767);
    out.writeInt16LE(value, i * 2);
  }
  return out;
}

function extractModel(body: string, contentType: string): string | undefined {
  if (contentType.includes('application/json')) {
    try {
      const parsed = JSON.parse(body) as { model?: unknown };
      return typeof parsed.model === 'string' ? parsed.model : undefined;
    } catch {
      return undefined;
    }
  }
  const match = /name="model"\r?\n\r?\n([^\r\n]+)/.exec(body);
  return match?.[1];
}

function readBody(req: IncomingMessage, max = 25_000_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > max) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return;
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
  res.end(text);
}

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_WS_FRAME = 16 * 1024 * 1024;

type WsMessage = (text: string) => void;

function rejectUpgrade(socket: Duplex, status: number, text: string): void {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\ncontent-length: 0\r\n\r\n`);
  socket.destroy();
}

function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length;
  let header: Buffer;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, length]);
  } else if (length <= 0xffff) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

function createWsFramer(
  socket: Duplex,
  onMessage: WsMessage,
  onClose: () => void,
): { feed: (chunk: Buffer) => void; sendJson: (value: unknown) => void; sendClose: () => void } {
  let buffer = Buffer.alloc(0);
  let fragments: Buffer[] = [];
  let closed = false;
  const write = (opcode: number, payload: Buffer) => {
    if (closed || socket.destroyed) return;
    try {
      socket.write(encodeWsFrame(opcode, payload));
    } catch {
      // The socket closed underneath us.
    }
  };
  const sendClose = () => {
    if (closed) return;
    write(0x8, Buffer.alloc(0));
    closed = true;
    onClose();
  };
  const feed = (chunk: Buffer) => {
    if (closed) return;
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (buffer.length < 2) return;
      const first = buffer[0] as number;
      const second = buffer[1] as number;
      const fin = (first & 0x80) !== 0;
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let length = second & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        const big = buffer.readBigUInt64BE(2);
        if (big > BigInt(MAX_WS_FRAME)) {
          sendClose();
          socket.destroy();
          return;
        }
        length = Number(big);
        offset = 10;
      }
      let mask: Buffer | null = null;
      if (masked) {
        if (buffer.length < offset + 4) return;
        mask = buffer.subarray(offset, offset + 4);
        offset += 4;
      }
      if (buffer.length < offset + length) return;
      const payload = Buffer.from(buffer.subarray(offset, offset + length));
      buffer = buffer.subarray(offset + length);
      if (mask)
        for (let i = 0; i < payload.length; i += 1)
          payload[i] = (payload[i] as number) ^ (mask[i % 4] as number);
      if (opcode === 0x8) {
        write(0x8, payload.subarray(0, 2));
        closed = true;
        onClose();
        socket.end();
        return;
      }
      if (opcode === 0x9) {
        write(0xa, payload);
        continue;
      }
      if (opcode === 0xa) continue;
      if (opcode === 0x1 || opcode === 0x0) {
        fragments.push(payload);
        if (fin) {
          const text = Buffer.concat(fragments).toString('utf8');
          fragments = [];
          onMessage(text);
        }
      }
    }
  };
  return {
    feed,
    sendJson: (value: unknown) => write(0x1, Buffer.from(JSON.stringify(value))),
    sendClose,
  };
}

function handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
  const startedAt = Date.now();
  const url = new URL(req.url ?? '/', 'http://gateway');
  const model = url.searchParams.get('model') ?? undefined;
  if (req.method !== 'GET' || url.pathname !== '/v1/realtime' || !model) {
    rejectUpgrade(socket, 404, 'Not Found');
    return;
  }
  const call: Call = {
    at: new Date().toISOString(),
    service: 'openai',
    method: 'GET',
    path: url.pathname,
    status: 0,
    ms: 0,
    model,
  };
  // A pre-opened spare that is never used must not look like a speech call.
  let recorded = false;
  const record = () => {
    if (recorded) return;
    recorded = true;
    call.status = 101;
    call.ms = Date.now() - startedAt;
    calls.push(call);
    history.push(call);
  };
  const finish = () => {
    if (recorded && call.ms === 0) call.ms = Date.now() - startedAt;
  };
  socket.on('close', finish);

  if (OPENAI_MODE === 'real') {
    record();
    proxyRealtime(req, socket, head, url, call);
    return;
  }

  const key = req.headers['sec-websocket-key'];
  if (typeof key !== 'string' || (req.headers.upgrade ?? '').toLowerCase() !== 'websocket') {
    rejectUpgrade(socket, 400, 'Bad Request');
    return;
  }
  const accept = createHash('sha1').update(`${key}${WS_GUID}`).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  call.status = 101;
  call.ms = Date.now() - startedAt;
  socket.on('error', () => {});
  const connection = createMockRealtime(socket, model, record);
  if (head.length > 0) connection.feed(head);
  socket.on('data', (chunk: Buffer) => connection.feed(chunk));
  socket.on('close', () => connection.close());
}

function createMockRealtime(
  socket: Duplex,
  model: string,
  onUsed: () => void,
): { feed: (chunk: Buffer) => void; close: () => void } {
  let sequence = 0;
  const framer = createWsFramer(
    socket,
    (raw) => {
      onUsed();
      let event: Record<string, unknown>;
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== 'object') return;
        event = parsed as Record<string, unknown>;
      } catch {
        framer.sendJson({
          type: 'error',
          error: { type: 'invalid_request_error', message: 'Invalid JSON event' },
        });
        return;
      }
      if (event.type === 'session.update') {
        const session = (event.session ?? {}) as Record<string, unknown>;
        framer.sendJson({
          type: 'session.updated',
          session: {
            ...session,
            type: 'realtime',
            object: 'realtime.session',
            id: 'sess_mock',
            model,
          },
        });
        return;
      }
      if (event.type === 'conversation.item.create') {
        framer.sendJson({
          type: 'conversation.item.added',
          item: { id: 'item_mock', type: 'message', role: 'user', content: [] },
        });
        return;
      }
      if (event.type === 'response.create') {
        sequence += 1;
        const responseId = `resp_mock_${sequence}`;
        framer.sendJson({
          type: 'response.created',
          response: { id: responseId, status: 'in_progress', output: [] },
        });
        const pcm = tone(24_000, 1);
        for (let offset = 0; offset < pcm.length; offset += 4800) {
          const chunk = pcm.subarray(offset, Math.min(offset + 4800, pcm.length));
          framer.sendJson({
            type: 'response.output_audio.delta',
            event_id: `evt_delta_${offset}`,
            response_id: responseId,
            item_id: 'msg_mock',
            output_index: 0,
            content_index: 0,
            delta: chunk.toString('base64'),
          });
        }
        framer.sendJson({
          type: 'response.output_audio.done',
          response_id: responseId,
          item_id: 'msg_mock',
          output_index: 0,
          content_index: 0,
        });
        framer.sendJson({
          type: 'response.done',
          response: { id: responseId, status: 'completed', output: [] },
        });
        return;
      }
      if (event.type === 'response.cancel') {
        const responseId = typeof event.response_id === 'string' ? event.response_id : 'resp_mock';
        framer.sendJson({
          type: 'response.done',
          response: { id: responseId, status: 'cancelled', output: [] },
        });
        return;
      }
      framer.sendJson({
        type: 'error',
        error: { type: 'invalid_request_error', message: `Mock: unsupported event ${String(event.type)}` },
      });
    },
    () => {},
  );
  framer.sendJson({
    type: 'session.created',
    session: {
      type: 'realtime',
      object: 'realtime.session',
      id: 'sess_mock',
      model,
      output_modalities: ['audio'],
      audio: {
        output: {
          format: { type: 'audio/pcm', rate: 24000 },
          voice: 'marin',
          speed: 1,
        },
      },
    },
  });
  return {
    feed: (chunk: Buffer) => framer.feed(chunk),
    close: () => framer.sendClose(),
  };
}

function proxyRealtime(req: IncomingMessage, socket: Duplex, head: Buffer, url: URL, call: Call): void {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined || Array.isArray(value)) continue;
    const lower = name.toLowerCase();
    if (lower === 'host' || lower === 'authorization') continue;
    headers[lower] = value;
  }
  headers.authorization = `Bearer ${OPENAI_KEY}`;
  headers.host = 'api.openai.com';
  const upstreamReq = https.request({
    hostname: 'api.openai.com',
    port: 443,
    path: `${url.pathname}${url.search}`,
    method: 'GET',
    headers,
  });
  upstreamReq.on('upgrade', (res, upstreamSocket, upstreamHead) => {
    call.status = 101;
    call.ms = Date.now() - new Date(call.at).getTime();
    socket.write('HTTP/1.1 101 Switching Protocols\r\n');
    for (const [name, value] of Object.entries(res.headers)) {
      if (value === undefined) continue;
      const text = Array.isArray(value) ? value.join(', ') : value;
      socket.write(`${name}: ${text}\r\n`);
    }
    socket.write('\r\n');
    if (upstreamHead.length > 0) socket.write(upstreamHead);
    if (head.length > 0) upstreamSocket.write(head);
    socket.pipe(upstreamSocket);
    upstreamSocket.pipe(socket);
    const closeBoth = () => {
      socket.destroy();
      upstreamSocket.destroy();
    };
    socket.on('error', closeBoth);
    upstreamSocket.on('error', closeBoth);
    socket.on('close', closeBoth);
    upstreamSocket.on('close', closeBoth);
  });
  upstreamReq.on('response', (res) => {
    call.status = res.statusCode ?? 502;
    res.resume();
    rejectUpgrade(socket, res.statusCode ?? 502, 'Upstream refused');
  });
  upstreamReq.on('error', () => {
    call.status = 502;
    rejectUpgrade(socket, 502, 'Bad Gateway');
  });
  upstreamReq.end();
}
