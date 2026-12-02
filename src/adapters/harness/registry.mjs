import { piAdapter } from "./pi.mjs";
import { agyAdapter } from "./agy.mjs";
import { claudeAdapter } from "./claude.mjs";
import { codexAdapter } from "./codex.mjs";
import { jcodeAdapter } from "./jcode.mjs";

export function createHarnessRegistry(customAdapters = []) {
  const adapters = [piAdapter, claudeAdapter, codexAdapter, jcodeAdapter, agyAdapter, ...customAdapters];
  const byId = new Map(adapters.map((a) => [a.id, a]));

  return {
    list: () => adapters.map((a) => ({ id: a.id, capabilities: a.capabilities })),
    get: (id) => byId.get(id) || null,
    detect({ env = process.env, explicitHarness = "" } = {}) {
      if (explicitHarness && byId.has(explicitHarness)) {
        const adapter = byId.get(explicitHarness);
        const match = adapter.detect?.({ env }) || {};
        return { id: adapter.id, capabilities: adapter.capabilities, ...match };
      }
      for (const adapter of adapters) {
        const match = adapter.detect?.({ env });
        if (match?.matched) {
          return { id: adapter.id, capabilities: adapter.capabilities, ...match };
        }
      }
      return null;
    },
    async deliver(targetSession, envelope, msg) {
      const adapter = byId.get(targetSession.harness);
      if (!adapter || typeof adapter.deliver !== "function") {
        return { status: "queued", detail: "no deliver adapter; waiting for watch/drain" };
      }
      return adapter.deliver(targetSession, envelope, msg);
    },
    async install(id, opts = {}) {
      const adapter = byId.get(id);
      if (!adapter) throw new Error(`Unknown harness adapter: ${id}`);
      if (typeof adapter.install !== "function") {
        return { id, installed: false, detail: "no install hook needed" };
      }
      return adapter.install(opts);
    },
  };
}
