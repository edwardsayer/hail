import os from "node:os";
import path from "node:path";
import { isPeekDisabled, mergeHostHint } from "./adapters/harness/host-identity.mjs";
import { drainInbox, formatEnvelope, registerAgent, unregisterAgent } from "./router.mjs";
import { cancelSchedulesForOwner, getSession, updateSessionActivity } from "./store.mjs";

const DRAIN_EVENTS = new Set([
  "SessionStart",
  "UserPromptSubmit",
  "PreInvocation",
  "PostToolUse",
  "PostToolUseFailure",
  "Stop",
  "SubagentStop",
]);

const SUPPORTED_EVENTS = new Set([...DRAIN_EVENTS, "PreToolUse", "SessionEnd"]);

export function shouldSkipInteractiveRegistration({ env = process.env, cwd = process.cwd() } = {}) {
  const tmpNorm = path.resolve(os.tmpdir()).toLowerCase();
  const cwdNorm = path.resolve(cwd).toLowerCase();
  return env.HAIL_DISABLE === "1" || cwdNorm.startsWith(tmpNorm);
}

export function formatHookContext(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return "";
  return `Inbound hail messages (${messages.length}):\n\n${messages.map((m) => formatEnvelope(m, { mode: "inline" })).join("\n\n")}`;
}

export function resolveHookActivity(event, hookInput = {}) {
  const toolName = String(hookInput?.tool_name || hookInput?.toolName || hookInput?.tool || "").trim();
  switch (event) {
    case "SessionStart":
      return { status: "idle", detail: "", currentTool: "", touchActivity: false };
    case "UserPromptSubmit":
      return { status: "working", detail: "user_prompt", currentTool: "", touchActivity: true };
    case "PreInvocation":
      return { status: "working", detail: "pre_invocation", currentTool: "", touchActivity: true };
    case "PreToolUse":
      if (/^AskUserQuestion$/i.test(toolName) || /^ask_?user/i.test(toolName)) {
        return { status: "awaiting_human", detail: toolName, currentTool: toolName, touchActivity: true };
      }
      return { status: "tool", detail: toolName, currentTool: toolName, touchActivity: true };
    case "PostToolUse":
    case "PostToolUseFailure":
      return { status: "working", detail: toolName ? `after:${toolName}` : "", currentTool: "", touchActivity: true };
    case "Stop":
    case "SubagentStop":
      return { status: "idle", detail: "", currentTool: "", touchActivity: true };
    default:
      return null;
  }
}

/**
 * Run the harness hook bridge for one event.
 * Returns plain data; the CLI decides how to serialize it for the harness.
 */
export function runHook(
  store,
  identity,
  { event, room, interactiveOnly = false, cwd = process.cwd(), env = process.env, hookInput = null, hostHintDir = "" } = {}
) {
  if (!event) throw new Error("Hook event is required (e.g. hail hook SessionStart)");
  if (!SUPPORTED_EVENTS.has(event)) throw new Error(`Unsupported hook event: ${event}`);

  if (event === "SessionEnd") {
    const unregistered = unregisterAgent(store, identity.session_id);
    const cancelledSchedules = cancelSchedulesForOwner(store.db, identity.session_id, "session_ended");
    return { event, messages: [], context: "", registered: false, unregistered, cancelled_schedules: cancelledSchedules, activity: null };
  }

  let registered = false;
  if (event === "SessionStart" && !(interactiveOnly && shouldSkipInteractiveRegistration({ env, cwd }))) {
    registerAgent(store, identity, { room, status: "idle" });
    registered = true;
  }

  if (hostHintDir) {
    const rawTranscript = hookInput?.transcript_path || hookInput?.transcriptPath;
    if (isPeekDisabled(env)) {
      mergeHostHint(hostHintDir, identity.session_id, { harness: identity.harness, peek_disabled: true }, { env });
    } else if (typeof rawTranscript === "string" && rawTranscript.trim()) {
      mergeHostHint(
        hostHintDir,
        identity.session_id,
        { harness: identity.harness, transcript_path: rawTranscript.trim(), peek_disabled: false },
        { env }
      );
    }
  }

  const activity = resolveHookActivity(event, hookInput || {});
  if (activity?.touchActivity && getSession(store.db, identity.session_id)) {
    updateSessionActivity(store.db, identity.session_id, {
      status: activity.status,
      detail: activity.detail,
      currentTool: activity.currentTool,
    });
  }

  const currentSession = getSession(store.db, identity.session_id);
  const messages =
    DRAIN_EVENTS.has(event) && currentSession?.role !== "writer"
      ? drainInbox(store, identity, { markRead: true, skipQueuedPointers: currentSession?.harness === 'codex' })
      : [];
  return { event, messages, context: formatHookContext(messages), registered, unregistered: false, activity };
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
