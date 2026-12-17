/**
 * 預留的 `mcp` Transport Adapter（`mcp2cli` 整合屬後續 stage `remote.mcp2cli-transport`）。
 *
 * 限制（TRACK-remote 有效禁令）：
 *   - `mcp2cli` 是選配的外部 CLI Transport；未安裝時不得影響本機 SQLite 與 `ssh`/`via` 功能。
 *   - 禁止走 `mcp2cli daemon` 代理 `events stream`；Windows 上直接消費 stdout NDJSON。
 *
 * 本 stage 只保留契約形狀：任何呼叫都誠實回報 unavailable，不假裝成功。
 */
export const MCP_TRANSPORT_UNAVAILABLE_REASON =
  "mcp transport is reserved for remote.mcp2cli-transport (not implemented in remote.transport-abstraction)";

export const mcpTransport = {
  id: "mcp",
  description: "reserved: mcp2cli-based MCP transport (remote.mcp2cli-transport)",
  reserved: true,
  capabilities: [],
  matches: (machine) => machine?.transport === "mcp",

  available() {
    return { available: false, reason: MCP_TRANSPORT_UNAVAILABLE_REASON };
  },

  async send() {
    return {
      ok: false,
      status: "unavailable",
      transport: "mcp",
      error: MCP_TRANSPORT_UNAVAILABLE_REASON,
      loop_guard_capped: false,
    };
  },

  startRelay() {
    throw new Error(`mcp transport is unavailable: ${MCP_TRANSPORT_UNAVAILABLE_REASON}`);
  },

  async syncSince(cursor) {
    return {
      ok: false,
      supported: false,
      transport: "mcp",
      cursor: cursor ?? null,
      messages: [],
      detail: MCP_TRANSPORT_UNAVAILABLE_REASON,
    };
  },

  async healthCheck(machineName) {
    return {
      ok: false,
      reachable: false,
      transport: "mcp",
      machine: machineName ?? null,
      status: "unavailable",
      error: MCP_TRANSPORT_UNAVAILABLE_REASON,
      latency_ms: 0,
      pong: null,
    };
  },
};
