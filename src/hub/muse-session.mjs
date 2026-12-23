import { createHarnessRegistry } from "../adapters/harness/registry.mjs";
import { evaluateSessionLiveness, getMessage, getSession, markMessageRead } from "../store.mjs";
import { bridgeMuseMessagesToLocal } from "./muse-bridge.mjs";

const address = "local/codex";
const peer = "external:muse:local";
const label = "external:mcp:hail-hub-muse";

export function createSessionWorker({ store, hub, thread, state, save, registry = createHarnessRegistry(), now = Date.now }) {
  if (!thread || state.pending || (state.thread && state.thread !== thread))
    throw Error("Missing binding or incompatible Muse checkpoint");
  state.thread = thread;
  state.routes ??= {};
  save(state);
  const live = () => {
    const target = getSession(store.db, thread);
    return target?.session_id === thread && target.harness === "codex" && target.room === "global" &&
      target.role !== "writer" && evaluateSessionLiveness(target).live;
  };
  const heartbeat = async () => {
    const online = live();
    return hub.call("io.modelcontextprotocol/events/heartbeat", {
      node: address, machine: "local", local_sessions: [{ state: online ? "ready" : "offline" }]
    });
  };

  async function flush() {
    for (const [id, route] of Object.entries(state.routes)) {
      if (route.expires && route.expires <= now()) {
        delete state.routes[id];
        save(state);
        continue;
      }
      const parent = getMessage(store.db, id);
      if (parent?.to_session !== thread || parent.from_session !== peer || parent.room !== "global") continue;
      // Codex queue 接受指標不等於 Agent 已取件。
      if (parent.read_at && !route.acked) {
        await hub.ackMessage(id);
        route.acked = true;
        save(state);
      }
      const replies = store.db.prepare(`SELECT * FROM messages WHERE reply_to_id = ?
        AND from_session = ? AND to_session = ? AND room = 'global' AND read_at IS NULL
        ORDER BY created_at`).all(id, thread, peer);
      for (const r of replies) {
        if (r.hop_count > parent.max_hops || JSON.parse(r.sensitivity_labels_json).some(x => x !== label)) continue;
        const sent = await hub.send({ to: "muse", from: address, from_machine: "local",
          text: r.text, message_id: r.message_id, reply_to_id: id });
        if (sent?.message_id !== r.message_id) throw Error("Missing Hub acceptance");
        markMessageRead(store.db, r.message_id);
      }
    }
  }

  let polling = false;
  async function poll() {
    if (polling) return;
    polling = true;
    try {
      await flush();
      if (!live()) return;
      const page = await hub.list({ to: address, cursor: state.cursor, limit: 20 });
      for (const item of page.items) {
        if (item.to_name === address && item.room === "global" && item.from_name === "muse/muse" &&
            !item.room_ack_at && item.hop_count < item.max_hops) {
          if (!live()) return;
          state.wakes = (state.wakes || []).filter(t => t > now() - 60000);
          if (state.wakes.length >= 3) return;
          const id = item.message_id;
          if (!/^[a-f0-9-]{36}$/i.test(id)) throw Error("Invalid Muse message id");
          const m = await hub.fetchMessage(id);
          if (m?.message_id !== id || m.from_name !== item.from_name || m.to_name !== address ||
              m.room !== "global" || !live()) throw Error("Invalid Muse target");
          state.wakes.push(now());
          save(state);
          // 本機以完整 Hub ID 關聯，禁止外部提供本機身分或任意 ask ID。
          const [result] = await bridgeMuseMessagesToLocal({
            store, registry, to: thread, hub: "hail-hub-muse", senderClearance: [label],
            messages: [{ ...m, from_session: peer, ask_id: id, expects_reply: true }]
          });
          const stored = getMessage(store.db, id);
          if (!result.ok || stored?.message_id !== id || stored.to_session !== thread || stored.from_session !== peer)
            throw Error("Muse dispatch failed");
          state.routes[id] = { expires: m.expires_at, acked: false };
        }
        state.cursor = item.cursor;
        save(state);
      }
    } finally { polling = false; }
  }
  return { poll, heartbeat };
}
