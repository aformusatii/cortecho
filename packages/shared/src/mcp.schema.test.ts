import { describe, expect, it } from 'vitest';
import { describeMcpConnectionTest, type McpConnectionTestResult } from './mcp.schema.ts';

function result(overrides: Partial<McpConnectionTestResult> = {}): McpConnectionTestResult {
  return {
    outcome: 'ok',
    tested: true,
    reachable: true,
    auth: 'not-required',
    toolsLoaded: 4,
    ...overrides,
  };
}

describe('describeMcpConnectionTest', () => {
  it('reports a healthy connector with and without sign-in', () => {
    expect(describeMcpConnectionTest(result())).toBe('Reachable; no sign-in needed. 4 tools loaded.');
    expect(describeMcpConnectionTest(result({ auth: 'signed-in' }))).toBe(
      'Reachable and signed in. 4 tools loaded.',
    );
  });

  it('distinguishes a live sign-in failure from a connector that was not tested', () => {
    expect(
      describeMcpConnectionTest(result({ outcome: 'needs-auth', auth: 'sign-in-required', reachable: true })),
    ).toBe('Reachable, but sign-in is required. 4 tools loaded.');
    expect(
      describeMcpConnectionTest(
        result({
          outcome: 'needs-auth',
          tested: false,
          reachable: null,
          auth: 'sign-in-required',
        }),
      ),
    ).toBe('Not tested: this connector needs sign-in. 4 tools loaded.');
  });

  it('describes failures, skipped tests and singular tool counts', () => {
    expect(describeMcpConnectionTest(result({ outcome: 'timeout', reachable: false }))).toBe(
      'Timed out after 5 seconds. 4 tools loaded.',
    );
    expect(describeMcpConnectionTest(result({ outcome: 'unreachable', reachable: false }))).toBe(
      'Could not reach the server. 4 tools loaded.',
    );
    expect(describeMcpConnectionTest(result({ outcome: 'server-error' }))).toBe(
      'The server answered, but the test failed. 4 tools loaded.',
    );
    expect(
      describeMcpConnectionTest(
        result({ outcome: 'disabled', tested: false, reachable: null, toolsLoaded: 1 }),
      ),
    ).toBe('Not tested: this connector is disabled. 1 tool loaded.');
    expect(
      describeMcpConnectionTest(result({ outcome: 'not-connected', tested: false, reachable: null })),
    ).toBe('Not tested: this connector is not connected. 4 tools loaded.');
    expect(
      describeMcpConnectionTest(result({ outcome: 'interrupted', tested: false, reachable: null })),
    ).toBe('Not tested: the connection changed during the test. Try again. 4 tools loaded.');
  });
});
