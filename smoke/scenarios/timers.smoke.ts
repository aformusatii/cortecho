import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { resultExcerpt } from '../harness/report.ts';
import { useSmokeEcho } from '../harness/smoke-echo.ts';

// R8: Cortecho runs the timer, sends the events to the satellite that started
// it, and the timer entities follow. These are three model turns; the cleanup
// cancels every timer over HTTP so a failed step cannot leave the Test Echo
// ringing or holding a timer for the next scenario.
describe('Assist timers', () => {
  const echo = useSmokeEcho();

  async function cancelAll(): Promise<void> {
    const document = await echo.timers();
    for (const timer of document.timers) await echo.cancelTimer(timer.id).catch(() => {});
  }

  beforeAll(() => echo.setup());
  afterAll(() => echo.teardown());

  beforeEach(async () => {
    await echo.newConversation();
    await echo.stopTimerRinging().catch(() => {});
    await cancelAll();
  });

  afterEach(async () => {
    await echo.stopTimerRinging().catch(() => {});
    await cancelAll();
  });

  test('sets a named timer, reports the time left and cancels it', async () => {
    const set = await echo.wake('Set a timer for 2 minutes on the pasta.');
    expect(set.turn?.outcome).toBe('answered');
    const setCall = set.turn?.toolCalls.find((call) => call.name === 'timer');
    if (!setCall) {
      throw new Error(
        `expected a timer call, saw: ${(set.turn?.toolCalls ?? []).map((item) => item.name).join(', ') || '(none)'}`,
      );
    }
    expect(
      setCall.ok === true && setCall.pending !== true,
      `timer ${setCall.ok ? 'is pending' : 'failed'}: ${resultExcerpt(setCall.result)}`,
    ).toBe(true);

    const afterSet = await echo.timers();
    const pasta = afterSet.timers.find((timer) => timer.name.toLowerCase().includes('pasta'));
    expect(
      pasta,
      `timers: ${afterSet.timers.map((timer) => timer.name).join(', ') || '(none)'}`,
    ).toBeDefined();
    // The turn itself takes some seconds; a 2 minute timer still has most of it left.
    expect(pasta?.remainingSeconds ?? 0).toBeGreaterThan(90);

    const status = await echo.wake('How much time is left on the pasta timer?');
    expect(status.turn?.outcome).toBe('answered');
    const statusCall = status.turn?.toolCalls.find((call) => call.name === 'timer');
    if (!statusCall) {
      throw new Error(
        `expected a timer call, saw: ${(status.turn?.toolCalls ?? []).map((item) => item.name).join(', ') || '(none)'}`,
      );
    }
    expect(statusCall.ok === true, `timer status failed: ${resultExcerpt(statusCall.result)}`).toBe(true);
    expect(status.said ?? '').toMatch(/pasta|minute|min|second/i);

    const cancelled = await echo.wake('Cancel the pasta timer.');
    expect(cancelled.turn?.outcome).toBe('answered');
    const cancelledCall = cancelled.turn?.toolCalls.find((call) => call.name === 'timer');
    if (!cancelledCall) {
      throw new Error(
        `expected a timer call, saw: ${(cancelled.turn?.toolCalls ?? []).map((item) => item.name).join(', ') || '(none)'}`,
      );
    }
    expect(cancelledCall.ok === true, `timer cancel failed: ${resultExcerpt(cancelledCall.result)}`).toBe(
      true,
    );
    const afterCancel = await echo.timers();
    expect(afterCancel.timers).toHaveLength(0);
  });
});
