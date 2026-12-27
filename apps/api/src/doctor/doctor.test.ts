import type { EchoProbeResult } from '@cortecho/shared';
import { describe, expect, it } from 'vitest';
import { FakeEcho } from '../esphome/fake-echo.ts';
import { createTestRuntime } from '../test-support.ts';
import { runDoctor } from './checks.ts';

describe('runDoctor', () => {
  it('fails when no Echo is configured, without touching the network', async () => {
    const ctx = createTestRuntime();
    try {
      const report = await runDoctor({
        config: ctx.runtime.config,
        settings: ctx.settings,
        devices: [],
        production: false,
        env: {},
        fetchImpl: async () => new Response('{}', { status: 200 }),
      });
      expect(report.ok).toBe(false);
      expect(report.checks.find((check) => check.name === 'Echoes')?.status).toBe('fail');
    } finally {
      ctx.sqlite.close();
    }
  });

  it('warns about ignored environment settings and a time-zone mismatch', async () => {
    const ctx = createTestRuntime();
    try {
      ctx.settings.apply({ 'assistant.timeZone': 'Europe/Paris' }, ctx.settings.version);
      const report = await runDoctor({
        config: ctx.runtime.config,
        settings: ctx.settings,
        devices: [],
        production: false,
        env: { TZ: 'Europe/Berlin', OPENAI_TIMEOUT_MS: '30000' },
        fetchImpl: async () => new Response('{}', { status: 200 }),
      });
      const envCheck = report.checks.find((check) => check.name === 'environment');
      expect(envCheck?.status).toBe('warn');
      expect(envCheck?.detail).toContain('OPENAI_TIMEOUT_MS');
      expect(envCheck?.detail).toContain('Europe/Berlin');
    } finally {
      ctx.sqlite.close();
    }
  });

  it('reports an Echo that requires a key the device does not have', async () => {
    const fake = new FakeEcho({ apiKey: Buffer.alloc(32, 7) });
    const port = await fake.start();
    const ctx = createTestRuntime({ devices: [{ name: 'Kitchen', port }] });
    try {
      const report = await runDoctor({
        config: ctx.runtime.config,
        settings: ctx.settings,
        devices: ctx.repository.list(),
        production: false,
        env: {},
        fetchImpl: async () => new Response('[]', { status: 200 }),
      });
      const echoCheck = report.checks.find((check) => check.name === 'Echo Kitchen');
      expect(echoCheck?.status).toBe('fail');
      expect(echoCheck?.detail).toContain('requires an API key');
    } finally {
      await fake.stop();
      ctx.sqlite.close();
    }
  });

  it('reports the reply address from the setting, and fails in production without one', async () => {
    const ctx = createTestRuntime({ devices: [{ name: 'Kitchen', port: 26053 }], production: true });
    try {
      const failing = await runDoctor({
        config: ctx.runtime.config,
        settings: ctx.settings,
        devices: ctx.repository.list(),
        production: true,
        env: {},
        probe: async (): Promise<EchoProbeResult> => ({ reachable: false, code: 'unreachable' }),
        fetchImpl: async () => new Response('{}', { status: 200 }),
      });
      const missing = failing.checks.find((check) => check.name === 'reply address');
      expect(missing?.status).toBe('fail');
      expect(missing?.fix).toContain('Settings → Network');

      ctx.settings.apply({ 'network.replyBaseUrl': 'http://192.168.1.10:3000' }, ctx.settings.version);
      const passing = await runDoctor({
        config: ctx.runtime.config,
        settings: ctx.settings,
        devices: ctx.repository.list(),
        production: true,
        env: {},
        probe: async (): Promise<EchoProbeResult> => ({ reachable: false, code: 'unreachable' }),
        fetchImpl: async () => new Response('{}', { status: 200 }),
      });
      expect(passing.checks.find((check) => check.name === 'reply address')).toMatchObject({
        status: 'pass',
        detail: expect.stringContaining('http://192.168.1.10:3000'),
      });
    } finally {
      ctx.sqlite.close();
    }
  });

  it('does not list REPLY_AUDIO_BASE_URL as ignored until it is stored', async () => {
    const ctx = createTestRuntime();
    try {
      const before = await runDoctor({
        config: ctx.runtime.config,
        settings: ctx.settings,
        devices: [],
        production: false,
        env: { REPLY_AUDIO_BASE_URL: 'http://192.168.1.10:3000' },
        fetchImpl: async () => new Response('{}', { status: 200 }),
      });
      expect(before.checks.find((check) => check.name === 'environment')?.status).toBe('pass');

      ctx.settings.apply({ 'network.replyBaseUrl': 'http://192.168.1.10:3000' }, ctx.settings.version);
      const after = await runDoctor({
        config: ctx.runtime.config,
        settings: ctx.settings,
        devices: [],
        production: false,
        env: { REPLY_AUDIO_BASE_URL: 'http://192.168.1.10:3000' },
        fetchImpl: async () => new Response('{}', { status: 200 }),
      });
      expect(after.checks.find((check) => check.name === 'environment')?.detail).toContain(
        'REPLY_AUDIO_BASE_URL',
      );
    } finally {
      ctx.sqlite.close();
    }
  });

  it('checks ElevenLabs only when a stage selects it', async () => {
    const ctx = createTestRuntime();
    try {
      const before = await runDoctor({
        config: ctx.runtime.config,
        settings: ctx.settings,
        devices: [],
        production: false,
        env: {},
        fetchImpl: async () => new Response('{}', { status: 200 }),
      });
      expect(before.checks.some((check) => check.name.startsWith('ElevenLabs'))).toBe(false);

      ctx.settings.apply({ 'stt.provider': 'elevenlabs' }, ctx.settings.version);
      const missing = await runDoctor({
        config: ctx.runtime.config,
        settings: ctx.settings,
        devices: [],
        production: false,
        env: {},
        fetchImpl: async () => new Response('{}', { status: 200 }),
      });
      expect(missing.checks.find((check) => check.name === 'ElevenLabs key')).toMatchObject({
        status: 'fail',
        fix: expect.stringContaining('Settings → Providers'),
      });
      expect(missing.checks.find((check) => check.name === 'ElevenLabs transcription model')).toMatchObject({
        status: 'pass',
      });
      expect(missing.checks.find((check) => check.name === 'ElevenLabs endpoint')?.status).toBe('skip');
    } finally {
      ctx.sqlite.close();
    }
  });

  it('passes the ElevenLabs endpoint check with a key, and warns about an unknown model', async () => {
    const ctx = createTestRuntime();
    try {
      ctx.settings.apply(
        {
          'tts.provider': 'elevenlabs',
          'tts.elevenlabsModel': 'my-custom-model',
          'elevenlabs.apiKey': 'el-key',
        },
        ctx.settings.version,
      );
      const report = await runDoctor({
        config: ctx.runtime.config,
        settings: ctx.settings,
        devices: [],
        production: false,
        env: {},
        fetchImpl: async () => new Response('{}', { status: 200 }),
      });
      expect(report.checks.find((check) => check.name === 'ElevenLabs key')?.status).toBe('pass');
      expect(report.checks.find((check) => check.name === 'ElevenLabs endpoint')?.status).toBe('pass');
      expect(report.checks.find((check) => check.name === 'ElevenLabs voice model')?.status).toBe('warn');
      // The OpenAI TTS deprecation warning does not apply to an ElevenLabs voice.
      expect(report.checks.some((check) => check.name === 'TTS model')).toBe(false);
    } finally {
      ctx.sqlite.close();
    }
  });

  it('reports the effective OpenAI TTS route for retired and custom models', async () => {
    const ctx = createTestRuntime();
    try {
      ctx.settings.apply({ 'tts.model': 'gpt-4o-mini-tts', 'tts.voice': 'nova' }, ctx.settings.version);
      const report = await runDoctor({
        config: ctx.runtime.config,
        settings: ctx.settings,
        devices: [],
        production: false,
        env: {},
        fetchImpl: async () => new Response('{}', { status: 200 }),
      });
      const check = report.checks.find((entry) => entry.name === 'TTS model');
      expect(check?.status).toBe('warn');
      expect(check?.detail).toContain('gpt-realtime-2.1-mini');
      expect(check?.detail).toContain('shimmer');

      const custom = await runDoctor({
        config: {
          ...ctx.runtime.config,
          openai: { ...ctx.runtime.config.openai, baseUrl: 'http://gw:8080/v1' },
        },
        settings: ctx.settings,
        devices: [],
        production: false,
        env: {},
        fetchImpl: async () => new Response('{}', { status: 200 }),
      });
      const customCheck = custom.checks.find((entry) => entry.name === 'TTS model');
      expect(customCheck?.status).toBe('pass');
      expect(customCheck?.detail).toContain('/v1/audio/speech');
    } finally {
      ctx.sqlite.close();
    }
  });

  describe('ElevenLabs endpoint check', () => {
    async function elevenLabsEndpoint(fetchImpl: typeof fetch) {
      const ctx = createTestRuntime();
      try {
        ctx.settings.apply(
          { 'tts.provider': 'elevenlabs', 'elevenlabs.apiKey': 'el-key' },
          ctx.settings.version,
        );
        const report = await runDoctor({
          config: ctx.runtime.config,
          settings: ctx.settings,
          devices: [],
          production: false,
          env: {},
          fetchImpl,
        });
        return report.checks.find((check) => check.name === 'ElevenLabs endpoint');
      } finally {
        ctx.sqlite.close();
      }
    }

    const scoped = (permission: string) =>
      Response.json(
        {
          detail: {
            type: 'authentication_error',
            code: 'unauthorized',
            status: 'missing_permissions',
            message: `The API key you used is missing the permission ${permission} to execute this operation.`,
          },
        },
        { status: 401 },
      );

    it('passes when the key can list voices and models, without making a paid call', async () => {
      const urls: string[] = [];
      const endpoint = await elevenLabsEndpoint(async (input) => {
        urls.push(String(input));
        return Response.json({});
      });
      expect(endpoint).toMatchObject({ status: 'pass' });
      expect(urls.some((url) => url.includes('/v2/voices'))).toBe(true);
      expect(urls.some((url) => url.includes('/v1/models'))).toBe(true);
      expect(urls.every((url) => !url.includes('/text-to-speech') && !url.includes('/speech-to-text'))).toBe(
        true,
      );
    });

    it('warns when the key works but lacks permission to list voices', async () => {
      const endpoint = await elevenLabsEndpoint(async (input) =>
        String(input).includes('/v2/voices') ? scoped('voices_read') : Response.json({}),
      );
      expect(endpoint).toMatchObject({ status: 'warn' });
      expect(endpoint?.detail).toContain('accepted the key');
      expect(endpoint?.detail).toContain('Speaking and transcribing do not need this');
      expect(endpoint?.detail).toContain('voices');
      expect(endpoint?.detail).toContain('voices_read');
    });

    it('fails when the key is rejected', async () => {
      const endpoint = await elevenLabsEndpoint(async () =>
        Response.json({ detail: { status: 'invalid_api_key', message: 'bad key' } }, { status: 401 }),
      );
      expect(endpoint).toMatchObject({
        status: 'fail',
        detail: expect.stringContaining('rejected the API key'),
        fix: expect.stringContaining('Settings → Providers'),
      });
    });

    it('fails when the endpoint is unreachable', async () => {
      const endpoint = await elevenLabsEndpoint(async () => {
        throw new Error('network down');
      });
      expect(endpoint).toMatchObject({
        status: 'fail',
        detail: expect.stringContaining('could not be reached'),
      });
    });
  });

  it('warns when one Echo overrides the provider but its key is missing', async () => {
    const ctx = createTestRuntime({
      devices: [
        { name: 'Kitchen', port: 26053, overrides: { 'tts.provider': 'elevenlabs' } },
        { name: 'Study', port: 26054 },
      ],
    });
    try {
      const report = await runDoctor({
        config: ctx.runtime.config,
        settings: ctx.settings,
        devices: ctx.repository.list(),
        production: false,
        env: {},
        probe: async (): Promise<EchoProbeResult> => ({ reachable: false, code: 'unreachable' }),
        fetchImpl: async () => new Response('{}', { status: 200 }),
      });
      const warning = report.checks.find((check) => check.name === 'ElevenLabs key (Echo "Kitchen")');
      expect(warning).toMatchObject({ status: 'warn' });
      expect(warning?.detail).toContain('text-to-speech');
      // Only the Echo that overrides is named, and the global check did not run.
      expect(report.checks.some((check) => check.name === 'ElevenLabs key')).toBe(false);
      expect(report.checks.some((check) => check.name.includes('Echo "Study"'))).toBe(false);

      ctx.settings.apply({ 'elevenlabs.apiKey': 'el-key' }, ctx.settings.version);
      const configured = await runDoctor({
        config: ctx.runtime.config,
        settings: ctx.settings,
        devices: ctx.repository.list(),
        production: false,
        env: {},
        probe: async (): Promise<EchoProbeResult> => ({ reachable: false, code: 'unreachable' }),
        fetchImpl: async () => new Response('{}', { status: 200 }),
      });
      expect(configured.checks.some((check) => check.name === 'ElevenLabs key (Echo "Kitchen")')).toBe(false);
    } finally {
      ctx.sqlite.close();
    }
  });

  it('serves the same report from GET /api/doctor', async () => {
    const ctx = createTestRuntime();
    try {
      const response = await ctx.app.request('/api/doctor');
      expect(response.status).toBe(200);
      const body = (await response.json()) as { ok: boolean; checks: { name: string }[] };
      expect(body.ok).toBe(false);
      expect(body.checks.some((check) => check.name === 'settings')).toBe(true);
    } finally {
      ctx.sqlite.close();
    }
  });
});
