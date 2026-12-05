import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { resultExcerpt } from '../harness/report.ts';
import { useSmokeEcho } from '../harness/smoke-echo.ts';

const DND = 'do_not_disturb';

// R7: the voice agent controls the Echo's own switch through echo_control.
// The Test Echo is a FakeEcho, so its entity set is the simulator's. The stage
// must run with the Expose list as the gate; DND is a switch and therefore
// exposed by default. The scenario restores the owner's setting and switches
// DND off again over HTTP, so it costs one model turn only.
describe('voice control of the Echo settings', () => {
  const echo = useSmokeEcho();
  let restoreExposure = false;

  beforeAll(() => echo.setup());
  afterAll(() => echo.teardown());

  beforeEach(async () => {
    await echo.newConversation();
    const exposures = (await echo.entities()).exposures;
    restoreExposure = exposures[DND] !== true;
    if (restoreExposure) await echo.setExposure(DND, true);
    const dnd = await echo.entity(DND);
    if (dnd?.type === 'switch' && dnd.state === true) {
      await echo.commandEntity(DND, { type: 'switch', state: false });
    }
  });

  afterEach(async () => {
    await echo.commandEntity(DND, { type: 'switch', state: false }).catch(() => {});
    if (restoreExposure) await echo.setExposure(DND, false).catch(() => {});
    restoreExposure = false;
  });

  test('turns on do not disturb by voice', async () => {
    const done = await echo.wake('Turn on do not disturb.');
    expect(done.turn?.outcome).toBe('answered');
    const call = done.turn?.toolCalls.find((candidate) => candidate.name === 'echo_control');
    if (!call) {
      throw new Error(
        `expected an echo_control call, saw: ${(done.turn?.toolCalls ?? []).map((item) => item.name).join(', ') || '(none)'}`,
      );
    }
    expect(
      call.ok === true && call.pending !== true,
      `echo_control ${call.ok ? 'is pending' : 'failed'}: ${resultExcerpt(call.result)}`,
    ).toBe(true);
    expect(done.said ?? '').toMatch(/do not disturb|turned on|on/i);

    const dnd = await echo.entity(DND);
    expect(dnd?.type === 'switch' ? dnd.state : null).toBe(true);
  });
});
