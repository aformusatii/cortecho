import net from 'node:net';
import { describe, expect, it } from 'vitest';
import { pcmToWav } from '../pipeline/audio.ts';
import { createTestRuntime, waitUntil } from '../test-support.ts';
import { FakeEcho, syntheticSpeech } from './fake-echo.ts';
import {
  type ApiMessage,
  encodeNoiseFrame,
  NoiseFrameReader,
  NoiseTransportCodec,
  PlaintextCodec,
} from './framing.ts';
import {
  decodeDeviceInfo,
  decodeHomeAssistantAction,
  decodeHomeAssistantStateRequest,
  decodeVoiceAssistantAudio,
  decodeVoiceAssistantRequest,
  encodeAnnounceRequest,
  encodeEmpty,
  encodeHelloRequest,
  encodeHomeAssistantState,
  encodeSetKeyRequest,
  encodeSubscribeVoiceAssistant,
  encodeVoiceAssistantEvent,
  MSG,
  VA_EVENT,
  VA_FEATURE,
} from './messages.ts';
import { NoiseInitiator } from './noise.ts';

// Fidelity behaviours of the fake hassmic that are not exercised by the
// voice-pipeline tests: tested against the simulator directly, with a raw
// client in place of Home Assistant.

type RawClient = {
  socket: net.Socket;
  messages: ApiMessage[];
  send: (type: number, payload: Buffer) => void;
  /** Resolves once this socket is closed, so a test can await the teardown. */
  closed: Promise<void>;
};

/** A plaintext client (no key): hello, then whatever the test sends. */
function rawPlaintextClient(port: number): Promise<RawClient> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    const codec = new PlaintextCodec();
    const messages: ApiMessage[] = [];
    socket.on('data', (chunk) => {
      for (const m of codec.push(chunk)) messages.push(m);
    });
    const closed = new Promise<void>((resolveClose) => socket.once('close', () => resolveClose()));
    socket.once('error', reject);
    socket.once('connect', () => {
      socket.write(codec.encode(MSG.HELLO_REQUEST, encodeHelloRequest('raw')));
      resolve({
        socket,
        messages,
        closed,
        send: (type, payload) => socket.write(codec.encode(type, payload)),
      });
    });
  });
}

/**
 * A Noise client with `key`: handshake, then hello. Once the transport exists
 * every later frame is decoded with it; the old version re-read any frame whose
 * first byte was 0 as another handshake message, which threw NoiseError after
 * the key had changed (an uncaught exception in this event handler).
 */
function rawNoiseClient(port: number, key: Buffer): Promise<RawClient> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    const initiator = new NoiseInitiator(key);
    const reader = new NoiseFrameReader();
    const messages: ApiMessage[] = [];
    let codec: NoiseTransportCodec | null = null;
    let frames = 0;
    let settled = false;
    let closed = false;
    const closedPromise = new Promise<void>((resolveClose) => {
      socket.once('close', () => {
        closed = true;
        resolveClose();
      });
    });
    const fail = (error: unknown): void => {
      if (closed) return; // already torn down: a late frame is not a test failure
      socket.destroy();
      if (!settled) {
        settled = true;
        reject(error);
      }
    };
    socket.on('error', fail);
    socket.on('connect', () => {
      const msg1 = initiator.writeMessage1();
      socket.write(
        Buffer.concat([
          encodeNoiseFrame(Buffer.alloc(0)),
          encodeNoiseFrame(Buffer.concat([Buffer.from([0]), msg1])),
        ]),
      );
    });
    socket.on('data', (chunk) => {
      if (closed) return;
      let bodies: Buffer[];
      try {
        bodies = reader.push(chunk);
      } catch (error) {
        fail(error);
        return;
      }
      for (const body of bodies) {
        if (closed) return;
        if (codec) {
          try {
            messages.push(codec.decodeFrame(body));
          } catch (error) {
            fail(error);
            return;
          }
          continue;
        }
        frames += 1;
        if (frames === 1) continue; // server hello
        if (body[0] !== 0) {
          fail(new Error(`handshake refused: ${body.subarray(1).toString('utf8')}`));
          return;
        }
        try {
          const { transport } = initiator.readMessage2(body.subarray(1));
          codec = new NoiseTransportCodec(transport.send, transport.receive);
          const rest = reader.takeRest();
          if (rest.length > 0) for (const m of codec.push(rest)) messages.push(m);
          socket.write(codec.encode(MSG.HELLO_REQUEST, encodeHelloRequest('raw')));
        } catch (error) {
          fail(error);
          return;
        }
        if (!settled) {
          settled = true;
          resolve({
            socket,
            messages,
            closed: closedPromise,
            send: (type, payload) => {
              if (codec && !socket.destroyed) socket.write(codec.encode(type, payload));
            },
          });
        }
      }
    });
  });
}

const WAV = () => pcmToWav(Buffer.alloc(1600, 1), 16_000);

describe('fidelity (proto_esphome.c behaviours)', () => {
  it('closes a zero-PSK connection once a key is set (F3)', async () => {
    const zero = Buffer.alloc(32);
    const key = Buffer.alloc(32, 9);
    const echo = new FakeEcho({ apiKey: null });
    const port = await echo.start();
    const a = await rawNoiseClient(port, zero);
    const b = await rawNoiseClient(port, zero);
    // Both links are fully established (the server answered HELLO) before any
    // key exists, so the key switch cannot racily land mid-handshake.
    await waitUntil(() => a.messages.some((message) => message.type === MSG.HELLO_RESPONSE));
    await waitUntil(() => b.messages.some((message) => message.type === MSG.HELLO_RESPONSE));
    // A sets the device key over its zero-PSK link.
    a.send(MSG.NOISE_ENCRYPTION_SET_KEY_REQUEST, encodeSetKeyRequest(key.toString('base64')));
    await waitUntil(() => echo.apiKey !== null);
    // B connected before the key existed: its next message closes the link.
    b.send(MSG.PING_REQUEST, Buffer.alloc(0));
    await b.closed;
    expect(echo.echoLog).toContain('encryption: closing a connection without the key');
    await echo.stop();
    // No frame is decoded after the teardown: the helper ignores late data once
    // its socket is closed instead of throwing from the data handler.
    a.socket.destroy();
    await a.closed;
  });

  it('fetches the reply early on INTENT_PROGRESS with tts_start_streaming (F13)', async () => {
    const fetched: string[] = [];
    const echo = new FakeEcho({
      fetchAudio: async (url) => {
        fetched.push(url);
        return WAV();
      },
    });
    const port = await echo.start();
    const client = await rawPlaintextClient(port);
    client.send(MSG.SUBSCRIBE_VOICE_ASSISTANT_REQUEST, encodeSubscribeVoiceAssistant(true));
    await waitUntil(() => echo.isSubscribed);
    client.send(
      MSG.VOICE_ASSISTANT_EVENT_RESPONSE,
      encodeVoiceAssistantEvent(VA_EVENT.INTENT_PROGRESS, {
        tts_start_streaming: '1',
        url: 'http://x/a.wav',
      }),
    );
    const media = await echo.waitForPlayed();
    expect(media.url).toBe('http://x/a.wav');
    expect(fetched).toEqual(['http://x/a.wav']);
    await echo.stop();
  });

  it('ends the run when RUN_END arrives while still streaming (F15)', async () => {
    const echo = new FakeEcho();
    const port = await echo.start();
    const client = await rawPlaintextClient(port);
    client.send(MSG.SUBSCRIBE_VOICE_ASSISTANT_REQUEST, encodeSubscribeVoiceAssistant(true));
    await waitUntil(() => echo.isSubscribed);
    const run = echo.runPipeline(Buffer.alloc(16_000 * 2 * 60)); // long enough to stay streaming
    await waitUntil(() => client.messages.some((m) => m.type === MSG.VOICE_ASSISTANT_AUDIO));
    client.send(MSG.VOICE_ASSISTANT_EVENT_RESPONSE, encodeVoiceAssistantEvent(VA_EVENT.RUN_END, {}));
    await run;
    // finishPipeline ends the stream (end-of-audio) and aborts (start=false), in that order.
    await waitUntil(() =>
      client.messages.some(
        (m) => m.type === MSG.VOICE_ASSISTANT_REQUEST && !decodeVoiceAssistantRequest(m.payload).start,
      ),
    );
    const endAudio = client.messages.some(
      (m) => m.type === MSG.VOICE_ASSISTANT_AUDIO && decodeVoiceAssistantAudio(m.payload).end,
    );
    const stop = client.messages.some(
      (m) => m.type === MSG.VOICE_ASSISTANT_REQUEST && !decodeVoiceAssistantRequest(m.payload).start,
    );
    expect(endAudio).toBe(true);
    expect(stop).toBe(true);
    await echo.stop();
  });

  it('gives up after the pipeline timeout while streaming (F20)', async () => {
    const echo = new FakeEcho({ pipelineTimeoutMs: 50 });
    const port = await echo.start();
    const client = await rawPlaintextClient(port);
    client.send(MSG.SUBSCRIBE_VOICE_ASSISTANT_REQUEST, encodeSubscribeVoiceAssistant(true));
    await waitUntil(() => echo.isSubscribed);
    await echo.runPipeline(Buffer.alloc(16_000 * 2 * 60));
    expect(echo.timedOut).toBe(true);
    expect(echo.echoLog).toContain('pipeline timeout');
    await echo.stop();
  });

  it('plays the preannounce then the media, and listens after start_conversation (F21)', async () => {
    const fetched: string[] = [];
    const echo = new FakeEcho({
      fetchAudio: async (url) => {
        fetched.push(url);
        return WAV();
      },
    });
    const port = await echo.start();
    const client = await rawPlaintextClient(port);
    client.send(MSG.SUBSCRIBE_VOICE_ASSISTANT_REQUEST, encodeSubscribeVoiceAssistant(true));
    await waitUntil(() => echo.isSubscribed);
    client.send(
      MSG.VOICE_ASSISTANT_ANNOUNCE_REQUEST,
      encodeAnnounceRequest({
        mediaId: 'http://x/media.wav',
        text: 'Dinner is ready.',
        preannounceMediaId: 'http://x/pre.wav',
        startConversation: true,
      }),
    );
    await waitUntil(() => echo.announcements.length === 1);
    expect(fetched).toEqual(['http://x/pre.wav', 'http://x/media.wav']);
    expect(echo.announcements[0]).toMatchObject({ mediaId: 'http://x/media.wav', success: true });
    await waitUntil(() => echo.runs === 1); // start_conversation opened a follow-up run
    await echo.stop();
  });
});

describe('stop word (F11)', () => {
  it('cancels the run on a stop word, quietly, and drops what follows', async () => {
    const echo = new FakeEcho();
    const port = await echo.start();
    const ctx = createTestRuntime({ echoPort: port });
    echo.fetchAudio = ctx.fetchAudio;
    ctx.client.start();
    await waitUntil(() => echo.isSubscribed && ctx.client.isConnected);
    ctx.services.sttResult = async () => 'Computer, stop';
    await echo.runPipeline(syntheticSpeech());
    await waitUntil(() => echo.aborted);
    expect(echo.errorSounds).toBe(0);
    expect(echo.eventTypes()).toEqual(['run_start', 'stt_start', 'stt_vad_end', 'stt_end']);
    expect(echo.eventTypes()).not.toContain('intent_start');
    await waitUntil(() => ctx.pipeline.lastTurn?.outcome === 'aborted');
    await ctx.client.stop();
    await echo.stop();
    ctx.sqlite.close();
  });
});

describe('one mic (smoke-suite primitives)', () => {
  it('cuts a playing reply on barge-in, then starts a new run (main.c local wake while SPEAKING)', async () => {
    const echo = new FakeEcho({ fetchAudio: async () => WAV(), playedDelayMs: 10_000 });
    const port = await echo.start();
    const client = await rawPlaintextClient(port);
    client.send(MSG.SUBSCRIBE_VOICE_ASSISTANT_REQUEST, encodeSubscribeVoiceAssistant(true));
    await waitUntil(() => echo.isSubscribed);
    client.send(
      MSG.VOICE_ASSISTANT_EVENT_RESPONSE,
      encodeVoiceAssistantEvent(VA_EVENT.TTS_END, { url: 'http://x/reply.wav' }),
    );
    await waitUntil(() => echo.state === 'speaking');
    const cutAt = Date.now();
    expect(echo.bargeIn(Buffer.alloc(4096))).toBe(true);
    await waitUntil(() =>
      client.messages.some(
        (m) => m.type === MSG.VOICE_ASSISTANT_REQUEST && decodeVoiceAssistantRequest(m.payload).start,
      ),
    );
    expect(Date.now() - cutAt).toBeLessThan(5_000); // the 10 s reply was cut, not played out
    expect(echo.echoLog).toContain('barge-in');
    expect(echo.runs).toBe(1);
    expect(echo.bargeIn(Buffer.alloc(4096))).toBe(false); // nothing plays now
    await echo.stop();
  });

  it('sends spoken words in place of the room audio, not next to it', async () => {
    const echo = new FakeEcho();
    const port = await echo.start();
    const client = await rawPlaintextClient(port);
    client.send(MSG.SUBSCRIBE_VOICE_ASSISTANT_REQUEST, encodeSubscribeVoiceAssistant(true));
    await waitUntil(() => echo.isSubscribed);
    const request = Buffer.alloc(16_000 * 2); // 1 s; the run streams 35 s of room after it
    const run = echo.runPipeline(request);
    await waitUntil(() => client.messages.some((m) => m.type === MSG.VOICE_ASSISTANT_AUDIO));
    await echo.feedAudio(Buffer.alloc(4096 * 3, 0x7f));
    await run;
    const chunks = client.messages
      .filter((m) => m.type === MSG.VOICE_ASSISTANT_AUDIO)
      .map((m) => decodeVoiceAssistantAudio(m.payload))
      .filter((audio) => !audio.end);
    expect(chunks.filter((audio) => audio.data[0] === 0x7f)).toHaveLength(3);
    // One stream: the same number of chunks as without the words (1 s + 35 s room).
    expect(chunks).toHaveLength(Math.ceil((16_000 * 2 * 36) / 4096));
    await echo.stop();
  });

  it('opens a run with the wake sound, and words come only after it', async () => {
    const echo = new FakeEcho({ wakeSoundDbfs: -38, roomNoiseDbfs: -60, followUpAudio: Buffer.alloc(0) });
    const port = await echo.start();
    const client = await rawPlaintextClient(port);
    client.send(MSG.SUBSCRIBE_VOICE_ASSISTANT_REQUEST, encodeSubscribeVoiceAssistant(true));
    await waitUntil(() => echo.isSubscribed);
    const run = echo.runPipeline(Buffer.alloc(0));
    await echo.feedAudio(Buffer.alloc(4096, 0x7f));
    await run;
    const chunks = client.messages
      .filter((m) => m.type === MSG.VOICE_ASSISTANT_AUDIO)
      .map((m) => decodeVoiceAssistantAudio(m.payload))
      .filter((audio) => !audio.end);
    const soundChunks = Math.ceil((16_000 * 2 * 0.65) / 4096);
    const firstWords = chunks.findIndex((audio) => audio.data[0] === 0x7f && audio.data[1] === 0x7f);
    expect(firstWords).toBeGreaterThanOrEqual(soundChunks - 1);
    // The sound is louder than the room: the start of the stream is not silence.
    const peak = (data: Buffer) => {
      let max = 0;
      for (let i = 0; i + 1 < data.length; i += 2) max = Math.max(max, Math.abs(data.readInt16LE(i)));
      return max;
    };
    expect(peak(chunks[0]?.data ?? Buffer.alloc(0))).toBeGreaterThan(
      peak(chunks.at(-1)?.data ?? Buffer.alloc(0)) * 5,
    );
    await echo.stop();
  });
});

describe('adoption simulation', () => {
  it('counts connections, refuses beyond maxClients and keeps the peak right', async () => {
    const echo = new FakeEcho({ maxClients: 1 });
    const port = await echo.start();
    try {
      const first = await rawPlaintextClient(port);
      await waitUntil(() => echo.openConnections === 1);
      // hassmic refuses the extra socket: the first one keeps the slot.
      await rawPlaintextClient(port);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(echo.connectionsAccepted).toBe(1);
      expect(echo.openConnections).toBe(1);
      expect(echo.maxOpenConnections).toBe(1);

      first.socket.destroy();
      await waitUntil(() => echo.openConnections === 0);
      const next = await rawPlaintextClient(port);
      await waitUntil(() => echo.connectionsAccepted === 2);
      next.socket.destroy();
    } finally {
      await echo.stop();
    }
  });

  it('serves the configured voice assistant feature bits', async () => {
    const echo = new FakeEcho({ voiceAssistantFlags: VA_FEATURE.VOICE_ASSISTANT });
    const port = await echo.start();
    try {
      const client = await rawPlaintextClient(port);
      client.send(MSG.DEVICE_INFO_REQUEST, Buffer.alloc(0));
      await waitUntil(() => client.messages.some((m) => m.type === MSG.DEVICE_INFO_RESPONSE));
      const payload = client.messages.find((m) => m.type === MSG.DEVICE_INFO_RESPONSE)?.payload;
      expect(decodeDeviceInfo(payload as Buffer).voiceAssistantFeatureFlags).toBe(VA_FEATURE.VOICE_ASSISTANT);
      client.socket.destroy();
    } finally {
      await echo.stop();
    }
  });

  it('loses the SetKey answer after storing the key, or without storing it', async () => {
    const key = Buffer.alloc(32, 9);
    const zero = Buffer.alloc(32);
    const stored = new FakeEcho({ loseSetKeyResponses: 1, storeKeyWhenLost: true });
    const storedPort = await stored.start();
    try {
      const client = await rawNoiseClient(storedPort, zero);
      client.send(MSG.NOISE_ENCRYPTION_SET_KEY_REQUEST, encodeSetKeyRequest(key.toString('base64')));
      await waitUntil(() => stored.apiKey !== null);
      await waitUntil(() => client.socket.destroyed);
      expect(stored.setKeyRequests).toBe(1);
      expect(stored.echoLog).toContain('set-key: answer lost');
    } finally {
      await stored.stop();
    }

    const dropped = new FakeEcho({ loseSetKeyResponses: 1 });
    const droppedPort = await dropped.start();
    try {
      const client = await rawNoiseClient(droppedPort, zero);
      client.send(MSG.NOISE_ENCRYPTION_SET_KEY_REQUEST, encodeSetKeyRequest(key.toString('base64')));
      await waitUntil(() => client.socket.destroyed);
      expect(dropped.apiKey).toBeNull();
      expect(dropped.setKeyRequests).toBe(1);
    } finally {
      await dropped.stop();
    }
  });
});

describe('R9/R10 simulator', () => {
  it('delivers Home Assistant actions and state requests over the keyed link, and records the answer', async () => {
    const key = Buffer.alloc(32, 21);
    const echo = new FakeEcho({ apiKey: key });
    const port = await echo.start();
    const client = await rawNoiseClient(port, key);
    try {
      await waitUntil(() => client.messages.some((message) => message.type === MSG.HELLO_RESPONSE));
      expect(echo.haActionsSubscribed).toBe(false);
      expect(
        echo.sendHomeAssistantAction({ service: 'assist_satellite.announce', data: { message: 'Hi' } }),
      ).toBe(false);

      client.send(MSG.SUBSCRIBE_HOMEASSISTANT_SERVICES_REQUEST, encodeEmpty());
      client.send(MSG.SUBSCRIBE_HOMEASSISTANT_STATES_REQUEST, encodeEmpty());
      await waitUntil(() => echo.haActionsSubscribed && echo.haStatesSubscribed);

      expect(
        echo.sendHomeAssistantAction({
          service: 'assist_satellite.announce',
          data: { message: 'Dinner is ready' },
          dataTemplate: { entity_id: 'assist_satellite.kitchen' },
        }),
      ).toBe(true);
      await waitUntil(() => client.messages.some((m) => m.type === MSG.HOMEASSISTANT_ACTION_REQUEST));
      const action = client.messages.filter((m) => m.type === MSG.HOMEASSISTANT_ACTION_REQUEST).at(-1);
      if (!action) throw new Error('expected an action');
      expect(decodeHomeAssistantAction(action.payload)).toMatchObject({
        service: 'assist_satellite.announce',
        data: { message: 'Dinner is ready' },
        isEvent: false,
      });

      expect(echo.scanTag('hassmic_abc')).toBe(true);
      await waitUntil(() =>
        client.messages
          .filter((m) => m.type === MSG.HOMEASSISTANT_ACTION_REQUEST)
          .some((m) => decodeHomeAssistantAction(m.payload).service === 'esphome.tag_scanned'),
      );

      expect(echo.requestHomeAssistantState('tag.hassmic_abc')).toBe(true);
      await waitUntil(() =>
        client.messages.some((m) => m.type === MSG.SUBSCRIBE_HOMEASSISTANT_STATE_RESPONSE),
      );
      const request = client.messages
        .filter((m) => m.type === MSG.SUBSCRIBE_HOMEASSISTANT_STATE_RESPONSE)
        .at(-1);
      if (!request) throw new Error('expected a state request');
      expect(decodeHomeAssistantStateRequest(request.payload)).toEqual({
        entityId: 'tag.hassmic_abc',
        once: true,
      });

      client.send(
        MSG.HOMEASSISTANT_STATE_RESPONSE,
        encodeHomeAssistantState({ entityId: 'tag.hassmic_abc', state: '2026-12-05T12:00:00.000Z' }),
      );
      await waitUntil(() => echo.homeAssistantStates.length === 1);
      expect(echo.homeAssistantStates[0]).toEqual({
        entityId: 'tag.hassmic_abc',
        state: '2026-12-05T12:00:00.000Z',
      });
    } finally {
      client.socket.destroy();
      await echo.stop();
    }
  });

  it('keeps arbitration traffic off plaintext links, as hassmic does', async () => {
    const echo = new FakeEcho();
    const port = await echo.start();
    const client = await rawPlaintextClient(port);
    try {
      client.send(MSG.SUBSCRIBE_HOMEASSISTANT_SERVICES_REQUEST, encodeEmpty());
      client.send(MSG.SUBSCRIBE_HOMEASSISTANT_STATES_REQUEST, encodeEmpty());
      await waitUntil(() => echo.haActionsSubscribed && echo.haStatesSubscribed);

      // `arb_scan` and `arb_request` send only to a keyed client.
      expect(echo.scanTag('hassmic_plain')).toBe(false);
      expect(echo.requestHomeAssistantState('tag.hassmic_plain')).toBe(false);
      // An answer over a plaintext link is ignored too (hassmic's HA_STATE).
      client.send(
        MSG.HOMEASSISTANT_STATE_RESPONSE,
        encodeHomeAssistantState({ entityId: 'tag.hassmic_plain', state: '2026-12-05T12:00:00.000Z' }),
      );
      // Same link and ordered: the ping's answer proves the state was handled.
      client.send(MSG.PING_REQUEST, encodeEmpty());
      await waitUntil(() => client.messages.some((message) => message.type === MSG.PING_RESPONSE));
      expect(echo.homeAssistantStates).toHaveLength(0);
    } finally {
      client.socket.destroy();
      await echo.stop();
    }
  });

  it('emits one event message per occurrence to state subscribers', async () => {
    const echo = new FakeEcho();
    const port = await echo.start();
    const client = await rawPlaintextClient(port);
    try {
      client.send(MSG.SUBSCRIBE_STATES, encodeEmpty());
      // Wait for the initial states, so the subscription is in place.
      await waitUntil(() => client.messages.some((m) => m.type === MSG.MEDIA_PLAYER_STATE));
      echo.emitEvent('button', 'single');
      echo.emitEvent('button', 'double');
      await waitUntil(() => client.messages.filter((m) => m.type === MSG.EVENT).length >= 2);
      expect(client.messages.filter((m) => m.type === MSG.EVENT).length).toBe(2);
    } finally {
      client.socket.destroy();
      await echo.stop();
    }
  });
});
