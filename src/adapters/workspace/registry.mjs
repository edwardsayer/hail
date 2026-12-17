import { herdrWorkspaceAdapter } from "./herdr.mjs";
import { orcaWorkspaceAdapter, oscWorkspaceAdapter } from "./orca.mjs";
import { acpHostWorkspaceAdapter } from "./acp-host.mjs";

export function createWorkspaceRegistry(customAdapters = []) {
  // Order matters: explicit acp-host / herdr / orca before generic osc fallback
  const adapters = [acpHostWorkspaceAdapter, herdrWorkspaceAdapter, orcaWorkspaceAdapter, ...customAdapters, oscWorkspaceAdapter];
  const byId = new Map(adapters.map((a) => [a.id, a]));

  return {
    list: () =>
      adapters.map((a) => ({
        id: a.id,
        supportsDraftWait: Boolean(a.supportsDraftWait),
        supportsPtyMacro: Boolean(a.supportsPtyMacro),
      })),
    get: (id) => byId.get(id) || null,
    detect({ env = process.env } = {}) {
      for (const adapter of adapters) {
        const match = adapter.detect?.({ env });
        if (match?.matched) {
          return {
            id: adapter.id,
            supportsDraftWait: Boolean(adapter.supportsDraftWait),
            supportsPtyMacro: Boolean(adapter.supportsPtyMacro),
            ...match,
          };
        }
      }
      return null;
    },
    supportsPtyMacro(session) {
      const adapter = byId.get(session?.workspace_type);
      if (!adapter || !adapter.supportsPtyMacro) return false;
      if (typeof adapter.canRunPtyMacro === "function") {
        return Boolean(adapter.canRunPtyMacro(session));
      }
      return Boolean(session?.workspace_target);
    },
    async syncTitle(session, opts = {}) {
      const adapter = byId.get(session.workspace_type);
      if (!adapter || typeof adapter.syncTitle !== "function") return { synced: false };
      return adapter.syncTitle(session, opts);
    },
    async setBadge(session, unread, opts = {}) {
      const adapter = byId.get(session.workspace_type);
      if (!adapter || typeof adapter.setBadge !== "function") return { synced: false };
      return adapter.setBadge(session, unread, opts);
    },
    async hostWake(session, envelope, opts = {}) {
      const adapter = byId.get(session.workspace_type);
      if (!adapter || typeof adapter.hostWake !== "function") {
        return { status: "queued", detail: "workspace adapter has no hostWake" };
      }
      return adapter.hostWake(session, envelope, opts);
    },
    async readScreen(session, opts = {}) {
      const adapter = byId.get(session?.workspace_type);
      if (!adapter || typeof adapter.readScreen !== "function") {
        return { ok: false, source: "unavailable", lines: [], truncated: false, reason: "workspace adapter has no readScreen" };
      }
      return adapter.readScreen(session, opts);
    },
    async sendPtyInput(session, text, opts = {}) {
      const adapter = byId.get(session?.workspace_type);
      if (!adapter || typeof adapter.sendPtyInput !== "function") {
        return { ok: false, reason: "workspace adapter has no sendPtyInput" };
      }
      return adapter.sendPtyInput(session, text, opts);
    },
    async install(id, opts = {}) {
      const adapter = byId.get(id);
      if (!adapter) throw new Error(`Unknown workspace adapter: ${id}`);
      if (typeof adapter.install !== "function") {
        return { id: adapter.id, installed: false, dryRun: Boolean(opts.dryRun), detail: "no install hook needed; uses host env/CLI" };
      }
      return adapter.install(opts);
    },
    async uninstall(id, opts = {}) {
      const adapter = byId.get(id);
      if (!adapter) throw new Error(`Unknown workspace adapter: ${id}`);
      if (typeof adapter.uninstall !== "function") {
        return { id: adapter.id, uninstalled: false, dryRun: Boolean(opts.dryRun), detail: "no uninstall hook needed; uses host env/CLI" };
      }
      return adapter.uninstall(opts);
    },
  };
}
