import { piAdapter } from "./pi.mjs";
import { agyAdapter } from "./agy.mjs";
import { claudeAdapter } from "./claude.mjs";
import { codexAdapter } from "./codex.mjs";
import { jcodeAdapter } from "./jcode.mjs";
import { webhookAdapter } from "./webhook.mjs";

const HARNESS_ALIASES = {
  agy: "antigravity",
  claude: "claude-code",
};

export function createHarnessRegistry(customAdapters = []) {
  const adapters = [piAdapter, claudeAdapter, codexAdapter, jcodeAdapter, agyAdapter, webhookAdapter, ...customAdapters];
  const byId = new Map(adapters.map((a) => [a.id, a]));
  const resolveId = (id) => (byId.has(id) ? id : HARNESS_ALIASES[id] || id);

  return {
    list: () => adapters.map((a) => ({ id: a.id, capabilities: a.capabilities })),
    get: (id) => byId.get(resolveId(id)) || null,
    detect({ env = process.env, explicitHarness = "", ...options } = {}) {
      const resolvedExplicit = resolveId(explicitHarness);
      if (resolvedExplicit && byId.has(resolvedExplicit)) {
        const adapter = byId.get(resolvedExplicit);
        const match = adapter.detect?.({ env, explicitHarness: resolvedExplicit, ...options }) || {};
        return { id: adapter.id, capabilities: adapter.capabilities, ...match };
      }
      for (const adapter of adapters) {
        const match = adapter.detect?.({ env, ...options });
        if (match?.matched) {
          return { id: adapter.id, capabilities: adapter.capabilities, ...match };
        }
      }
      return null;
    },
    async deliver(targetSession, envelope, msg, options = {}) {
      const adapter = byId.get(targetSession.harness);
      if (!adapter || typeof adapter.deliver !== "function") {
        return { status: "queued", detail: "no deliver adapter; waiting for watch/drain" };
      }
      return adapter.deliver(targetSession, envelope, msg, options);
    },
    async readTranscript(targetSession, options = {}) {
      const adapter = byId.get(resolveId(targetSession?.harness));
      if (!adapter || typeof adapter.readTranscript !== "function") {
        return { ok: false, source: "unavailable", path: "", entries: [], truncated: false, reason: "harness adapter has no readTranscript" };
      }
      return adapter.readTranscript(targetSession, options);
    },
    async install(id, opts = {}) {
      const resolved = resolveId(id);
      const adapter = byId.get(resolved);
      if (!adapter) throw new Error(`Unknown harness adapter: ${id}`);
      if (typeof adapter.install !== "function") {
        return { id: adapter.id, installed: false, dryRun: Boolean(opts.dryRun), detail: "no install hook needed" };
      }
      return adapter.install(opts);
    },
    async uninstall(id, opts = {}) {
      const resolved = resolveId(id);
      const adapter = byId.get(resolved);
      if (!adapter) throw new Error(`Unknown harness adapter: ${id}`);
      if (typeof adapter.uninstall !== "function") {
        return { id: adapter.id, uninstalled: false, dryRun: Boolean(opts.dryRun), detail: "no uninstall hook needed" };
      }
      return adapter.uninstall(opts);
    },
  };
}
