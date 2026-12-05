import type { Config } from '../config.ts';
import { type EchoControlOptions, echoControlSource } from './plugins/echo-control.ts';
import { echoTestTool } from './plugins/echo-test.ts';
import { homeAssistantServiceTool, homeAssistantStateTool } from './plugins/home-assistant.ts';
import { httpRequestTool } from './plugins/http-request.ts';
import { runScriptTool } from './plugins/run-script.ts';
import { type TimerToolOptions, timerSource } from './plugins/timer.ts';
import { ToolRegistry } from './registry.ts';

/**
 * Every tool the agent knows. A new action = one file in plugins/ plus one
 * `.register(...)` line here. Plugins return null when their config is
 * missing, and register(null) is a no-op.
 *
 * There is no "current time" tool: the agent gets the date and time with
 * every request (pipeline/agent.ts), which saves a model round trip.
 */
export function buildToolRegistry(config: Config): ToolRegistry {
  const { tools } = config;
  return new ToolRegistry({ allowDestructive: tools.allowDestructive, timeoutMs: tools.timeoutMs })
    .register(tools.enableEchoTool ? echoTestTool() : null)
    .register(httpRequestTool(tools.httpEndpoints))
    .register(homeAssistantStateTool(tools.homeAssistant))
    .register(homeAssistantServiceTool(tools.homeAssistant))
    .register(runScriptTool(tools.shellScripts));
}

/**
 * R7: the voice control tool needs the live devices, so it is added after the
 * DeviceManager exists. A turn's snapshot then reads only the in-memory entity
 * lists and Expose list.
 */
export function registerEchoControl(tools: ToolRegistry, options: EchoControlOptions): void {
  tools.addSource(echoControlSource(options));
}

/**
 * R8: timers are per-Echo in-memory state on the DeviceManager, so this source
 * is also added once the manager exists. Its snapshot reads memory only.
 */
export function registerTimers(tools: ToolRegistry, options: TimerToolOptions): void {
  tools.addSource(timerSource(options));
}
