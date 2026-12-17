import os from "node:os";
import path from "node:path";
import { drainInbox, formatEnvelope, registerAgent, unregisterAgent } from "./router.mjs";

const CONTEXT_EVENTS = new Set([
  "SessionStart",
  "UserPromptSubmit",
  "PreInvocation",
  "PostToolUse",
  "PostToolUseFailure",
  "Stop",
  "SubagentStop",
]);

const SUPPORTED_EVENTS = new Set([...CONTEXT_EVENTS, "SessionEnd"]);

export function shouldSkipInteractiveRegistration({ env = process.env, cwd = process.cwd() } = {}) {
  const tmpNorm = path.resolve(os.tmpdir()).toLowerCase();
  const cwdNorm = path.resolve(cwd).toLowerCase();
  return env.HAIL_DISABLE === "1" || cwdNorm.startsWith(tmpNorm);
}

export function formatHookContext(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return "";
  return `Inbound hail messages (${messages.length}):\n\n${messages.map((m) => formatEnvelope(m, { mode: "inline" })).join("\n\n")}`;
}

/**
 * Run the harness hook bridge for one event.
 * Returns plain data; the CLI decides how to serialize it for the harness.
 */
export function runHook(
  store,
  identity,
  { event, room = "global", interactiveOnly = false, cwd = process.cwd(), env = process.env } = {}
) {
  if (!event) throw new Error("Hook event is required (e.g. hail hook SessionStart)");
  if (!SUPPORTED_EVENTS.has(event)) throw new Error(`Unsupported hook event: ${event}`);

  if (event === "SessionEnd") {
    const unregistered = unregisterAgent(store, identity.session_id);
    return { event, messages: [], context: "", registered: false, unregistered };
  }

  let registered = false;
  if (event === "SessionStart" && !(interactiveOnly && shouldSkipInteractiveRegistration({ env, cwd }))) {
    registerAgent(store, identity, { room, status: "idle" });
    registered = true;
  }

  const messages = drainInbox(store, identity, { markRead: true });
  return { event, messages, context: formatHookContext(messages), registered, unregistered: false };
}

export function toContextHookOutput(event, context) {
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: event, additionalContext: context },
  });
}

export function toStopHookOutput(event, context) {
  // Stop/SubagentStop: context must be delivered as a continuation reason;
  // hookSpecificOutput.additionalContext is not honoured on Stop.
  return JSON.stringify({ decision: "block", reason: context });
}

/**
 * Antigravity (`~/.gemini/config/hooks.json`) uses strict camelCase protojson:
 * - SessionStart / PreInvocation: `injectSteps` with nested `systemMessage`
 * - Stop: `{ decision: "continue", reason }`
 */
export function toAgyContextHookOutput(context) {
  if (!context) return "{}";
  return JSON.stringify({
    injectSteps: [{ systemMessage: { systemMessage: context } }],
  });
}

export function toAgyStopHookOutput(context) {
  if (!context) return "{}";
  return JSON.stringify({ decision: "continue", reason: context });
}
