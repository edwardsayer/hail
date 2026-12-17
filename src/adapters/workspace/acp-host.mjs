import { openStore, updateSessionActivity } from "../../store.mjs";
import { drainInbox, registerAgent } from "../../router.mjs";
import { formatTabTitle } from "./herdr.mjs";

export function reportHostActivity(store, sessionId, { status = "working", detail = "", currentTool, lastActivityAt } = {}) {
  if (!store?.db || !sessionId) return null;
  return updateSessionActivity(store.db, sessionId, { status, detail, currentTool, lastActivityAt });
}

export function mapAcpEventToActivity(event = {}) {
  const kind = String(event?.method || event?.type || event?.sessionUpdate || event?.kind || "").trim();
  const tool = String(event?.tool || event?.toolName || event?.title || event?.name || "").trim();
  if (/request_permission/i.test(kind)) {
    return { status: "awaiting_human", detail: tool || kind, currentTool: tool };
  }
  if (/tool_call/i.test(kind)) {
    const toolStatus = String(event?.status || "").toLowerCase();
    if (toolStatus === "completed" || toolStatus === "failed") {
      return { status: "working", detail: tool ? `after:${tool}` : "", currentTool: "" };
    }
    return { status: "tool", detail: tool || kind, currentTool: tool };
  }
  if (/turn_complete|idle/i.test(kind)) {
    return { status: "idle", detail: "", currentTool: "" };
  }
  if (/agent_message_chunk|agent_thought_chunk|session\/update|working/i.test(kind)) {
    return { status: "working", detail: kind, currentTool: "" };
  }
  return { status: "working", detail: kind || tool, currentTool: tool };
}

export function reportAcpEvent(store, sessionId, event = {}) {
  const mapped = mapAcpEventToActivity(event);
  return reportHostActivity(store, sessionId, mapped);
}

/**
 * SDK / ACP Host Control Plane adapter:
 * - No PTY, no OSC, draft_wait disabled.
 * - Host injects HAIL_SESSION_ID per conversation and runs a host-side watcher.
 */
export const acpHostWorkspaceAdapter = {
  id: "acp-host",
  supportsDraftWait: false,
  supportsPtyMacro: false,
  detect({ env = process.env }) {
    if (env.HAIL_HOST_MODE === "acp" || env.HAIL_HOST_MODE === "sdk" || env.ACP_SESSION_ID) {
      return {
        matched: true,
        workspaceType: "acp-host",
        workspaceTarget: env.HAIL_SESSION_ID || env.ACP_SESSION_ID || "acp-session",
        tabName: env.HAIL_TAB_NAME || "",
      };
    }
    return { matched: false };
  },
  async syncTitle(session, { status, unread = 0, onUiUpdate } = {}) {
    const title = formatTabTitle(session.name, status || session.status, unread);
    if (typeof onUiUpdate === "function") {
      onUiUpdate({ sessionId: session.session_id, title, unread });
      return { synced: true, title, reason: "ui-callback" };
    }
    return { synced: false, title, reason: "no-ui-callback" };
  },
  async setBadge(session, unread, opts) {
    return this.syncTitle(session, { ...opts, unread });
  },
};

/**
 * Host-side Watcher helper for UI/SDK/ACP hosts (Spec §3.4):
 * Polls SQLite WAL on behalf of an underlying SDK/ACP session and invokes `onMessages`
 * so the Host can call `session/prompt` or SDK `send()` without leaving background processes inside the agent turn.
 */
export function startHostWatcher({
  home,
  sessionId,
  name,
  harness = "acp",
  cwd = process.cwd(),
  intervalMs = 100,
  onMessages,
}) {
  const store = openStore(home);
  const identity = {
    session_id: sessionId,
    name: name || sessionId,
    harness,
    cwd,
    workspace_type: "acp-host",
    workspace_target: sessionId,
    capabilities: ["watch", "host-wake"],
  };
  registerAgent(store, identity, { status: "idle" });

  let stopped = false;
  let timer = null;

  async function tick() {
    if (stopped) return;
    try {
      const msgs = drainInbox(store, identity, { markRead: true });
      if (msgs.length > 0 && typeof onMessages === "function") {
        await onMessages(msgs);
      }
    } finally {
      if (!stopped) {
        timer = setTimeout(tick, intervalMs);
      }
    }
  }

  timer = setTimeout(tick, intervalMs);

  return {
    identity,
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      store.close();
    },
  };
}
