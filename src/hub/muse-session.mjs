import { createSessionGateway } from "./session-gateway.mjs";
import { bridgeMuseMessagesToLocal } from "./muse-bridge.mjs";
import { getMessage, getSession, updateDeliveryStatus } from "../store.mjs";
import { formatEnvelope } from "../router.mjs";

// hub 名稱同時決定外部資訊流標籤，回覆只能帶這個標籤送回 inbox。
export function createSessionChannel({ address, sender, inbox, peer, hub, requireAccept = false }) {
  const label = "external:mcp:" + hub;
  return {
    address, sender, inbox, peer, label, requireAccept,
    accepts: target => target.harness === "codex",
    deliver({ store, registry, thread, message }) {
      const stored = requireAccept && getMessage(store.db, message.message_id);
      if (stored) return renotify({ store, registry, thread, stored });
      return bridgeMuseMessagesToLocal({
        store, registry, to: thread, hub, senderClearance: [label],
        messages: [{ ...message, from_session: peer, ask_id: message.message_id,
          expects_reply: message.expects_reply, reply_to_id: null }]
      });
    }
  };
}

// 本機副本已存在而通知未被接受：只重送指標，不重寫信件。正文不在指標內。
async function renotify({ store, registry, thread, stored }) {
  const id = stored.message_id;
  if (!stored.read_at && stored.delivery_status !== "accepted_by_transport") {
    updateDeliveryStatus(store.db, id, "dispatching", { receiptDetail: "retrying codex queue" });
    let res;
    try {
      res = await registry.deliver(getSession(store.db, thread), formatEnvelope(stored, { mode: "pointer" }),
        stored, { homeDir: store.homeDir, envelopeMode: "pointer" });
    } catch (error) {
      res = { status: "queued", detail: error.message };
    }
    const accepted = res.status === "accepted_by_transport";
    updateDeliveryStatus(store.db, id, accepted ? "accepted_by_transport" : "queued",
      { receiptDetail: res.detail, ...(accepted && { acceptedAt: Date.now() }) });
  }
  return [{ ok: true, message_id: id }];
}

const local = createSessionChannel({
  address: "local/codex", sender: "muse/muse", inbox: "muse",
  peer: "external:muse:local", hub: "hail-hub-muse"
});

export function createSessionWorker(options) {
  return createSessionGateway({ channel: local, ...options });
}
