import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buildSettings, DEFAULT_SETTINGS, type Settings } from '@cortecho/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type WebSocket as ServerWebSocket, WebSocketServer, WebSocket as WsWebSocket } from 'ws';
import { createOpenAiProvider } from './openai.ts';
import { synthesizeOpenAiRealtime } from './openai-tts.ts';

const KEY = 'sk-test-secret-key';

function settings(changes: Record<string, unknown> = {}): Settings {
  return buildSettings({
    ...DEFAULT_SETTINGS,
    'openai.apiKey': KEY,
    ...changes,
  });
}

type TestConnection = {
  ws: ServerWebSocket;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  messages: Record<string, unknown>[];
  closed: Promise<number>;
};

async function startWs(
  onEvent: (connection: TestConnection, event: Record<string, unknown>) => void,
  options: { beforeUpgrade?: (attempt: number) => Promise<boolean> | boolean } = {},
): Promise<{
  baseUrl: string;
  wss: WebSocketServer;
  connections: () => number;
  attempts: () => number;
  clients: () => number;
  opened: () => TestConnection[];
  close: () => Promise<void>;
}> {
  let attempts = 0;
  const opened: TestConnection[] = [];
  const wss = new WebSocketServer({
    port: 0,
    host: '127.0.0.1',
    verifyClient: (_info, callback) => {
      attempts += 1;
      const attempt = attempts;
      if (!options.beforeUpgrade) {
        callback(true);
        return;
      }
      void Promise.resolve(options.beforeUpgrade(attempt)).then(
        (accepted) => callback(accepted),
        () => callback(false),
      );
    },
  });
  await once(wss, 'listening');
  const port = (wss.address() as AddressInfo).port;
  let count = 0;
  wss.on('connection', (ws, req) => {
    count += 1;
    let resolveClosed: (code: number) => void = () => {};
    const closed = new Promise<number>((resolve) => {
      resolveClosed = resolve;
    });
    const connection: TestConnection = {
      ws,
      url: req.url ?? '',
      headers: req.headers,
      messages: [],
      closed,
    };
    opened.push(connection);
    ws.on('close', (code) => resolveClosed(code));
    ws.on('error', () => {});
    ws.on('message', (raw) => {
      let event: Record<string, unknown>;
      try {
        event = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        return;
      }
      connection.messages.push(event);
      onEvent(connection, event);
    });
  });
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    wss,
    connections: () => count,
    attempts: () => attempts,
    clients: () => wss.clients.size,
    opened: () => opened,
    close: async () => {
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}

function send(ws: ServerWebSocket, event: unknown): void {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(event));
}

function sessionUpdated(event: Record<string, unknown>): Record<string, unknown> {
  return {
    type: 'session.updated',
    session: { ...(event.session as Record<string, unknown>), id: 'sess_test', object: 'realtime.session' },
  };
}

function sendAudio(ws: ServerWebSocket, responseId: string, chunks: Buffer[], status = 'completed'): void {
  send(ws, { type: 'response.created', response: { id: responseId, status: 'in_progress' } });
  chunks.forEach((chunk, index) => {
    send(ws, {
      type: 'response.output_audio.delta',
      response_id: responseId,
      item_id: 'msg_test',
      output_index: 0,
      content_index: index,
      delta: chunk.toString('base64'),
    });
  });
  send(ws, { type: 'response.output_audio.done', response_id: responseId, item_id: 'msg_test' });
  send(ws, {
    type: 'response.done',
    response: {
      id: responseId,
      status,
      ...(status !== 'completed' ? { status_details: { reason: 'test' } } : {}),
    },
  });
}

async function collect(source: AsyncIterable<Buffer>): Promise<Buffer[]> {
  const chunks: Buffer[] = [];
  for await (const chunk of source) chunks.push(chunk);
  return chunks;
}

async function collectResult(source: AsyncIterable<Buffer>): Promise<{
  chunks: Buffer[];
  error: Error | null;
}> {
  const chunks: Buffer[] = [];
  try {
    for await (const chunk of source) chunks.push(chunk);
    return { chunks, error: null };
  } catch (error) {
    return { chunks, error: error as Error };
  }
}

const servers: { close: () => Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  vi.unstubAllGlobals();
});

describe('OpenAI Realtime TTS', () => {
  it('pipelines session.update, item and response.create on open, then waits for session.updated before audio', async () => {
    const connections: TestConnection[] = [];
    const rig = await startWs((connection, event) => {
      connections.push(connection);
      if (event.type !== 'response.create') return;
      // All three frames arrived before the server acknowledged the session:
      // the provider did not wait for session.updated before sending the item.
      const sessionUpdate = connection.messages.find((message) => message.type === 'session.update');
      expect(sessionUpdate).toBeDefined();
      send(connection.ws, sessionUpdated(sessionUpdate as Record<string, unknown>));
      send(connection.ws, {
        type: 'response.created',
        response: { id: 'resp_1', status: 'in_progress' },
      });
      send(connection.ws, {
        type: 'response.output_audio.delta',
        response_id: 'resp_1',
        item_id: 'msg_1',
        output_index: 0,
        content_index: 0,
        delta: Buffer.from([1, 2]).toString('base64'),
      });
      send(connection.ws, {
        type: 'response.output_audio_transcript.delta',
        response_id: 'resp_1',
        item_id: 'msg_1',
        output_index: 0,
        content_index: 0,
        delta: 'Hello',
      });
      send(connection.ws, {
        type: 'response.output_audio.delta',
        response_id: 'resp_1',
        item_id: 'msg_1',
        output_index: 0,
        content_index: 1,
        delta: Buffer.from([3, 4]).toString('base64'),
      });
      send(connection.ws, {
        type: 'response.done',
        response: { id: 'resp_1', status: 'completed' },
      });
    });
    servers.push(rig);
    const transcript: string[] = [];
    const direct = synthesizeOpenAiRealtime({
      apiKey: KEY,
      baseUrl: rig.baseUrl,
      model: 'gpt-realtime-2.1-mini',
      voice: 'nova',
      speed: 2,
      instructions: 'Speak softly.',
      timeoutMs: 20_000,
      text: 'What time is it?',
      signal: new AbortController().signal,
      onTranscriptDelta: (delta) => transcript.push(delta),
    });
    const chunks: Buffer[] = [];
    for await (const chunk of direct) chunks.push(chunk);
    expect(Buffer.concat(chunks)).toEqual(Buffer.from([1, 2, 3, 4]));
    expect(transcript.join('')).toBe('Hello');
    expect(connections[0]?.url).toBe('/v1/realtime?model=gpt-realtime-2.1-mini');
    expect(connections[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(connections[0]?.messages.map((message) => message.type)).toEqual([
      'session.update',
      'conversation.item.create',
      'response.create',
    ]);
    expect(connections[0]?.messages[1]).toMatchObject({
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: expect.stringContaining('What time is it?') }],
      },
    });
    expect(connections[0]?.messages[2]).toEqual({
      type: 'response.create',
      response: { conversation: 'none', output_modalities: ['audio'] },
    });
    expect(connections[0]?.messages[0]).toMatchObject({
      session: {
        reasoning: { effort: 'minimal' },
      },
    });
    expect(rig.connections()).toBe(1);
    await vi.waitFor(() => expect(rig.clients()).toBe(0));
  });

  it('uses the provider defaults, fallback voice, clamped speed, prompt and exact events', async () => {
    let itemText = '';
    let sessionPayload: Record<string, unknown> = {};
    const dedicated = await startWs((connection, event) => {
      if (event.type === 'session.update') {
        sessionPayload = event.session as Record<string, unknown>;
        send(connection.ws, sessionUpdated(event));
      }
      if (event.type === 'conversation.item.create') {
        const item = event.item as { content: { text: string }[] };
        itemText = item.content[0]?.text ?? '';
      }
      if (event.type === 'response.create') {
        sendAudio(connection.ws, 'resp_default', [Buffer.from([7, 8])]);
      }
    });
    servers.push(dedicated);
    const provider = createOpenAiProvider({ openai: { baseUrl: dedicated.baseUrl } });
    const chunks = await collect(
      provider.synthesize(
        'Turn the lights on.',
        new AbortController().signal,
        settings({ 'tts.voice': 'nova', 'tts.speed': 2, 'tts.instructions': 'Speak softly.' }),
      ),
    );
    expect(Buffer.concat(chunks)).toEqual(Buffer.from([7, 8]));
    expect(itemText).toContain('Turn the lights on.');
    expect(sessionPayload).toMatchObject({
      type: 'realtime',
      output_modalities: ['audio'],
      audio: { output: { format: { type: 'audio/pcm', rate: 24000 }, voice: 'shimmer', speed: 1.5 } },
      reasoning: { effort: 'minimal' },
    });
    expect(String(sessionPayload.instructions)).toContain('text-to-speech reader');
    expect(String(sessionPayload.instructions)).toContain('Speak softly.');
    expect(String(sessionPayload.instructions)).toContain('never answer it');
    expect(String(sessionPayload.instructions)).toContain('<tts_');
    expect(dedicated.connections()).toBe(1);
    await vi.waitFor(() => expect(dedicated.clients()).toBe(0));
  });

  it('does not time out a finished response when the consumer drains late', async () => {
    let doneSent: () => void = () => {};
    const sent = new Promise<void>((resolve) => {
      doneSent = resolve;
    });
    const rig = await startWs((connection, event) => {
      if (event.type === 'session.update') send(connection.ws, sessionUpdated(event));
      if (event.type === 'response.create') {
        sendAudio(connection.ws, 'resp_slow', [Buffer.from([1, 1]), Buffer.from([2, 2])]);
        doneSent();
      }
    });
    servers.push(rig);
    const stream = synthesizeOpenAiRealtime({
      apiKey: KEY,
      baseUrl: rig.baseUrl,
      model: 'gpt-realtime-2.1-mini',
      voice: 'marin',
      speed: 1,
      instructions: '',
      timeoutMs: 60,
      text: 'Slow consumer.',
      signal: new AbortController().signal,
    });
    const first = await stream.next();
    expect(first.value).toEqual(Buffer.from([1, 1]));
    await sent;
    const sentAt = performance.now();
    await vi.waitFor(() => expect(performance.now() - sentAt).toBeGreaterThan(80));
    const rest: Buffer[] = [];
    for await (const chunk of stream) rest.push(chunk);
    expect(Buffer.concat(rest)).toEqual(Buffer.from([2, 2]));
    await vi.waitFor(() => expect(rig.clients()).toBe(0));
  });

  it('times out connect, first audio and idle gaps', async () => {
    const connectRig = await startWs(() => {});
    servers.push(connectRig);
    await expect(
      collect(
        synthesizeOpenAiRealtime({
          apiKey: KEY,
          baseUrl: connectRig.baseUrl,
          model: 'gpt-realtime-2.1-mini',
          voice: 'marin',
          speed: 1,
          instructions: '',
          timeoutMs: 60,
          text: 'Connect timeout.',
          signal: new AbortController().signal,
        }),
      ),
    ).rejects.toThrow(/timed out/);

    const firstRig = await startWs((connection, event) => {
      if (event.type === 'session.update') send(connection.ws, sessionUpdated(event));
    });
    servers.push(firstRig);
    await expect(
      collect(
        synthesizeOpenAiRealtime({
          apiKey: KEY,
          baseUrl: firstRig.baseUrl,
          model: 'gpt-realtime-2.1-mini',
          voice: 'marin',
          speed: 1,
          instructions: '',
          timeoutMs: 60,
          text: 'First audio timeout.',
          signal: new AbortController().signal,
        }),
      ),
    ).rejects.toThrow(/no audio/);

    const idleRig = await startWs((connection, event) => {
      if (event.type === 'session.update') send(connection.ws, sessionUpdated(event));
      if (event.type === 'response.create') {
        send(connection.ws, {
          type: 'response.created',
          response: { id: 'resp_idle', status: 'in_progress' },
        });
        send(connection.ws, {
          type: 'response.output_audio.delta',
          response_id: 'resp_idle',
          delta: Buffer.from([5]).toString('base64'),
        });
      }
    });
    servers.push(idleRig);
    const stream = synthesizeOpenAiRealtime({
      apiKey: KEY,
      baseUrl: idleRig.baseUrl,
      model: 'gpt-realtime-2.1-mini',
      voice: 'marin',
      speed: 1,
      instructions: '',
      timeoutMs: 60,
      text: 'Idle timeout.',
      signal: new AbortController().signal,
    });
    expect((await stream.next()).value).toEqual(Buffer.from([5]));
    await expect(stream.next()).rejects.toThrow(/idle/);
  });

  it('cancels the response and closes the socket on abort', async () => {
    let created: () => void = () => {};
    const ready = new Promise<void>((resolve) => {
      created = resolve;
    });
    let cancelReceived: (event: Record<string, unknown>) => void = () => {};
    const cancelled = new Promise<Record<string, unknown>>((resolve) => {
      cancelReceived = resolve;
    });
    const rig = await startWs((connection, event) => {
      if (event.type === 'session.update') send(connection.ws, sessionUpdated(event));
      if (event.type === 'response.cancel') cancelReceived(event);
      if (event.type === 'response.create') {
        send(connection.ws, {
          type: 'response.created',
          response: { id: 'resp_abort', status: 'in_progress' },
        });
        send(connection.ws, {
          type: 'response.output_audio.delta',
          response_id: 'resp_abort',
          delta: Buffer.from([4]).toString('base64'),
        });
        created();
      }
    });
    servers.push(rig);
    const controller = new AbortController();
    const stream = synthesizeOpenAiRealtime({
      apiKey: KEY,
      baseUrl: rig.baseUrl,
      model: 'gpt-realtime-2.1-mini',
      voice: 'marin',
      speed: 1,
      instructions: '',
      timeoutMs: 20_000,
      text: 'Stop this.',
      signal: controller.signal,
    });
    expect((await stream.next()).value).toEqual(Buffer.from([4]));
    await ready;
    const serverWs = [...rig.wss.clients][0] as ServerWebSocket;
    const closed = new Promise<void>((resolve) => {
      if (serverWs.readyState === serverWs.CLOSED) resolve();
      else serverWs.once('close', () => resolve());
    });
    controller.abort(new Error('barge-in'));
    await closed;
    expect(await cancelled).toEqual({ type: 'response.cancel', response_id: 'resp_abort' });
    await expect(stream.next()).rejects.toThrow(/barge-in/);
    await vi.waitFor(() => expect(rig.clients()).toBe(0));
  });

  it('reports errors, redacts the key, rejects failed/incomplete/dropped/empty responses', async () => {
    const errorRig = await startWs((connection, event) => {
      if (event.type === 'session.update') {
        send(connection.ws, {
          type: 'error',
          error: { type: 'invalid_request_error', code: 'bad_key', message: `Bad key ${KEY}` },
        });
      }
    });
    servers.push(errorRig);
    const provider = createOpenAiProvider({ openai: { baseUrl: errorRig.baseUrl } });
    const error = (await collect(
      provider.synthesize(
        'Fail.',
        new AbortController().signal,
        settings({ 'tts.model': 'gpt-realtime-2.1-mini' }),
      ),
    ).catch((reason: unknown) => reason)) as Error;
    expect(error.message).toContain('[redacted]');
    expect(error.message).not.toContain(KEY);
    expect(error.message).toContain('/v1/realtime');
    expect(error.message).toContain('/v1/audio/speech');

    for (const status of ['failed', 'incomplete', 'cancelled']) {
      const rig = await startWs((connection, event) => {
        if (event.type === 'session.update') send(connection.ws, sessionUpdated(event));
        if (event.type === 'response.create') sendAudio(connection.ws, `resp_${status}`, [], status);
      });
      servers.push(rig);
      await expect(
        collect(
          synthesizeOpenAiRealtime({
            apiKey: KEY,
            baseUrl: rig.baseUrl,
            model: 'gpt-realtime-2.1-mini',
            voice: 'marin',
            speed: 1,
            instructions: '',
            timeoutMs: 20_000,
            text: 'Status.',
            signal: new AbortController().signal,
          }),
        ),
      ).rejects.toThrow(new RegExp(status));
    }

    const emptyRig = await startWs((connection, event) => {
      if (event.type === 'session.update') send(connection.ws, sessionUpdated(event));
      if (event.type === 'response.create') {
        send(connection.ws, { type: 'response.done', response: { id: 'resp_empty', status: 'completed' } });
      }
    });
    servers.push(emptyRig);
    await expect(
      collect(
        synthesizeOpenAiRealtime({
          apiKey: KEY,
          baseUrl: emptyRig.baseUrl,
          model: 'gpt-realtime-2.1-mini',
          voice: 'marin',
          speed: 1,
          instructions: '',
          timeoutMs: 20_000,
          text: 'Empty.',
          signal: new AbortController().signal,
        }),
      ),
    ).rejects.toThrow(/without audio/);

    const dropRig = await startWs((connection, event) => {
      if (event.type === 'session.update') send(connection.ws, sessionUpdated(event));
      if (event.type === 'response.create') {
        send(connection.ws, {
          type: 'response.output_audio.delta',
          delta: Buffer.from([9]).toString('base64'),
        });
        connection.ws.terminate();
      }
    });
    servers.push(dropRig);
    const partial: Buffer[] = [];
    const dropError = await (async () => {
      try {
        for await (const chunk of synthesizeOpenAiRealtime({
          apiKey: KEY,
          baseUrl: dropRig.baseUrl,
          model: 'gpt-realtime-2.1-mini',
          voice: 'marin',
          speed: 1,
          instructions: '',
          timeoutMs: 20_000,
          text: 'Drop.',
          signal: new AbortController().signal,
        }))
          partial.push(chunk);
      } catch (reason) {
        return reason as Error;
      }
      return null;
    })();
    expect(Buffer.concat(partial)).toEqual(Buffer.from([9]));
    expect(dropError?.message).toMatch(/closed/);
  });

  it('explains the custom gateway Realtime requirement when the handshake fails', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('no realtime');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = (server.address() as AddressInfo).port;
    servers.push({
      close: () =>
        new Promise<void>((resolve) =>
          server.close(() => {
            resolve();
          }),
        ),
    });
    const provider = createOpenAiProvider({ openai: { baseUrl: `http://127.0.0.1:${port}/v1` } });
    const error = (await collect(
      provider.synthesize('Hello.', new AbortController().signal, settings()),
    ).catch((reason: unknown) => reason)) as Error;
    expect(error.message).toContain('/v1/realtime');
    expect(error.message).toContain('tts.model');
    expect(error.message).toContain('/v1/audio/speech');
  });

  it('keeps legacy/custom models on /v1/audio/speech', async () => {
    const bodies: Record<string, unknown>[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        bodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>);
        res.writeHead(200, { 'content-type': 'audio/pcm' });
        res.end(Buffer.from([9, 9]));
      });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = (server.address() as AddressInfo).port;
    servers.push({
      close: () =>
        new Promise<void>((resolve) =>
          server.close(() => {
            resolve();
          }),
        ),
    });
    const provider = createOpenAiProvider({ openai: { baseUrl: `http://127.0.0.1:${port}/v1` } });
    const chunks = await collect(
      provider.synthesize(
        'Hello.',
        new AbortController().signal,
        settings({ 'tts.model': 'my-tts', 'tts.voice': 'nova', 'tts.speed': 2 }),
      ),
    );
    expect(chunks).toEqual([Buffer.from([9, 9])]);
    expect(bodies[0]).toMatchObject({
      model: 'my-tts',
      voice: 'nova',
      input: 'Hello.',
      response_format: 'pcm',
      speed: 2,
    });
    expect(bodies[0]).toHaveProperty('instructions');

    await collect(
      provider.synthesize(
        'Old.',
        new AbortController().signal,
        settings({ 'tts.model': 'tts-1', 'tts.voice': 'onyx', 'tts.speed': 2 }),
      ),
    );
    expect(bodies[1]).toMatchObject({ model: 'tts-1', voice: 'onyx', speed: 2 });
    expect(bodies[1]).not.toHaveProperty('instructions');
  });

  it('isolates concurrent calls and long text', async () => {
    const rig = await startWs((connection, event) => {
      if (event.type === 'session.update') send(connection.ws, sessionUpdated(event));
      if (event.type === 'response.create') {
        const item = connection.messages.find((message) => message.type === 'conversation.item.create') as
          | { item?: { content?: { text?: string }[] } }
          | undefined;
        const raw = item?.item?.content?.[0]?.text ?? '';
        const byte = raw.includes('Alpha') ? 1 : 2;
        const responseId = byte === 1 ? 'resp_alpha' : 'resp_beta';
        send(connection.ws, {
          type: 'response.created',
          response: { id: responseId, status: 'in_progress' },
        });
        send(connection.ws, {
          type: 'response.output_audio.delta',
          response_id: responseId,
          delta: Buffer.alloc(byte === 1 ? 100 : 200, byte).toString('base64'),
        });
        send(connection.ws, { type: 'response.done', response: { id: responseId, status: 'completed' } });
      }
    });
    servers.push(rig);
    const provider = createOpenAiProvider({ openai: { baseUrl: rig.baseUrl } });
    const longText = `Alpha ${'long text '.repeat(500)}`;
    const [alpha, beta] = await Promise.all([
      collect(
        provider.synthesize(
          longText,
          new AbortController().signal,
          settings({ 'tts.model': 'gpt-realtime-2.1-mini' }),
        ),
      ),
      collect(
        provider.synthesize(
          'Beta',
          new AbortController().signal,
          settings({ 'tts.model': 'gpt-realtime-2.1-mini' }),
        ),
      ),
    ]);
    expect(alpha).toEqual([Buffer.alloc(100, 1)]);
    expect(beta).toEqual([Buffer.alloc(200, 2)]);
    expect(rig.connections()).toBe(2);
    await vi.waitFor(() => expect(rig.clients()).toBe(0));
  });

  it('adds reasoning minimal only for documented reasoning Realtime models', async () => {
    const cases: [string, boolean][] = [
      ['gpt-realtime-2.1-mini', true],
      ['gpt-realtime-2.1', true],
      ['gpt-realtime-2', true],
      ['gpt-realtime-1.5', false],
      ['gpt-realtime-custom', false],
    ];
    for (const [model, expected] of cases) {
      let payload: Record<string, unknown> = {};
      const rig = await startWs((connection, event) => {
        if (event.type === 'session.update') {
          payload = event.session as Record<string, unknown>;
          send(connection.ws, sessionUpdated(event));
        }
        if (event.type === 'response.create') sendAudio(connection.ws, 'resp_reason', [Buffer.from([1])]);
      });
      servers.push(rig);
      const provider = createOpenAiProvider({ openai: { baseUrl: rig.baseUrl } });
      const chunks = await collect(
        provider.synthesize('Reasoning.', new AbortController().signal, settings({ 'tts.model': model })),
      );
      expect(chunks).toEqual([Buffer.from([1])]);
      if (expected) expect(payload.reasoning).toEqual({ effort: 'minimal' });
      else expect(payload).not.toHaveProperty('reasoning');
      await vi.waitFor(() => expect(rig.clients()).toBe(0));
    }
  });

  it('fails when session.updated does not match, an error arrives, or the response ends before confirmation', async () => {
    const mismatchRig = await startWs((connection, event) => {
      if (event.type === 'session.update') {
        const updated = sessionUpdated(event);
        const session = updated.session as { audio: { output: { voice: string } } };
        session.audio.output.voice = 'echo';
        send(connection.ws, updated);
      }
      if (event.type === 'response.create') {
        sendAudio(connection.ws, 'resp_mismatch', [Buffer.from([7])]);
      }
    });
    servers.push(mismatchRig);
    const mismatch = await collectResult(
      createOpenAiProvider({ openai: { baseUrl: mismatchRig.baseUrl } }).synthesize(
        'Wrong settings.',
        new AbortController().signal,
        settings(),
      ),
    );
    expect(mismatch.chunks).toEqual([]);
    expect(mismatch.error?.message).toMatch(/did not apply the requested session settings/);
    await vi.waitFor(() => expect(mismatchRig.clients()).toBe(0));

    let pipelineMessages: string[] = [];
    const errorRig = await startWs((connection, event) => {
      if (event.type === 'response.create') {
        pipelineMessages = connection.messages.map((message) => String(message.type));
        send(connection.ws, {
          type: 'error',
          error: { type: 'invalid_request_error', code: 'bad', message: 'Bad session' },
        });
      }
    });
    servers.push(errorRig);
    const errored = await collectResult(
      synthesizeOpenAiRealtime({
        apiKey: KEY,
        baseUrl: errorRig.baseUrl,
        model: 'gpt-realtime-2.1-mini',
        voice: 'marin',
        speed: 1,
        instructions: '',
        timeoutMs: 20_000,
        text: 'Error event.',
        signal: new AbortController().signal,
      }),
    );
    expect(errored.chunks).toEqual([]);
    expect(errored.error?.message).toMatch(/Bad session/);
    expect(pipelineMessages).toEqual(['session.update', 'conversation.item.create', 'response.create']);
    await vi.waitFor(() => expect(errorRig.clients()).toBe(0));

    const earlyRig = await startWs((connection, event) => {
      if (event.type === 'response.create') {
        send(connection.ws, {
          type: 'response.done',
          response: { id: 'resp_early', status: 'completed' },
        });
      }
    });
    servers.push(earlyRig);
    const early = await collectResult(
      synthesizeOpenAiRealtime({
        apiKey: KEY,
        baseUrl: earlyRig.baseUrl,
        model: 'gpt-realtime-2.1-mini',
        voice: 'marin',
        speed: 1,
        instructions: '',
        timeoutMs: 20_000,
        text: 'Early done.',
        signal: new AbortController().signal,
      }),
    );
    expect(early.chunks).toEqual([]);
    expect(early.error?.message).toMatch(/before the session was confirmed/);
    await vi.waitFor(() => expect(earlyRig.clients()).toBe(0));
  });

  it('pre-opens one idle spare and uses it for the first synthesize', async () => {
    const rig = await startWs((connection, event) => {
      if (event.type === 'session.update') send(connection.ws, sessionUpdated(event));
      if (event.type === 'response.create') sendAudio(connection.ws, 'resp_spare', [Buffer.from([3, 3])]);
    });
    servers.push(rig);
    const provider = createOpenAiProvider({ openai: { baseUrl: rig.baseUrl } }, { spareTtlMs: 5000 });
    const warm = provider.warmUp(settings());
    expect(warm).toMatchObject({ kind: 'openai-realtime' });
    await vi.waitFor(() => expect(rig.opened()).toHaveLength(1));
    const connection = rig.opened()[0] as TestConnection;
    await vi.waitFor(() => expect(connection.ws.readyState).toBe(WsWebSocket.OPEN));
    expect(connection.messages).toEqual([]);

    const chunks = await collect(
      provider.synthesize('Hello.', new AbortController().signal, settings(), warm),
    );
    expect(chunks).toEqual([Buffer.from([3, 3])]);
    expect(rig.opened()).toHaveLength(1);
    expect(connection.messages.map((message) => message.type)).toEqual([
      'session.update',
      'conversation.item.create',
      'response.create',
    ]);
    expect(connection.messages[0]).toMatchObject({
      session: {
        audio: { output: { voice: 'marin' } },
        reasoning: { effort: 'minimal' },
      },
    });
    await vi.waitFor(() => expect(rig.clients()).toBe(0));
  });

  it('never shares one spare between two calls', async () => {
    const rig = await startWs((connection, event) => {
      if (event.type === 'session.update') send(connection.ws, sessionUpdated(event));
      if (event.type === 'response.create') {
        const item = connection.messages.find((message) => message.type === 'conversation.item.create') as
          | { item?: { content?: { text?: string }[] } }
          | undefined;
        const text = item?.item?.content?.[0]?.text ?? '';
        sendAudio(connection.ws, 'resp_shared', [Buffer.from([text.includes('Alpha') ? 1 : 2])]);
      }
    });
    servers.push(rig);
    const provider = createOpenAiProvider({ openai: { baseUrl: rig.baseUrl } }, { spareTtlMs: 5000 });
    const warm = provider.warmUp(settings());
    await vi.waitFor(() => expect(rig.opened()).toHaveLength(1));
    const [alpha, beta] = await Promise.all([
      collect(provider.synthesize('Alpha', new AbortController().signal, settings(), warm)),
      collect(provider.synthesize('Beta', new AbortController().signal, settings(), warm)),
    ]);
    expect(alpha).toEqual([Buffer.from([1])]);
    expect(beta).toEqual([Buffer.from([2])]);
    expect(rig.opened()).toHaveLength(2);
    await vi.waitFor(() => expect(rig.clients()).toBe(0));
  });

  it('closes a spare when the turn ends and after its idle lifetime', async () => {
    const rig = await startWs((connection, event) => {
      if (event.type === 'session.update') send(connection.ws, sessionUpdated(event));
    });
    servers.push(rig);
    const provider = createOpenAiProvider({ openai: { baseUrl: rig.baseUrl } }, { spareTtlMs: 200 });
    const warm = provider.warmUp(settings());
    await vi.waitFor(() => expect(rig.clients()).toBe(1));
    warm?.close();
    await vi.waitFor(() => expect(rig.clients()).toBe(0));
    expect(rig.opened()[0]?.messages).toEqual([]);

    const expiring = provider.warmUp(settings());
    await vi.waitFor(() => expect(rig.clients()).toBe(1));
    await vi.waitFor(() => expect(rig.clients()).toBe(0), { timeout: 1000 });
    expect(rig.opened()).toHaveLength(2);
    expect(rig.opened()[1]?.messages).toEqual([]);
    expiring?.close();
  });

  it('closes a spare when the key or model changes and opens a fresh socket', async () => {
    const rig = await startWs((connection, event) => {
      if (event.type === 'session.update') send(connection.ws, sessionUpdated(event));
      if (event.type === 'response.create') sendAudio(connection.ws, 'resp_key', [Buffer.from([4])]);
    });
    servers.push(rig);
    const provider = createOpenAiProvider({ openai: { baseUrl: rig.baseUrl } }, { spareTtlMs: 5000 });
    const warm = provider.warmUp(settings());
    await vi.waitFor(() => expect(rig.opened()).toHaveLength(1));
    const chunks = await collect(
      provider.synthesize(
        'New key.',
        new AbortController().signal,
        settings({ 'openai.apiKey': 'sk-other-key' }),
        warm,
      ),
    );
    expect(chunks).toEqual([Buffer.from([4])]);
    expect(rig.opened()).toHaveLength(2);
    expect(rig.opened()[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(rig.opened()[1]?.headers.authorization).toBe('Bearer sk-other-key');
    await rig.opened()[0]?.closed;
    await vi.waitFor(() => expect(rig.clients()).toBe(0));

    const modelRig = await startWs((connection, event) => {
      if (event.type === 'session.update') send(connection.ws, sessionUpdated(event));
      if (event.type === 'response.create') sendAudio(connection.ws, 'resp_model', [Buffer.from([5])]);
    });
    servers.push(modelRig);
    const modelProvider = createOpenAiProvider(
      { openai: { baseUrl: modelRig.baseUrl } },
      { spareTtlMs: 5000 },
    );
    const modelWarm = modelProvider.warmUp(settings());
    await vi.waitFor(() => expect(modelRig.opened()).toHaveLength(1));
    const modelChunks = await collect(
      modelProvider.synthesize(
        'New model.',
        new AbortController().signal,
        settings({ 'tts.model': 'gpt-realtime-2.1' }),
        modelWarm,
      ),
    );
    expect(modelChunks).toEqual([Buffer.from([5])]);
    expect(modelRig.opened()).toHaveLength(2);
    expect(modelRig.opened()[1]?.url).toBe('/v1/realtime?model=gpt-realtime-2.1');
    await modelRig.opened()[0]?.closed;
    await vi.waitFor(() => expect(modelRig.clients()).toBe(0));
  });

  it('silently falls back to a fresh socket when the spare is dead or its handshake fails', async () => {
    const deadRig = await startWs((connection, event) => {
      if (event.type === 'session.update') send(connection.ws, sessionUpdated(event));
      if (event.type === 'response.create') sendAudio(connection.ws, 'resp_dead', [Buffer.from([6])]);
    });
    servers.push(deadRig);
    const deadProvider = createOpenAiProvider({ openai: { baseUrl: deadRig.baseUrl } }, { spareTtlMs: 5000 });
    const deadWarm = deadProvider.warmUp(settings());
    await vi.waitFor(() => expect(deadRig.opened()).toHaveLength(1));
    deadRig.opened()[0]?.ws.terminate();
    await vi.waitFor(() => expect(deadRig.clients()).toBe(0));
    const deadChunks = await collect(
      deadProvider.synthesize('Dead spare.', new AbortController().signal, settings(), deadWarm),
    );
    expect(deadChunks).toEqual([Buffer.from([6])]);
    expect(deadRig.opened()).toHaveLength(2);
    await vi.waitFor(() => expect(deadRig.clients()).toBe(0));

    const failedRig = await startWs(
      (connection, event) => {
        if (event.type === 'session.update') send(connection.ws, sessionUpdated(event));
        if (event.type === 'response.create') sendAudio(connection.ws, 'resp_failed', [Buffer.from([7])]);
      },
      { beforeUpgrade: (attempt) => attempt > 1 },
    );
    servers.push(failedRig);
    const failedProvider = createOpenAiProvider(
      { openai: { baseUrl: failedRig.baseUrl } },
      { spareTtlMs: 5000 },
    );
    const failedWarm = failedProvider.warmUp(settings());
    await vi.waitFor(() => expect(failedRig.attempts()).toBe(1));
    const failedChunks = await collect(
      failedProvider.synthesize('Failed spare.', new AbortController().signal, settings(), failedWarm),
    );
    expect(failedChunks).toEqual([Buffer.from([7])]);
    expect(failedRig.attempts()).toBe(2);
    expect(failedRig.opened()).toHaveLength(1);
    await vi.waitFor(() => expect(failedRig.clients()).toBe(0));
  });

  it('awaits a spare that is still connecting instead of opening a duplicate', async () => {
    let release: () => void = () => {};
    const gate = new Promise<boolean>((resolve) => {
      release = () => resolve(true);
    });
    const rig = await startWs(
      (connection, event) => {
        if (event.type === 'session.update') send(connection.ws, sessionUpdated(event));
        if (event.type === 'response.create') sendAudio(connection.ws, 'resp_connecting', [Buffer.from([8])]);
      },
      { beforeUpgrade: () => gate },
    );
    servers.push(rig);
    const provider = createOpenAiProvider({ openai: { baseUrl: rig.baseUrl } }, { spareTtlMs: 5000 });
    const warm = provider.warmUp(settings());
    await vi.waitFor(() => expect(rig.attempts()).toBe(1));
    const pending = collect(
      provider.synthesize('Still connecting.', new AbortController().signal, settings(), warm),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(rig.attempts()).toBe(1);
    release();
    expect(await pending).toEqual([Buffer.from([8])]);
    expect(rig.attempts()).toBe(1);
    expect(rig.opened()).toHaveLength(1);
    await vi.waitFor(() => expect(rig.clients()).toBe(0));
  });

  it('opens no spare for ElevenLabs, a custom speech route or a missing key', async () => {
    const rig = await startWs(() => {});
    servers.push(rig);
    const provider = createOpenAiProvider({ openai: { baseUrl: rig.baseUrl } }, { spareTtlMs: 5000 });
    expect(provider.warmUp(settings({ 'tts.provider': 'elevenlabs' }))).toBeNull();
    expect(provider.warmUp(settings({ 'tts.model': 'my-tts' }))).toBeNull();
    expect(provider.warmUp(settings({ 'openai.apiKey': null }))).toBeNull();
    expect(rig.attempts()).toBe(0);
    expect(rig.opened()).toEqual([]);
  });
});
