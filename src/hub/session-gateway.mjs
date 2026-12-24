import { createHarnessRegistry } from "../adapters/harness/registry.mjs";
import { evaluateSessionLiveness, getMessage, getSession, markMessageRead, updateDeliveryStatus } from "../store.mjs";
export function createSessionGateway({ channel, binding, store, hub, thread, state, save, registry = createHarnessRegistry(), now = Date.now }) {
  const { address, peer, label, sender, inbox, deliver, accepts, requireAccept = false } = channel;
  if (!thread || state.pending || (state.thread && state.thread !== thread))
    throw Error("Missing binding or incompatible gateway checkpoint");
  state.thread = thread;
  state.routes ??= {};
  for (const route of Object.values(state.routes)) route.thread ??= thread;
  save(state);
  const live = (owner = thread) => {
    const target = getSession(store.db, owner);
    return target?.session_id === owner && accepts(target) && target.room === "global" &&
      target.role !== "writer" && evaluateSessionLiveness(target).live;
  };
  const heartbeat = async () => {
    const online = live();
    return hub.call("io.modelcontextprotocol/events/heartbeat", {
      node: address, machine: address.split("/")[0], local_sessions: [{ last_activity_at: getSession(store.db, thread)?.last_activity_at ?? null, state: online ? "ready" : "offline" }]
    });
  };

  // codex queue 途中被終止的副本停在 dispatching，hook 與未讀清單看不到。
  // 只改本機、不靠 Hub 與檢查點，舊版遺留及已過期的項目也涵蓋。
  // 無法確認 queue 是否已接受，只釋回未讀，不重新喚醒。Worker 鎖保證沒有別的投遞進行中。
  function releaseInterrupted() {
    const stuck = store.db.prepare(
      "SELECT message_id FROM messages WHERE delivery_status = 'dispatching' AND from_session = ?").all(peer);
    for (const { message_id } of stuck)
      updateDeliveryStatus(store.db, message_id, "queued", { receiptDetail: "gateway interrupted during codex queue; not re-sent" });
  }

  // Hub 查無此信時保留項目到過期，換回正確的 Hub 資料後可繼續。紀錄寫進檢查點。
  function noteMissing(id, entry) {
    if (entry.missing) return;
    entry.missing = now();
    save(state);
    console.warn("missing on hub", id);
  }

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
        try {
          await hub.ackMessage(id);
        } catch (error) {
          if (error.code !== -32004) throw error;
          // 回覆一併留在本機，避免送進沒有原信的 Hub。
          noteMissing(id, route);
          continue;
        }
        delete route.missing;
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

  // 先把切換前已入 Hub 的訊息依游標綁到原收件者，再接受新綁定。
  // 不以兩台主機的牆鐘決定歸屬，也不讓離線的舊收件者阻塞新投遞。
  state.waiting ??= {};
  // 重啟通常代表操作者修好了環境，退避中的通知立即重試。
  for (const entry of Object.values(state.waiting)) delete entry.retryAt;
  async function collect() {
    const page = await hub.list({ to: address, cursor: state.cursor, limit: 50 });
    for (const item of page.items) {
      if (item.to_name === address && item.room === "global" && item.from_name === sender &&
          !item.room_ack_at && item.hop_count < item.max_hops) {
        if (!/^[a-f0-9-]{36}$/i.test(item.message_id)) throw Error("Invalid gateway message id");
        state.waiting[item.message_id] ??= { owner: thread, expires: item.expires_at };
      }
    }
    if (page.items.length) {
      state.cursor = page.items.at(-1).cursor;
      save(state);
    }
    return page.hasMore;
  }

  let polling = false;
  async function poll() {
    if (polling) return;
    polling = true;
    try {
      releaseInterrupted();
      await flush();
      const next = binding ? binding() : thread;
      if (!next) throw Error("Missing binding");
      if (thread !== next) {
        if (await collect()) return;
        state.thread = thread = next;
        save(state);
      }
      if (live()) await collect();
      for (const [id, { owner, expires, askId, retryAt }] of Object.entries(state.waiting)) {
        if (expires && expires <= now()) {
          delete state.waiting[id];
          save(state);
          continue;
        }
        if (requireAccept) {
          // 已讀代表 Thread 拿到了，不論通知回報如何；先建立路由讓回覆送得出去。
          const copy = getMessage(store.db, id);
          if (copy?.read_at && copy.to_session === owner && copy.from_session === peer) {
            state.routes[id] = { thread: owner, askId, expires, acked: false };
            delete state.waiting[id];
            save(state);
            continue;
          }
          if (retryAt > now()) continue;
        }
        if (!live(owner)) continue;
        state.wakes = (state.wakes || []).filter(t => t > now() - 60000);
        if (state.wakes.length >= 3) return;
        let m;
        try {
          m = await hub.fetchMessage(id);
        } catch (error) {
          if (error.code !== -32004) throw error;
          noteMissing(id, state.waiting[id]);
          continue;
        }
        if (m?.message_id !== id || m.from_name !== sender || m.to_name !== address ||
            m.room !== "global" || m.hop_count >= m.max_hops) throw Error("Invalid gateway target");
        if (!live(owner)) continue;
        if (requireAccept) state.waiting[id].askId = m.ask_id;
        state.wakes.push(now());
        save(state);
        const [result] = await deliver({ store, registry, thread: owner, message: m });
        const stored = getMessage(store.db, id);
        if (!result.ok || stored?.message_id !== id || stored.to_session !== owner || stored.from_session !== peer)
          throw Error("Session dispatch failed");
        // 沒有 Hook／收件匣兜底的收件端，queue 未接受就留在待投遞清單，受每分鐘上限重送。
        if (requireAccept && !stored.read_at && stored.delivery_status !== "accepted_by_transport") {
          const entry = state.waiting[id];
          entry.attempts = (entry.attempts || 0) + 1;
          entry.retryAt = now() + Math.min(60000 * 2 ** (entry.attempts - 1), 3600000);
          // 移到尾端，持續失敗的項目不占住之後的信。
          delete state.waiting[id];
          state.waiting[id] = entry;
          save(state);
          console.warn("notify not accepted, will retry", id, stored.receipt_detail);
          continue;
        }
        state.routes[id] = { thread: owner, askId: m.ask_id, expires: m.expires_at, acked: false };
        delete state.waiting[id];
        save(state);
      }
    } finally { polling = false; }
  }
  return { poll, heartbeat };
}
