import { herdrWorkspaceAdapter } from "./herdr.mjs";
import { orcaWorkspaceAdapter, oscWorkspaceAdapter } from "./orca.mjs";
import { acpHostWorkspaceAdapter } from "./acp-host.mjs";

export function createWorkspaceRegistry(customAdapters = []) {
  // Order matters: explicit acp-host / herdr / orca before generic osc fallback
  const adapters = [acpHostWorkspaceAdapter, herdrWorkspaceAdapter, orcaWorkspaceAdapter, ...customAdapters, oscWorkspaceAdapter];
  const byId = new Map(adapters.map((a) => [a.id, a]));

  return {
    list: () => adapters.map((a) => ({ id: a.id, supportsDraftWait: Boolean(a.supportsDraftWait) })),
    get: (id) => byId.get(id) || null,
    detect({ env = process.env } = {}) {
      for (const adapter of adapters) {
        const match = adapter.detect?.({ env });
        if (match?.matched) return { id: adapter.id, supportsDraftWait: Boolean(adapter.supportsDraftWait), ...match };
      }
      return null;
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
  };
}
