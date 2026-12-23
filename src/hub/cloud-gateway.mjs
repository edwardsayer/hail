import { createHash, randomUUID } from "node:crypto";
import { getHubMessage, insertHubMessage } from "./store.mjs";
import { RpcError } from "./http.mjs";

export function receipt(m) {
  return { id: m.message_id, message_id: m.message_id, from: m.from_name, to: m.to_name,
    ask_id: m.ask_id, expects_reply: m.expects_reply, reply_to_id: m.reply_to_id, created_at: m.created_at, delivery: m.delivery_status,
    fetched_at: m.fetched_at, room_ack_at: m.room_ack_at };
}

// Adapter 驗證收件者與回覆權限。冪等鍵限定於已驗證的發件身分。
export function sendCloudMessage(db, { namespace, sender, to, args }) {
  const expects = args.expects_reply ?? !args.reply_to_id;
  if (args.ask_id && (!expects || !/^[a-zA-Z0-9_-]{1,96}$/.test(args.ask_id))) throw new RpcError(-32602, "Invalid ask ID");
  const key = args.idempotency_key;
  const hex = key && createHash("sha256").update(sender + "\0" + key).digest("hex");
  const mid = key ? [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20,32)].join("-") : randomUUID();
  const ask = expects ? namespace + ":" + (args.ask_id || mid) : null;
  const prior = getHubMessage(db, mid);
  if (!prior && ask && db.prepare("SELECT 1 FROM hub_tasks WHERE ask_id=?").get(ask))
    throw new RpcError(-32009, "Ask ID already used");
  const m = insertHubMessage(db, { from: sender, from_machine: namespace, to,
    message_id: mid, expects_reply: expects, ask_id: ask,
    text: args.text, reply_to_id: args.reply_to_id });
  if (m.duplicate && (m.from_name !== sender || m.to_name !== to || m.text !== args.text ||
      m.ask_id !== ask || m.reply_to_id !== (args.reply_to_id || null)))
    throw new RpcError(-32009, "Idempotency key conflict");
  return { ok: true, duplicate: !!m.duplicate, ...receipt(m), queued_at_relay: m.queued_at_relay, cursor: m.cursor };
}
