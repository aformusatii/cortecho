import { createServer } from 'node:http';
import { FakeEcho } from '../apps/api/src/esphome/fake-echo.ts';
import { ALL_FAKE_ENTITY_FEATURES } from '../apps/api/src/esphome/fake-echo-entities.ts';
import { FAKE_ECHO_CONTROL_PORT, FAKE_ECHO_KEY, FAKE_ECHO_PORTS } from './fake-echo-config.ts';

// Four local hassmic stand-ins for the e2e run, plus a tiny control server.
// Playwright starts this process and waits on the control health endpoint; the
// app is started after the Echo ports are listening (see playwright.config.ts
// and wait-for-ports.ts), so its startup discovery scan finds them.
//
// A device's key is permanent on the real Echo, so the control server forgets
// the keys between scenarios: /reset makes every Echo unkeyed again except the
// one that must stay keyed, exactly as if its owner had removed the key.

const ECHOES = [
  { port: FAKE_ECHO_PORTS.one, index: 1 },
  { port: FAKE_ECHO_PORTS.two, index: 2 },
  { port: FAKE_ECHO_PORTS.keyed, index: 3 },
  { port: FAKE_ECHO_PORTS.hidden, index: 4 },
] as const;

const KEYED_INDEX = 3;
const keyedKey = Buffer.from(FAKE_ECHO_KEY, 'base64');

const echoes = await Promise.all(
  ECHOES.map(async ({ port, index }) => {
    const echo = new FakeEcho({
      port,
      nodeName: `e2e-fake-echo-${index}`,
      // Distinct MACs: the MAC is a device's identity, shared only by one row.
      macAddress: `02:00:00:00:00:0${index}`,
      // Keep the install visible long enough for the UI's 3 s poll to see it
      // start, then its 500 ms in-progress poll.
      updateInstallMs: index === KEYED_INDEX ? 6000 : 400,
      // The e2e Echo is hassmic with every feature on: every settings group
      // and every read-only report is on screen (and in the screenshots).
      features: ALL_FAKE_ENTITY_FEATURES,
      ...(index === KEYED_INDEX ? { apiKey: Buffer.from(keyedKey) } : {}),
    });
    await echo.start();
    return echo;
  }),
);

function readJson(request: import('node:http').IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (error) {
        reject(error);
      }
    });
    request.on('error', reject);
  });
}

const control = createServer((request, response) => {
  if (request.method === 'POST' && request.url === '/reset') {
    echoes.forEach((echo, position) => {
      const index = ECHOES[position]?.index;
      echo.setApiKey(index === KEYED_INDEX ? Buffer.from(keyedKey) : null);
      echo.resetEntityStates();
      echo.resetWakeWords();
    });
    response.writeHead(204).end();
    return;
  }
  if (request.method === 'GET' && request.url === '/health') {
    response.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok');
    return;
  }
  const stateMatch = /^\/echo\/(\d+)\/state$/.exec(request.url ?? '');
  if (request.method === 'POST' && stateMatch) {
    const echo = echoes[Number(stateMatch[1]) - 1];
    void readJson(request).then((body) => {
      const { objectId, value } = body as { objectId?: string; value?: boolean | number | string };
      const ok =
        echo !== undefined &&
        typeof objectId === 'string' &&
        (typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') &&
        echo.setEntityValue(objectId, value);
      response.writeHead(ok ? 204 : 404).end();
    });
    return;
  }
  const buttonsMatch = /^\/echo\/(\d+)\/buttons$/.exec(request.url ?? '');
  if (request.method === 'GET' && buttonsMatch) {
    const echo = echoes[Number(buttonsMatch[1]) - 1];
    response
      .writeHead(echo ? 200 : 404, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ presses: echo?.entities.buttonPresses ?? [] }));
    return;
  }
  // R9: one event occurrence (button, wake word, sound, Drop In result).
  const eventMatch = /^\/echo\/(\d+)\/event$/.exec(request.url ?? '');
  if (request.method === 'POST' && eventMatch) {
    const echo = echoes[Number(eventMatch[1]) - 1];
    void readJson(request).then((body) => {
      const { objectId, eventType } = body as { objectId?: string; eventType?: string };
      const ok =
        echo !== undefined && typeof objectId === 'string' && typeof eventType === 'string'
          ? echo.emitEvent(objectId, eventType)
          : false;
      response.writeHead(ok ? 204 : 404).end();
    });
    return;
  }
  // R11: the service calls the app sent (Drop In, ring LEDs, arbitration key).
  const servicesMatch = /^\/echo\/(\d+)\/services$/.exec(request.url ?? '');
  if (request.method === 'GET' && servicesMatch) {
    const echo = echoes[Number(servicesMatch[1]) - 1];
    response
      .writeHead(echo ? 200 : 404, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ calls: echo?.entities.serviceCalls ?? [] }));
    return;
  }
  // R10: what the Echo asks Home Assistant to do, and the state answers.
  const actionMatch = /^\/echo\/(\d+)\/action$/.exec(request.url ?? '');
  if (request.method === 'POST' && actionMatch) {
    const echo = echoes[Number(actionMatch[1]) - 1];
    void readJson(request).then((body) => {
      const action = body as {
        service?: string;
        data?: Record<string, string>;
        dataTemplate?: Record<string, string>;
        isEvent?: boolean;
      };
      const ok =
        echo !== undefined && typeof action.service === 'string'
          ? echo.sendHomeAssistantAction({
              service: action.service,
              data: action.data ?? {},
              dataTemplate: action.dataTemplate ?? {},
              isEvent: action.isEvent ?? false,
            })
          : false;
      response.writeHead(ok ? 204 : 404).end();
    });
    return;
  }
  const haStatesMatch = /^\/echo\/(\d+)\/ha-states$/.exec(request.url ?? '');
  if (request.method === 'GET' && haStatesMatch) {
    const echo = echoes[Number(haStatesMatch[1]) - 1];
    response
      .writeHead(echo ? 200 : 404, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ states: echo?.homeAssistantStates ?? [] }));
    return;
  }
  const updateMatch = /^\/echo\/(\d+)\/update$/.exec(request.url ?? '');
  if (request.method === 'POST' && updateMatch) {
    const echo = echoes[Number(updateMatch[1]) - 1];
    void readJson(request).then((body) => {
      const { currentVersion, latestVersion, title, summary, releaseUrl } = body as {
        currentVersion?: string;
        latestVersion?: string;
        title?: string;
        summary?: string;
        releaseUrl?: string;
      };
      const ok = echo?.setUpdateConfig({
        currentVersion,
        latestVersion,
        title,
        summary,
        releaseUrl,
      });
      response.writeHead(ok ? 204 : 404).end();
    });
    return;
  }
  const wakeMatch = /^\/echo\/(\d+)\/wake-words$/.exec(request.url ?? '');
  if (request.method === 'POST' && wakeMatch) {
    const echo = echoes[Number(wakeMatch[1]) - 1];
    void readJson(request).then((body) => {
      const { words, active, maxActive } = body as {
        words?: { id: string; wakeWord: string; languages: string[] }[];
        active?: string[];
        maxActive?: number;
      };
      if (!echo || !Array.isArray(words) || !Array.isArray(active)) {
        response.writeHead(400).end();
        return;
      }
      echo.setWakeWords(words, active, maxActive ?? 2);
      response.writeHead(204).end();
    });
    return;
  }
  response.writeHead(404).end();
});

await new Promise<void>((resolve) => control.listen(FAKE_ECHO_CONTROL_PORT, resolve));

console.log(
  `fake Echos listening on ${echoes.map((echo) => echo.port).join(', ')}; control on ${FAKE_ECHO_CONTROL_PORT}`,
);

async function shutdown(): Promise<void> {
  control.close();
  await Promise.all(echoes.map((echo) => echo.stop()));
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
