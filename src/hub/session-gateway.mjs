import { createHarnessRegistry } from "../adapters/harness/registry.mjs";
import { evaluateSessionLiveness, getMessage, getSession, markMessageRead } from "../store.mjs";
export function createSessionGateway({ channel, binding, store, hub, thread, state, save, registry = createHarnessRegistry(), now = Date.now }) {
  const { address, peer, label, sender, inbox, deliver, accepts } = channel;
  if (!thread || state.pending || (state.thread && state.thread !== thread))
    throw Error("Missing binding or incompatible gateway checkpoint");
  state.thread = thread;
  state.routes ??= {};
  for (const route of Object.values(state.routes)) route.thread ??= thread;
  save(state);
  const live = () => {
    const target = getSession(store.db, thread);
    return target?.session_id === thread && accepts(target) && target.room === "global" &&
      target.role !== "writer" && evaluateSessionLiveness(target).live;
  };
  const heartbeat = async () => {
    const online = live();
    return hub.call("io.modelcontextprotocol/events/heartbeat", {
      node: address, machine: address.split("/")[0], local_sessions: [{ last_activity_at: getSession(store.db, thread)?.last_activity_at ?? null, state: online ? "ready" : "offline" }]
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
      if (parent?.to_session !== route.thread || parent.from_session !== peer || parent.room !== "global") continue;
      // Codex queue 接受指標不等於 Agent 已取件。
      if (parent.read_at && !route.acked) {
        await hub.ackMessage(id);
        route.acked = true;
        save(state);
      }
      const replies = store.db.prepare(`SELECT * FROM messages WHERE reply_to_id = ?
        AND from_session = ? AND to_session = ? AND room = 'global' AND read_at IS NULL
        ORDER BY created_at`).all(id, route.thread, peer);
      for (const r of replies) {
        if (r.hop_count > parent.max_hops || JSON.parse(r.sensitivity_labels_json).some(x => x !== label)) continue;
        const sent = await hub.send({ to: inbox, from: address, from_machine: address.split("/")[0],
          text: r.text, ask_id: route.askId, message_id: r.message_id, reply_to_id: id });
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
      if (binding) {
        const next = binding();
        if (!next) throw Error("Missing binding");
        if (thread !== next) {
          state.thread = thread = next;
          save(state);
        }
      }
      await flush();
      if (!live()) return;
      const page = await hub.list({ to: address, cursor: state.cursor, limit: 20 });
      for (const item of page.items) {
        if (item.to_name === address && item.room === "global" && item.from_name === sender &&
            !item.room_ack_at && item.hop_count < item.max_hops) {
          if (!live()) return;
          state.wakes = (state.wakes || []).filter(t => t > now() - 60000);
          if (state.wakes.length >= 3) return;
          const id = item.message_id;
          if (!/^[a-f0-9-]{36}$/i.test(id)) throw Error("Invalid gateway message id");
          const m = await hub.fetchMessage(id);
          if (m?.message_id !== id || m.from_name !== item.from_name || m.to_name !== address ||
              m.room !== "global" || !live()) throw Error("Invalid gateway target");
          if (binding && binding() !== thread) return;
          state.wakes.push(now());
          save(state);
          const prior = getMessage(store.db, id);
          const owner = prior?.to_session || thread;
          const [result] = await deliver({ store, registry, thread: owner, message: m });
          const stored = getMessage(store.db, id);
          if (!result.ok || stored?.message_id !== id || stored.to_session !== owner || stored.from_session !== peer)
            throw Error("Session dispatch failed");
          state.routes[id] = { thread: owner, askId: m.ask_id, expires: m.expires_at, acked: false };
        }
        state.cursor = item.cursor;
        save(state);
      }
    } finally { polling = false; }
  }
  return { poll, heartbeat };
}
