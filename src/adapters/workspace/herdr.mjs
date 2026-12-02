import { execFile } from "node:child_process";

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
        tabName: env.HC_TERMINAL_NAME || env.HC_TERMINAL_ID || "",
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
