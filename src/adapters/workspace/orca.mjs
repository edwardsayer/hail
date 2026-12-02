import { formatTabTitle } from "./herdr.mjs";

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
    if (env.ORCA_TAB_ID || env.ORCA_TERMINAL_HANDLE) {
      return {
        matched: true,
        workspaceType: "orca",
        workspaceTarget: env.ORCA_TAB_ID || env.ORCA_TERMINAL_HANDLE,
        tabName: env.ORCA_TAB_NAME || "",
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
