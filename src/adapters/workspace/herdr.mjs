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

export const herdrWorkspaceAdapter = {
  id: "herdr",
  supportsDraftWait: true,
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
};
