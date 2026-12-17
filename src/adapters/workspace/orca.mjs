import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { formatTabTitle } from "./herdr.mjs";

const SHELL_SHIM_RE = /\.(cmd|bat|ps1|sh)$/i;
const ORCA_TIMEOUT_MS = 3000;
const ORCA_MAX_BUFFER = 2 * 1024 * 1024;

function isNativeBinary(filePath, platform = process.platform) {
  if (!filePath || SHELL_SHIM_RE.test(filePath)) return false;
  if (platform === "win32" && path.extname(filePath).toLowerCase() !== ".exe") return false;
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * 依序尋找原生 `orca` 執行檔：`ORCA_BIN` > `PATH` > Windows 預設安裝路徑。
 * 刻意排除 `.cmd/.bat/.ps1/.sh` shell shim，避免 Windows 啟動與參數轉義問題。
 */
export function resolveOrcaBinary(env = process.env, platform = process.platform) {
  if (env.ORCA_BIN) {
    const explicit = path.resolve(env.ORCA_BIN);
    return isNativeBinary(explicit, platform) ? explicit : "";
  }

  const exeName = platform === "win32" ? "orca.exe" : "orca";
  const pathEntries = String(env.PATH || "")
    .split(path.delimiter)
    .filter(Boolean)
    .map((dir) => path.join(dir, exeName));

  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    pathEntries.push(path.join(localAppData, "Programs", "orca", "resources", "bin", "orca.exe"));
  }

  for (const candidate of pathEntries) {
    if (isNativeBinary(candidate, platform)) return candidate;
  }
  return "";
}

/**
 * 從 `orca terminal list --include-visual-layouts --json` 的 `visualLayouts` 樹狀結構
 * 萃取 `tabId -> title`；不取 `terminals[].title` 或 `panes.title`（後者常為 shell 名稱）。
 */
export function extractVisualTabTitles(visualLayouts) {
  const names = new Map();
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node.tabs)) {
      for (const tab of node.tabs) {
        if (tab && typeof tab.tabId === "string" && typeof tab.title === "string" && tab.title.trim()) {
          if (!names.has(tab.tabId)) names.set(tab.tabId, new Set());
          names.get(tab.tabId).add(tab.title.trim());
        }
      }
    }
    for (const child of Object.values(node)) {
      if (child && typeof child === "object") walk(child);
    }
  };
  walk(visualLayouts);
  const result = new Map();
  for (const [tabId, set] of names) {
    result.set(tabId, [...set].join(" / "));
  }
  return result;
}

function extractPaneTabId(env) {
  const paneKey = typeof env?.ORCA_PANE_KEY === "string" ? env.ORCA_PANE_KEY : "";
  const idx = paneKey.indexOf(":");
  return idx > 0 ? paneKey.slice(0, idx) : "";
}

export function parseOrcaTerminalTabName(raw, env = {}) {
  try {
    const data = JSON.parse(raw);
    if (!data?.ok || !data?.result || data.result.truncated) return "";
    const tabTitles = extractVisualTabTitles(data.result.visualLayouts);
    const directTabId = env.ORCA_TAB_ID || extractPaneTabId(env);
    if (directTabId && tabTitles.has(directTabId)) {
      return tabTitles.get(directTabId) || "";
    }
    if (env.ORCA_TERMINAL_HANDLE && Array.isArray(data.result.terminals)) {
      const term = data.result.terminals.find((t) => t?.handle === env.ORCA_TERMINAL_HANDLE);
      if (term?.tabId && tabTitles.has(term.tabId)) {
        return tabTitles.get(term.tabId) || "";
      }
    }
  } catch {
    // 非合法 JSON 時回空字串交由上層退回預設別名
  }
  return "";
}

export function parseOrcaAgentTitle(raw, env = {}) {
  try {
    const data = JSON.parse(raw);
    if (!data?.ok) return "";
    const result = data.result;
    const rows = Array.isArray(result) ? result : Array.isArray(result?.agents) ? result.agents : [];
    if (env.ORCA_AGENT_SESSION_ID) {
      const chatMatch = rows.find(
        (a) => a?.kind === "chat" && a?.orcaSessionId === env.ORCA_AGENT_SESSION_ID && typeof a?.title === "string"
      );
      if (chatMatch?.title) return chatMatch.title.trim();
      const anyMatch = rows.find(
        (a) => a?.orcaSessionId === env.ORCA_AGENT_SESSION_ID && typeof a?.title === "string"
      );
      if (anyMatch?.title) return anyMatch.title.trim();
    }
    if (env.ORCA_PANE_KEY) {
      const paneMatch = rows.find(
        (a) => a?.paneKey === env.ORCA_PANE_KEY && typeof a?.title === "string"
      );
      if (paneMatch?.title) return paneMatch.title.trim();
    }
  } catch {
    // 非合法 JSON 時略過
  }
  return "";
}

export function resolveOrcaTabName(env = process.env, { exec = execFileSync, binary } = {}) {
  if (env.ORCA_TAB_NAME) return env.ORCA_TAB_NAME;
  if (env !== process.env && exec === execFileSync && binary === undefined) return "";

  const orcaBin = binary !== undefined ? binary : resolveOrcaBinary(env);
  if (!orcaBin) return "";

  const run = (args) =>
    exec(orcaBin, args, {
      encoding: "utf8",
      timeout: ORCA_TIMEOUT_MS,
      windowsHide: true,
      maxBuffer: ORCA_MAX_BUFFER,
      env,
    });

  if (env.ORCA_TAB_ID || env.ORCA_PANE_KEY || env.ORCA_TERMINAL_HANDLE) {
    try {
      const out = run(["terminal", "list", "--include-visual-layouts", "--json"]);
      const name = parseOrcaTerminalTabName(out, env);
      if (name) return name;
    } catch {
      // terminal list 失敗時嘗試 agent list
    }
  }

  if (env.ORCA_AGENT_SESSION_ID || env.ORCA_PANE_KEY) {
    try {
      const out = run(["agent", "list", "--json"]);
      const title = parseOrcaAgentTitle(out, env);
      if (title) return title;
    } catch {
      // agent list 不可用時靜默退回
    }
  }

  return "";
}

export function writeOscTitle(title, stream = process.stderr) {
  if (stream && typeof stream.write === "function" && stream.isTTY) {
    stream.write(`\x1b]0;${title}\x07`);
    return true;
  }
  return false;
}

function truncatePreview(text, maxChars = 500) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1)}…`;
}

export function resolveOrcaLiveTerminalHandle(terminalListRaw, target) {
  if (!target) return "";
  try {
    const data = JSON.parse(terminalListRaw);
    if (!data?.ok || !data?.result || data.result.truncated) return "";
    const terminals = Array.isArray(data.result.terminals) ? data.result.terminals : [];
    const connected = terminals.filter((t) => t && t.connected !== false && typeof t.handle === "string" && t.handle);
    const targetStr = String(target).trim();
    const tabPrefix = targetStr.includes(":") ? targetStr.slice(0, targetStr.indexOf(":")) : "";
    const match =
      connected.find((t) => t.paneKey && t.paneKey === targetStr) ||
      connected.find((t) => t.tabId && t.tabId === targetStr) ||
      (tabPrefix ? connected.find((t) => t.tabId && t.tabId === tabPrefix) : null) ||
      connected.find((t) => t.handle === targetStr);
    return match?.handle || "";
  } catch {
    return "";
  }
}

export function parseOrcaTerminalReadOutput(raw, maxLines = 40) {
  const limit = Math.max(1, Number(maxLines) || 40);
  try {
    const data = JSON.parse(raw);
    const term = data?.result?.terminal || data?.terminal;
    if (!data?.ok || !term || typeof term !== "object") {
      return { ok: false, source: "unavailable", lines: [], truncated: false, reason: "invalid orca terminal read payload" };
    }
    const userDraftPresent = typeof term.draft === "string" ? term.draft.trim().length > 0 : Boolean(term.draft);
    const tail = Array.isArray(term.tail) ? term.tail.map((l) => String(l ?? "")) : [];
    const truncated = Boolean(term.truncated || term.limited || tail.length > limit);
    return {
      ok: true,
      source: "screen",
      lines: tail.slice(-limit),
      truncated,
      user_draft_present: userDraftPresent,
      status: typeof term.status === "string" ? term.status : "",
      screen_source: typeof term.source === "string" ? term.source : "screen",
      connected: term.connected !== false,
      writable: term.writable !== false,
    };
  } catch {
    return { ok: false, source: "unavailable", lines: [], truncated: false, reason: "invalid JSON from orca terminal read" };
  }
}

export function parseOrcaAgentReadOutput(raw, maxEntries = 20) {
  const limit = Math.max(1, Number(maxEntries) || 20);
  try {
    const data = JSON.parse(raw);
    if (!data?.ok) {
      return { ok: false, source: "unavailable", entries: [], lines: [], truncated: false, reason: "orca agent read returned ok=false" };
    }
    const result = data.result;
    const rawItems = Array.isArray(result?.entries)
      ? result.entries
      : Array.isArray(result?.messages)
        ? result.messages
        : Array.isArray(result?.items)
          ? result.items
          : Array.isArray(result)
            ? result
            : [];
    const normalized = rawItems.map((item) => {
      const role = String(item?.role || item?.author || item?.kind || "assistant");
      const type = String(item?.type || (item?.tool || item?.toolName ? "tool" : "message"));
      const tool = String(item?.tool || item?.toolName || item?.name || "");
      const textVal =
        typeof item?.text === "string"
          ? item.text
          : typeof item?.content === "string"
            ? item.content
            : typeof item?.summary === "string"
              ? item.summary
              : item?.content != null
                ? JSON.stringify(item.content)
                : "";
      return {
        role,
        type,
        summary: truncatePreview(textVal, 500),
        tool,
        status: String(item?.status || ""),
        at: item?.at || item?.timestamp || item?.createdAt || null,
      };
    });
    const entries = normalized.slice(-limit);
    const lines = entries.map((e) => {
      const prefix = e.tool ? `[${e.role}:${e.tool}]` : `[${e.role}]`;
      return `${prefix} ${e.summary}`.trim();
    });
    return {
      ok: true,
      source: "agent-read",
      entries,
      lines,
      truncated: Boolean(result?.truncated || rawItems.length > limit),
      status: String(result?.state || result?.status || ""),
    };
  } catch {
    return { ok: false, source: "unavailable", entries: [], lines: [], truncated: false, reason: "invalid JSON from orca agent read" };
  }
}

export function isOrcaChatSession(session) {
  const rawTarget = String(session?.workspace_target || "").trim();
  const rawSessionId = String(session?.session_id || "").trim();
  return (
    session?.id_source === "env:ORCA_AGENT_SESSION_ID" ||
    rawTarget.startsWith("orca_session_id:") ||
    rawSessionId.startsWith("orca_session_id:")
  );
}

export const orcaWorkspaceAdapter = {
  id: "orca",
  supportsDraftWait: false,
  supportsPtyMacro: true,
  canRunPtyMacro(session) {
    const rawTarget = String(session?.workspace_target || "").trim();
    return !isOrcaChatSession(session) && Boolean(rawTarget);
  },
  detect({ env = process.env }) {
    if (env.ORCA_TAB_ID || env.ORCA_PANE_KEY || env.ORCA_TERMINAL_HANDLE || env.ORCA_AGENT_SESSION_ID) {
      return {
        matched: true,
        workspaceType: "orca",
        workspaceTarget: env.ORCA_TAB_ID || env.ORCA_PANE_KEY || env.ORCA_TERMINAL_HANDLE || env.ORCA_AGENT_SESSION_ID,
        tabName: resolveOrcaTabName(env),
      };
    }
    return { matched: false };
  },
  async syncTitle(session, { status, unread = 0, oscWriter = writeOscTitle } = {}) {
    const title = formatTabTitle(session.name, status || session.status, unread);
    const wrote = oscWriter(title);
    return { synced: wrote, title, reason: wrote ? "osc" : "non-tty" };
  },
  async setBadge(session, unread, opts) {
    return this.syncTitle(session, { ...opts, unread });
  },
  async readScreen(session, { lines = 40, limit = 20, exec = execFileSync, binary, env = process.env } = {}) {
    if (env !== process.env && exec === execFileSync && binary === undefined) {
      return { ok: false, source: "unavailable", lines: [], truncated: false, reason: "synthetic env disabled orca spawn" };
    }
    const orcaBin = binary !== undefined ? binary : resolveOrcaBinary(env);
    if (!orcaBin) {
      return { ok: false, source: "unavailable", lines: [], truncated: false, reason: "orca binary not found" };
    }
    const run = (args) =>
      exec(orcaBin, args, {
        encoding: "utf8",
        timeout: ORCA_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: ORCA_MAX_BUFFER,
        env,
      });

    const rawTarget = String(session?.workspace_target || "").trim();
    const rawSessionId = String(session?.session_id || "").trim();
    const isChat = isOrcaChatSession(session);

    if (isChat) {
      const chatId = rawTarget || rawSessionId;
      if (!chatId) {
        return { ok: false, source: "unavailable", lines: [], truncated: false, reason: "orca chat session id missing" };
      }
      const chatArg = chatId.startsWith("orca_session_id:") ? chatId : `orca_session_id:${chatId}`;
      try {
        const out = run(["agent", "read", chatArg, "--limit", String(Math.max(1, Number(limit) || 20)), "--json"]);
        return parseOrcaAgentReadOutput(out, limit);
      } catch (err) {
        return { ok: false, source: "unavailable", lines: [], truncated: false, reason: err?.message || "orca agent read failed" };
      }
    }

    if (!rawTarget) {
      return { ok: false, source: "unavailable", lines: [], truncated: false, reason: "orca workspace_target missing" };
    }
    try {
      const listOut = run(["terminal", "list", "--include-visual-layouts", "--json"]);
      const handle = resolveOrcaLiveTerminalHandle(listOut, rawTarget);
      if (!handle) {
        return { ok: false, source: "unavailable", lines: [], truncated: false, reason: "orca terminal handle not connected or not found" };
      }
      const readOut = run([
        "terminal",
        "read",
        "--terminal",
        handle,
        "--screen",
        "--limit",
        String(Math.max(1, Number(lines) || 40)),
        "--json",
      ]);
      return parseOrcaTerminalReadOutput(readOut, lines);
    } catch (err) {
      return { ok: false, source: "unavailable", lines: [], truncated: false, reason: err?.message || "orca terminal read failed" };
    }
  },
  async hostWake(
    session,
    envelope,
    { ifIdle = true, allowTerminalPtyWake = false, exec = execFileSync, binary, env = process.env } = {}
  ) {
    if (isOrcaChatSession(session)) {
      if (env !== process.env && exec === execFileSync && binary === undefined) {
        return { status: "queued", detail: "synthetic env disabled orca spawn" };
      }
      const orcaBin = binary !== undefined ? binary : resolveOrcaBinary(env);
      if (!orcaBin) {
        return { status: "queued", detail: "orca binary not found" };
      }
      const rawChat = String(session?.workspace_target || session?.session_id || "").trim();
      if (!rawChat) {
        return { status: "queued", detail: "orca chat session id missing" };
      }
      const chatArg = rawChat.startsWith("orca_session_id:") ? rawChat : `orca_session_id:${rawChat}`;
      const args = ["agent", "send", chatArg, String(envelope ?? "")];
      if (!ifIdle) args.push("--now");
      args.push("--json");
      try {
        const raw = exec(orcaBin, args, {
          encoding: "utf8",
          timeout: ORCA_TIMEOUT_MS,
          windowsHide: true,
          maxBuffer: ORCA_MAX_BUFFER,
          env,
        });
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            if (parsed && parsed.ok === false) {
              return { status: "queued", detail: parsed.error || "orca agent send returned ok=false" };
            }
          } catch {
            // accept non-JSON stdout if exit 0
          }
        }
        return { status: "woken", detail: `orca agent send (${chatArg})` };
      } catch (err) {
        return { status: "queued", detail: `orca agent send fallback (${err?.message || "failed"})` };
      }
    }

    if (!allowTerminalPtyWake) {
      return {
        status: "queued",
        detail: "orca terminal hostWake disabled by design (use harness wake or explicit PTY macro)",
      };
    }

    const screen = await this.readScreen(session, { lines: 15, exec, binary, env });
    if (!screen?.ok || screen.connected === false || screen.writable === false) {
      return { status: "queued", detail: `orca terminal unavailable (${screen?.reason || "not_ready"})` };
    }
    if (screen.user_draft_present) {
      return { status: "queued", detail: "deferred: user draft present in orca terminal" };
    }
    if (screen.status && screen.status.toLowerCase() !== "idle") {
      return { status: "queued", detail: `deferred: orca terminal status=${screen.status}` };
    }
    const sent = await this.sendPtyInput(session, envelope, { submit: true, exec, binary, env });
    if (sent.ok) {
      return { status: "woken", detail: sent.detail };
    }
    return { status: "queued", detail: sent.reason || "orca terminal send failed" };
  },
  async sendPtyInput(session, text, { submit = true, exec = execFileSync, binary, env = process.env } = {}) {
    if (!this.canRunPtyMacro(session)) {
      return { ok: false, reason: "orca target does not support PTY macro delivery" };
    }
    if (env !== process.env && exec === execFileSync && binary === undefined) {
      return { ok: false, reason: "synthetic env disabled orca spawn" };
    }
    const orcaBin = binary !== undefined ? binary : resolveOrcaBinary(env);
    if (!orcaBin) {
      return { ok: false, reason: "orca binary not found" };
    }
    const run = (args) =>
      exec(orcaBin, args, {
        encoding: "utf8",
        timeout: ORCA_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: ORCA_MAX_BUFFER,
        env,
      });
    try {
      const listOut = run(["terminal", "list", "--include-visual-layouts", "--json"]);
      const handle = resolveOrcaLiveTerminalHandle(listOut, session.workspace_target);
      if (!handle) {
        return { ok: false, reason: "orca terminal handle not connected or not found" };
      }
      const args = ["terminal", "send", "--terminal", handle, "--text", String(text ?? "")];
      if (submit) args.push("--enter");
      args.push("--json");
      const raw = run(args);
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.ok === false) {
            return { ok: false, reason: parsed.error || "orca terminal send returned ok=false" };
          }
        } catch {
          // non-JSON output still accepted
        }
      }
      return { ok: true, handle, detail: `orca terminal send (${handle})` };
    } catch (err) {
      return { ok: false, reason: err?.message || "orca terminal send failed" };
    }
  },
};

export const oscWorkspaceAdapter = {
  id: "osc",
  supportsDraftWait: false,
  supportsPtyMacro: false,
  detect({ env = process.env }) {
    if (env.TERM_PROGRAM || env.WT_SESSION || process.stdout.isTTY) {
      return {
        matched: true,
        workspaceType: "osc",
        workspaceTarget: env.WT_SESSION || env.TERM_PROGRAM || "tty",
        tabName: "",
      };
    }
    return { matched: false };
  },
  async syncTitle(session, { status, unread = 0, oscWriter = writeOscTitle } = {}) {
    const title = formatTabTitle(session.name, status || session.status, unread);
    const wrote = oscWriter(title);
    return { synced: wrote, title, reason: wrote ? "osc" : "non-tty" };
  },
  async setBadge(session, unread, opts) {
    return this.syncTitle(session, { ...opts, unread });
  },
};
