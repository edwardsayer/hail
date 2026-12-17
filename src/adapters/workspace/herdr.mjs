import { execFile, execFileSync } from "node:child_process";

/**
 * Herdr exposes the human tab name only through `hc get <id>` labels.where,
 * formatted as "<space> / <tab>" (e.g. "hail / hail-herdr-c").
 */
export function parseHerdrTabName(raw) {
  try {
    const info = JSON.parse(raw);
    const where = info?.labels?.where;
    if (typeof where === "string" && where) {
      const idx = where.lastIndexOf(" / ");
      return (idx >= 0 ? where.slice(idx + 3) : where).trim();
    }
    if (typeof info?.name === "string" && info.name) return info.name;
  } catch {
    // not JSON; fall through
  }
  return "";
}

export function resolveHerdrTabName(env = process.env) {
  if (env.HC_TERMINAL_NAME) return env.HC_TERMINAL_NAME;
  if (env.HERDR_TAB_NAME) return env.HERDR_TAB_NAME;
  const target = env.HC_TERMINAL_ID;
  if (!target) return "";
  // Avoid spawning `hc` for synthetic env objects (tests / overrides).
  if (env !== process.env) return "";
  try {
    const raw = execFileSync("hc", ["get", target], { encoding: "utf8", timeout: 2000, windowsHide: true });
    return parseHerdrTabName(raw);
  } catch {
    return "";
  }
}

export function formatTabTitle(name, status = "idle", unread = 0) {
  const prefix = unread > 0 ? `[${unread}] ` : "";
  return `${prefix}${name} [${status}]`;
}

export function parseHerdrReadOutput(raw, maxLines = 40) {
  const limit = Math.max(1, Number(maxLines) || 40);
  const normalizeLines = (val) => {
    if (Array.isArray(val)) return val.map((l) => String(l ?? ""));
    if (typeof val === "string") return val.split(/\r?\n/);
    return [];
  };
  let allLines = [];
  let reportedTruncated = false;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      reportedTruncated = Boolean(parsed.truncated || parsed.limited);
      if (Array.isArray(parsed.lines)) {
        allLines = normalizeLines(parsed.lines);
      } else if (parsed.history !== undefined || parsed.screen !== undefined) {
        allLines = [...normalizeLines(parsed.history), ...normalizeLines(parsed.screen)];
      } else {
        allLines = normalizeLines(parsed.text ?? parsed.content ?? parsed.output ?? "");
      }
    }
  } catch {
    allLines = String(raw || "").split(/\r?\n/);
  }
  while (allLines.length > 0 && allLines[allLines.length - 1] === "") {
    allLines.pop();
  }
  const truncated = reportedTruncated || allLines.length > limit;
  const lines = allLines.slice(-limit);
  return { lines, truncated };
}

export const herdrWorkspaceAdapter = {
  id: "herdr",
  supportsDraftWait: true,
  supportsPtyMacro: true,
  detect({ env = process.env }) {
    if (env.HC_TERMINAL_ID || env.HERDR_ENV) {
      return {
        matched: true,
        workspaceType: "herdr",
        workspaceTarget: env.HC_TERMINAL_ID || env.HERDR_PANE_ID || "herdr",
        tabName: resolveHerdrTabName(env) || env.HC_TERMINAL_ID || "",
      };
    }
    return { matched: false };
  },
  async syncTitle(session, { status, unread = 0, exec = execFile } = {}) {
    const title = formatTabTitle(session.name, status || session.status, unread);
    if (!session.workspace_target) return { synced: false, reason: "no workspace_target" };
    return new Promise((resolve) => {
      exec(
        "hc",
        ["label", session.workspace_target, `hail_title=${title}`, `hail_unread=${unread}`],
        { windowsHide: true, timeout: 3000 },
        (err) => resolve({ synced: !err, title, reason: err ? err.message : "hc label" })
      );
    });
  },
  async setBadge(session, unread, opts) {
    return this.syncTitle(session, { ...opts, unread });
  },
  async hostWake(session, envelope, { ifIdle = true, exec = execFile } = {}) {
    if (!session.workspace_target) {
      return { status: "queued", detail: "herdr workspace_target missing" };
    }
    const args = ["send", ...(ifIdle ? ["--if", "idle"] : []), session.workspace_target, envelope];
    return new Promise((resolve) => {
      exec("hc", args, { windowsHide: true, timeout: 4000 }, (err) => {
        if (!err) resolve({ status: "woken", detail: `herdr hc send (${session.workspace_target})` });
        else resolve({ status: "queued", detail: `herdr hc send fallback (${err.code || err.message})` });
      });
    });
  },
  async readScreen(session, { lines = 40, exec = execFile, env = process.env } = {}) {
    if (!session?.workspace_target) {
      return { ok: false, source: "unavailable", lines: [], truncated: false, reason: "herdr workspace_target missing" };
    }
    if (env !== process.env && exec === execFile) {
      return { ok: false, source: "unavailable", lines: [], truncated: false, reason: "synthetic env disabled hc spawn" };
    }
    return new Promise((resolve) => {
      exec(
        "hc",
        ["read", session.workspace_target, "--lines", String(Math.max(1, Number(lines) || 40)), "--json"],
        { windowsHide: true, timeout: 2000, maxBuffer: 1024 * 1024 },
        (err, stdout = "", stderr = "") => {
          if (err) {
            resolve({
              ok: false,
              source: "unavailable",
              lines: [],
              truncated: false,
              reason: String(stderr || err.message || "hc read failed").trim(),
            });
            return;
          }
          const parsed = parseHerdrReadOutput(stdout, lines);
          let meta = { connected: true, writable: true, user_draft_present: false, status: "" };
          try {
            const rawJson = JSON.parse(stdout);
            if (rawJson && typeof rawJson === "object") {
              const draft = rawJson.user_draft_present ?? rawJson.draft ?? rawJson.composer_text;
              meta = {
                connected: rawJson.connected !== false,
                writable: rawJson.writable !== false,
                user_draft_present: typeof draft === "string" ? draft.trim().length > 0 : Boolean(draft),
                status: typeof rawJson.status === "string" ? rawJson.status : "",
              };
            }
          } catch {
            // plain text output
          }
          resolve({ ok: true, source: "screen", lines: parsed.lines, truncated: parsed.truncated, ...meta });
        }
      );
    });
  },
  async sendPtyInput(session, text, { submit = true, exec = execFile, env = process.env } = {}) {
    if (!session?.workspace_target) {
      return { ok: false, reason: "herdr workspace_target missing" };
    }
    if (env !== process.env && exec === execFile) {
      return { ok: false, reason: "synthetic env disabled hc spawn" };
    }
    const payload = submit ? String(text ?? "") : String(text ?? "");
    const args = submit ? ["send", session.workspace_target, payload] : ["send", "--no-enter", session.workspace_target, payload];
    return new Promise((resolve) => {
      exec("hc", args, { windowsHide: true, timeout: 4000 }, (err, _stdout = "", stderr = "") => {
        if (!err) {
          resolve({ ok: true, detail: `herdr hc send (${session.workspace_target})` });
        } else {
          resolve({ ok: false, reason: String(stderr || err.message || "hc send failed").trim() });
        }
      });
    });
  },
};
