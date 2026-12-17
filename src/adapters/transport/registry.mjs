import { getMachine } from "./machines.mjs";
import { mcpTransport } from "./mcp.mjs";
import { sshTransport, viaTransport } from "./ssh.mjs";

/**
 * Transport Adapter Registry — 第三軸（與 Harness Adapter、Workspace Adapter 正交）。
 *
 * 每個 adapter 提供：
 *   - `send(target, envelopeMeta, opts)`   一次性傳送（跨機 RPC／relay 佇列）
 *   - `startRelay(machineName, onInbound, opts)` 長連線訂閱，回傳 `{ stop(), health() }`
 *   - `syncSince(cursor, opts)`            cursor 離線補收（ssh/via 不支援，mcp 後續 stage 提供）
 *   - `healthCheck(machineName, opts)`     可達性與延遲
 *
 * `resolve(machine)` 依 machine 設定挑選 adapter：`machine.transport` 明確指定優先，
 * 否則依序以 `matches()` 比對（`via` 先於 `ssh`；`relay` 型 machine 不撥號，回傳 null）。
 */
export function createTransportRegistry({ customAdapters = [] } = {}) {
  // Order matters: via (explicit command) before ssh; mcp is reserved/optional.
  const adapters = [...customAdapters, viaTransport, sshTransport, mcpTransport];
  const byId = new Map(adapters.map((a) => [a.id, a]));

  function resolve(machine) {
    if (!machine) return null;
    if (machine.transport) return byId.get(machine.transport) || null;
    for (const adapter of adapters) {
      if (adapter.reserved) continue;
      if (adapter.matches?.(machine)) return adapter;
    }
    return null;
  }

  function resolveWithMachine(machineName, opts = {}) {
    const machine =
      machineName && typeof machineName === "object" ? machineName : getMachine(machineName, opts.explicitHome);
    const label = typeof machineName === "string" ? machineName : machine?.name;
    return { machine, label };
  }

  return {
    list: () =>
      adapters.map((a) => ({
        id: a.id,
        capabilities: [...(a.capabilities || [])],
        reserved: Boolean(a.reserved),
        ...a.available(),
      })),    get: (id) => byId.get(id) || null,
    resolve,

    async send(machineName, envelopeMeta = {}, opts = {}) {
      const { machine, label } = resolveWithMachine(machineName, opts);
      if (!machine) {
        return { ok: false, status: "unreachable", error: `Unknown machine: ${label}`, loop_guard_capped: false };
      }
      const adapter = resolve(machine);
      if (!adapter) {
        return {
          ok: false,
          status: "unreachable",
          error: `No transport adapter for machine: ${machine.name}`,
          loop_guard_capped: false,
        };
      }
      return adapter.send(machine.name, envelopeMeta, { ...opts, machine });
    },

    startRelay(machineName, onInbound, opts = {}) {
      const { machine, label } = resolveWithMachine(machineName, opts);
      if (!machine) throw new Error(`Unknown machine: ${label}`);
      const adapter = resolve(machine);
      if (!adapter) throw new Error(`No transport adapter for machine: ${machine.name}`);
      const avail = adapter.available({ machine, env: opts.env });
      if (!avail.available) {
        throw new Error(`Transport ${adapter.id} is unavailable: ${avail.reason || "unknown reason"}`);
      }
      return adapter.startRelay(machine.name, onInbound, { ...opts, explicitHome: opts.explicitHome });
    },

    async syncSince(machineName, cursor, opts = {}) {
      const { machine, label } = resolveWithMachine(machineName, opts);
      if (!machine) {
        return {
          ok: false,
          supported: false,
          cursor: cursor ?? null,
          messages: [],
          detail: `Unknown machine: ${label}`,
        };
      }
      const adapter = resolve(machine);
      if (!adapter) {
        return {
          ok: false,
          supported: false,
          cursor: cursor ?? null,
          messages: [],
          detail: `No transport adapter for machine: ${machine.name}`,
        };
      }
      return adapter.syncSince(cursor, { ...opts, machine, machineName: machine.name });
    },

    async healthCheck(machineName, opts = {}) {
      const { machine, label } = resolveWithMachine(machineName, opts);
      if (!machine) {
        return {
          ok: false,
          reachable: false,
          transport: null,
          machine: label ?? null,
          status: "unknown_machine",
          error: `Unknown machine: ${label}`,
          latency_ms: 0,
        };
      }
      const adapter = resolve(machine);
      if (!adapter) {
        return {
          ok: false,
          reachable: false,
          transport: null,
          machine: machine.name,
          status: "no_transport",
          error: `No transport adapter for machine: ${machine.name}`,
          latency_ms: 0,
        };
      }
      return adapter.healthCheck(machine.name, opts);
    },
  };
}
