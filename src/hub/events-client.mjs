import crypto from "node:crypto";

/**
 * Remote MCP `2026-07-28` Events client（參考實作，供 OpenAI Dot 等雲端代理對接 `hail-hub`）。
 *
 * Dot/雲端代理只透過 HTTP JSON-RPC `POST /mcp` 與 Hub 互動：
 *   - `tools/call`：`room_fetch` / `room_ack` / `room_send`
 *   - `io.modelcontextprotocol/events`（SEP-3415）：`subscribe` / `poll` / `stream` / `unsubscribe`
 *
 * 契約要點（與 `dev/specs/cloudbots.dot.md` 同步）：
 *   - 門鈴（Pointer Envelope）只帶 `message_id` / `ask_id` / `hop_count` / `max_hops` 等 metadata，
 *     不含正文；代理收到門鈴後必須先 `room_fetch(message_id)` 取原文，處理後 `room_ack(message_id)`。
 *   - `poll` 以 cursor 遞進；重連補收不重不漏（cursor 停在已處理的最後一則）。
 *   - auth 以環境變數注入 Bearer token（`Authorization: Bearer <token>` 或 `x-hail-token`），
 *     不把密鑰寫入 repo 或 log。
 */

export const DOT_MCP_PROTOCOL_VERSION = "2026-07-28";

export function resolveHubAuthHeaders(token = "") {
  return token ? { authorization: `Bearer ${token}` } : {};
}

export function sanitizePointerToken(value) {
  return String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[\[\]<>"]/g, "")
    .trim();
}

/** 門鈴信封：不含正文，只給 Fetch-by-ID 所需的 metadata。 */
export function formatHubPointerBell(message = {}) {
  const from = sanitizePointerToken(message.from_name || message.from || "hub");
  const id = sanitizePointerToken(message.message_id);
  const ask = message.ask_id ? ` ask=${sanitizePointerToken(message.ask_id)}` : "";
  const hop = `${Number(message.hop_count) > 0 ? Number(message.hop_count) : 1}/${Number(message.max_hops) > 0 ? Number(message.max_hops) : 5}`;
  const replyHint = message.expects_reply
    ? ` — run: room_fetch(${id}) then room_ack(${id}) and reply via room_send(reply_to_id=${id}${message.ask_id ? `, ask_id=${sanitizePointerToken(message.ask_id)}` : ""})`
    : ` — run: room_fetch(${id}) then room_ack(${id})`;
  return {
    bell: `[hail-hub] from=${from} id=${id}${ask} expects_reply=${Boolean(message.expects_reply)} hop=${hop}${replyHint}`,
    message_id: id,
    ask_id: message.ask_id ?? null,
    reply_to_id: message.reply_to_id ?? null,
    expects_reply: Boolean(message.expects_reply),
    hop_count: Number(message.hop_count) > 0 ? Number(message.hop_count) : 1,
    max_hops: Number(message.max_hops) > 0 ? Number(message.max_hops) : 5,
  };
}

export function createHubEventsClient({
  url,
  token = "",
  to = "",
  cursor = "",
  from = "dot",
  fromSession = "",
  fromMachine = "openai-dot",
  room = "global",
  fetchImpl = globalThis.fetch,
  timeoutMs = 10000,
  headers = {},
  profile = "dot",
} = {}) {
  const baseUrl = String(url || "").replace(/\/+$/, "");
  if (!baseUrl) throw new Error("createHubEventsClient requires url");
  let rpcId = 1;
  // checkpointCursor：最後已成功處理（可安全重播起點）的 cursor；readCursor：raw poll 的頁面續傳 cursor。
  let checkpointCursor = String(cursor || "");
  let readCursor = String(cursor || "");
  let subscriptionId = "";
  const authHeaders = resolveHubAuthHeaders(token);

  async function call(method, params = {}) {
    const id = rpcId++;
    const res = await fetchImpl(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeaders, ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new HubEventsError(`hub HTTP ${res.status}`, { status: res.status, detail: detail.slice(0, 200) });
    }
    const json = await res.json();
    if (json?.error) {
      throw new HubEventsError(json.error.message || "hub rpc error", {
        code: json.error.code,
        data: json.error.data,
      });
    }
    return json.result;
  }

  async function toolCall(name, args = {}) {
    const result = await call("tools/call", { name, arguments: args });
    return result?.structuredContent ?? result;
  }

  const client = {
    url: baseUrl,
    to,
    profile,
    get cursor() {
      return checkpointCursor;
    },
    get readCursor() {
      return readCursor;
    },
    setCursor(next) {
      const value = String(next ?? "");
      checkpointCursor = value;
      readCursor = value;
      return checkpointCursor;
    },
    get subscriptionId() {
      return subscriptionId;
    },
    call,
    async initialize() {
      return call("initialize", {});
    },
    async toolsList() {
      return call("tools/list", {});
    },
    async subscribe({ to: subTo = to, cursor: subCursor = checkpointCursor } = {}) {
      const sub = await call("io.modelcontextprotocol/events/subscribe", { to: subTo, cursor: subCursor });
      if (sub?.subscription_id) subscriptionId = sub.subscription_id;
      return sub;
    },
    async unsubscribe(id = subscriptionId) {
      const res = await call("io.modelcontextprotocol/events/unsubscribe", { subscription_id: id });
      if (id === subscriptionId) subscriptionId = "";
      return res;
    },
    /**
     * 低階 raw poll（不自動提交 checkpoint）：以 readCursor 逐頁續傳，回傳頁面結果。
     * 呼叫端若要「處理完成才推進」，請用 `receiveOnce` 或自行以事件 cursor 更新 checkpoint。
     */
    async poll({ limit = 50, to: pollTo = to, cursor: pollCursor, subscriptionId: subId = "" } = {}) {
      const params = { limit };
      if (subId || subscriptionId) params.subscription_id = subId || subscriptionId;
      else if (pollTo) params.to = pollTo;
      const useCursor = pollCursor !== undefined && pollCursor !== null ? String(pollCursor) : readCursor;
      if (useCursor !== "") params.cursor = useCursor;
      const res = await call("io.modelcontextprotocol/events/poll", params);
      if (res?.cursor !== undefined && res.cursor !== null && String(res.cursor) !== "") {
        readCursor = String(res.cursor);
      }
      return res;
    },
    async list({ limit = 50, to: listTo = to, cursor: listCursor = checkpointCursor } = {}) {
      const params = { limit };
      if (listTo) params.to = listTo;
      if (listCursor) params.cursor = String(listCursor);
      return call("io.modelcontextprotocol/events/list", params);
    },
    async fetchMessage(messageId) {
      const res = await toolCall("room_fetch", { message_id: messageId });
      return res?.message ?? null;
    },
    async ackMessage(messageId) {
      return toolCall("room_ack", { message_id: messageId });
    },
    async send(args = {}) {
      const payload = {
        to: args.to,
        text: args.text,
        from: args.from ?? from,
        from_session: args.from_session ?? args.fromSession ?? fromSession,
        from_machine: args.from_machine ?? args.fromMachine ?? fromMachine,
        expects_reply: Boolean(args.expects_reply ?? args.expectsReply),
        ask_id: args.ask_id ?? args.askId ?? null,
        reply_to_id: args.reply_to_id ?? args.replyToId ?? null,
        room: args.room || room,
        hop_count: args.hop_count ?? args.hopCount ?? null,
        max_hops: args.max_hops ?? args.maxHops ?? null,
        message_id: args.message_id ?? args.messageId,
        attachments: args.attachments || [],
      };
      return toolCall("room_send", payload);
    },
    /**
     * 收到門鈴 → `room_fetch(message_id)` 取原文 → `room_ack(message_id)`。
     * `onBell` 可回傳 `false`/`"skip"` 跳過 fetch/ack（明確略過，仍提交該事件 checkpoint）。
     * 逐筆事件成功處理後才提交 checkpoint；fetch/ack/handler 抛錯時 checkpoint 不前進，重試可重播。
     */
    async receiveOnce({ limit = 50, onBell = null, autoFetch = true, autoAck = true } = {}) {
      const params = { limit };
      if (subscriptionId) params.subscription_id = subscriptionId;
      else if (to) params.to = to;
      if (checkpointCursor !== "") params.cursor = checkpointCursor;
      const polled = await call("io.modelcontextprotocol/events/poll", params);
      const commitCheckpoint = (next) => {
        if (!next) return;
        checkpointCursor = String(next);
        readCursor = checkpointCursor;
      };
      const deliveries = [];
      for (const evt of polled?.events || []) {
        if (evt?.event !== "message" || !evt.message) continue;
        const bell = formatHubPointerBell(evt.message);
        let proceed = true;
        if (typeof onBell === "function") {
          const decision = await onBell({ bell, event: evt });
          if (decision === false || decision === "skip") proceed = false;
        }
        if (!proceed) {
          commitCheckpoint(evt.cursor);
          deliveries.push({ cursor: evt.cursor, pointer: bell, fetched: null, acked: false, skipped: true });
          continue;
        }
        const fetched = autoFetch ? await client.fetchMessage(evt.message.message_id) : evt.message;
        const acked = autoAck ? await client.ackMessage(evt.message.message_id) : null;
        commitCheckpoint(evt.cursor);
        deliveries.push({
          cursor: evt.cursor,
          pointer: bell,
          fetched,
          acknowledged: acked,
          acked: Boolean(autoAck),
        });
      }
      return { cursor: checkpointCursor, hasMore: Boolean(polled?.hasMore), deliveries };
    },
    /**
     * 長等待 NDJSON stream（`io.modelcontextprotocol/events/stream`）。
     * 每次收到一個 JSON 物件即呼叫 `onEvent(evt)`；收到 abort 或連線結束時 resolve。
     */
    async openStream({ onEvent, signal, params = {} } = {}) {
      const body = {
        jsonrpc: "2.0",
        id: rpcId++,
        method: "io.modelcontextprotocol/events/stream",
        params: { to, cursor: checkpointCursor, ...params },
      };
      const res = await fetchImpl(`${baseUrl}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders, ...headers },
        body: JSON.stringify(body),
        signal,
      });
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        throw new HubEventsError(`hub stream HTTP ${res.status}`, { status: res.status, detail: detail.slice(0, 200) });
      }
      const reader = res.body?.getReader?.();
      if (!reader) return;
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          let evt;
          try {
            evt = JSON.parse(line);
          } catch {
            continue;
          }
          if (typeof onEvent === "function") await onEvent(evt);
          // 事件成功處理後才提交 checkpoint（handler 抛錯時不前進，可重連重播）
          if (evt?.event === "message" && evt.cursor) {
            checkpointCursor = String(evt.cursor);
            readCursor = checkpointCursor;
          }
        }
      }
    },
  };

  return client;
}

export class HubEventsError extends Error {
  constructor(message, { code = 0, status = 0, data = undefined, detail = "" } = {}) {
    super(message);
    this.name = "HubEventsError";
    this.code = code;
    this.status = status;
    this.data = data;
    this.detail = detail;
  }
}

/** 僅供測試／模擬用：產生穩定參照 id（不作為安全用途）。 */
export function nextPointerNonce() {
  return crypto.randomUUID();
}
