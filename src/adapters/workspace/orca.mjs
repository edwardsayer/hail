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

export const orcaWorkspaceAdapter = {
  id: "orca",
  supportsDraftWait: false,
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
};

export const oscWorkspaceAdapter = {
  id: "osc",
  supportsDraftWait: false,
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
