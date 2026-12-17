import { getMessage, openStore } from "../store.mjs";
import { dispatchMessage, whoAgents } from "../router.mjs";
import { createTransportRegistry } from "../adapters/transport/registry.mjs";
import { getMachine, getLocalMachineName } from "../adapters/transport/machines.mjs";

/**
 * 向後相容層：`src/remote/connect.mjs` 的公開 API 保留原簽名，實作已移至
 * `src/adapters/transport/`（`connect-server.mjs`、`ssh.mjs`、`registry.mjs`）。
 */
export { runConnectServer } from "../adapters/transport/connect-server.mjs";

const transportRegistry = createTransportRegistry();

/**
 * One-shot RPC client over `--via` / SSH `hail connect`（相容舊介面）。
 * `request` 為舊式 request 物件（`{ op, from, to, text, ... }`），同時作為 envelopeMeta。
 */
export async function callRemoteConnect(machineName, request, { explicitHome, timeoutMs = 8000 } = {}) {
  const machine = getMachine(machineName, explicitHome);
  if (!machine) {
    return { ok: false, status: "unreachable", error: `Unknown machine: ${machineName}` };
  }
  return transportRegistry.send(machine.name, request, { explicitHome, timeoutMs, machine });
}

/**
 * Persistent bidirectional relay client (NAT traversal):
 * Subscribes to `<localMachine>/*` on the remote host and writes incoming relayed messages
 * into the local SQLite WAL store, triggering local Harness/Workspace delivery.
 *
 * 實際長連線與指數退避重連由 Transport Adapter（`startRelay`）負責；此層只把 inbound
 * envelope 寫入本地 store 並喚醒本機 Agent。`health()` 可讀取目前連線與重連狀態。
 */
export function startRemoteRelay({
  machineName,
  localMachine = getLocalMachineName(),
  explicitHome,
  registry,
  onRelay,
  ...relayOptions
} = {}) {
  let store = null;
  let stopped = false;

  const handle = transportRegistry.startRelay(
    machineName,
    async (m) => {
      if (stopped || !store) return;
      try {
        const target = m.to_name.startsWith(`${localMachine}/`)
          ? m.to_name.slice(localMachine.length + 1)
          : m.to_name;
        const fromName = m.from_name.includes("/") ? m.from_name : `${machineName}/${m.from_name}`;
        const taintLabels = Array.isArray(m.taint_labels) ? m.taint_labels.filter(Boolean) : [];
        const sender = {
          session_id: `${machineName}/${m.from_session || fromName}`,
          name: fromName,
          harness: "remote",
          cwd: machineName,
          capabilities: ["remote"],
          ...(taintLabels.length > 0 ? { taint_labels: taintLabels } : {}),
        };
        const res = await dispatchMessage(store, registry, sender, {
          to: target,
          text: m.text,
          expectsReply: m.expects_reply,
          askId: m.ask_id,
          replyToId: m.reply_to_id,
          allowBroadcastReplyId: m.allow_broadcast_reply_id ?? null,
          hopCount: m.hop_count,
          room: m.room || "global",
          maxHops: m.max_hops || 5,
          queuedAtRelay: m.queued_at_relay ?? null,
          relayedAt: m.relayed_at ?? Date.now(),
          // mcp Hub 入站：保留 hub message_id（幂等去重）、created_at，強制 Pointer 門鈴與 DIFC taint 標記
          ...(m.message_id ? { messageId: m.message_id } : {}),
          ...(m.created_at !== undefined && m.created_at !== null ? { createdAt: m.created_at } : {}),
          ...(m.force_pointer === true ? { deliveryMode: "pointer" } : {}),
          ...(taintLabels.length > 0 ? { allowIfcOverride: true } : {}),
        });
        if (typeof onRelay === "function") onRelay({ inbound: m, dispatched: res });
        return res;
      } catch (err) {
        if (typeof onRelay === "function") {
          onRelay({ inbound: m, error: err?.message || String(err) });
        }
        return { ok: false, error: err?.message || String(err) };
      }
    },
    {
      localMachine,
      explicitHome,
      ...relayOptions,
      // `fetched_by_agent`（fetched_at 非空）→ mcp transport 對 Hub 回傳 room_ack
      lookupMessage: (id) => {
        if (!store) return null;
        const row = getMessage(store.db, id);
        return row ? { fetched: Boolean(row.fetched_at), delivery_status: row.delivery_status } : null;
      },
      // 輕量 Hub 成員心跳：只帶邏輯在線名單（避免高頻 presence 同步）
      presence: () => {
        if (!store) return [];
        return whoAgents(store, { includeAll: false }).map((s) => ({
          name: s.name,
          harness: s.harness,
          status: s.status,
          workspace: s.workspace_type || "",
        }));
      },
    }
  );

  store = openStore(explicitHome);

  return {
    transport: handle.transport,
    machine: handle.machine,
    localMachine: handle.localMachine,
    health: () => handle.health(),
    stop() {
      stopped = true;
      return Promise.resolve(handle.stop()).then(() => {
        try {
          store?.close();
        } catch {
          // ignore close race
        }
      });
    },
  };
}
