import fs from "node:fs";
import path from "node:path";
import { consumeWebhookCallbackSlot, getMessage, openStore, resolveHomeDir } from "../store.mjs";
import { dispatchMessage } from "../router.mjs";
import { createHubEventsClient } from "./events-client.mjs";
import {
  addWebhook,
  buildWebhookAuth,
  publicWebhookView,
} from "../adapters/webhook/config.mjs";
import { registerWebhookNode } from "../adapters/harness/webhook.mjs";

/**
 * Muse Bot 介接（外層低頻輪詢／Webhook 雙模橋接）。
 *
 * Muse 模式：外層輕量排程每分鐘（或更低頻）只做「零推論」的 inbox 檢查：
 *   - 走 `io.modelcontextprotocol/events/list`（唯讀：不改 relayed_at／fetched_at／room_ack_at）。
 *   - `has_new === false` 時不取件、不呼叫喚醒 callback（零 LLM token）。
 *   - 有新訊息才 `check → pull`：逐一 `room_fetch(message_id)` 取原文、`room_ack(message_id)`
 *     推進回條，再觸發喚醒；cursor 原子落盤 `~/.hail/cloudbots/muse-<alias>.json`。
 *   - 喚醒受限流保護（重用 SQLite 滑動窗 limiter，bucket `muse:<alias>`）：超限時不取件、
 *     不推進 cursor、不 ack（回 `rate_limited` + `retry_after_ms`），避免高頻互敲燒 token。
 *
 * Webhook 模式（推送）：以 `registerMuseWebhook()` 將 Muse 註冊進既有 `webhook` Harness Adapter
 * （`~/.hail/webhooks.json` + `webhook:<alias>` session）；不需輪詢即可由 webhook adapter 喚醒。
 */

export const DEFAULT_MUSE_MAX_WAKES = 5;
export const DEFAULT_MUSE_WAKE_WINDOW_MS = 60_000;

export function getMuseStatePath(alias, explicitHome) {
  const safe = String(alias || "muse").replace(/[^A-Za-z0-9._-]+/g, "_") || "muse";
  return path.join(resolveHomeDir(explicitHome), "cloudbots", `muse-${safe}.json`);
}

export function readMuseState(alias, { explicitHome, statePath } = {}) {
  const file = statePath || getMuseStatePath(alias, explicitHome);
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return {
      alias: parsed?.alias || alias,
      cursor: parsed?.cursor === undefined || parsed?.cursor === null ? "" : String(parsed.cursor),
      updated_at: parsed?.updated_at ?? null,
    };
  } catch {
    return { alias, cursor: "", updated_at: null };
  }
}

export function writeMuseState(alias, state, { explicitHome, statePath } = {}) {
  const file = statePath || getMuseStatePath(alias, explicitHome);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const payload = {
    alias: state.alias || alias,
    cursor: state.cursor === undefined || state.cursor === null ? "" : String(state.cursor),
    updated_at: Date.now(),
  };
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
  fs.renameSync(tmp, file);
  return payload;
}

/**
 * 零推論 inbox 檢查：只讀 `events/list`（metadata，不含正文，不改 Hub 回條狀態）。
 * `has_new === false` 時呼叫端不應啟動 LLM。
 */
export async function peekMuseInbox({
  url,
  token = "",
  alias = "muse-bot",
  cursor = "",
  limit = 50,
  fetchImpl = globalThis.fetch,
  timeoutMs = 10000,
  client = null,
} = {}) {
  const hubClient =
    client ||
    createHubEventsClient({
      url,
      token,
      to: alias,
      cursor,
      from: alias,
      fromSession: `muse:${alias}`,
      fromMachine: "muse",
      profile: "muse",
      fetchImpl,
      timeoutMs,
    });
  const listed = await hubClient.list({ limit, to: alias, cursor });
  const items = Array.isArray(listed?.items) ? listed.items : [];
  return {
    has_new: items.length > 0,
    count: items.length,
    cursor: listed?.cursor !== undefined && listed?.cursor !== null ? String(listed.cursor) : String(cursor || ""),
    has_more: Boolean(listed?.hasMore),
    items,
  };
}

/** 有新訊息才呼叫：逐一 room_fetch 取原文、room_ack 推進回條。 */
export async function pullMuseInbox({
  url,
  token = "",
  alias = "muse-bot",
  cursor = "",
  limit = 50,
  ack = true,
  fetchImpl = globalThis.fetch,
  timeoutMs = 10000,
  client = null,
} = {}) {
  const hubClient =
    client ||
    createHubEventsClient({
      url,
      token,
      to: alias,
      cursor,
      from: alias,
      fromSession: `muse:${alias}`,
      fromMachine: "muse",
      profile: "muse",
      fetchImpl,
      timeoutMs,
    });
  const listed = await hubClient.list({ limit, to: alias, cursor });
  const items = Array.isArray(listed?.items) ? listed.items : [];
  const messages = [];
  for (const item of items) {
    const fetched = await hubClient.fetchMessage(item.message_id);
    if (ack) await hubClient.ackMessage(item.message_id);
    messages.push(fetched ?? item);
  }
  return {
    cursor: listed?.cursor !== undefined && listed?.cursor !== null ? String(listed.cursor) : String(cursor || ""),
    has_more: Boolean(listed?.hasMore),
    count: messages.length,
    messages,
  };
}

export function createMuseBridge({
  url,
  token = "",
  alias = "muse-bot",
  hub = "hail-hub",
  cursor = "",
  explicitHome,
  statePath = null,
  fetchImpl = globalThis.fetch,
  timeoutMs = 10000,
  persist = true,
} = {}) {
  const initial = cursor || readMuseState(alias, { explicitHome, statePath }).cursor || "";
  const client = createHubEventsClient({
    url,
    token,
    to: alias,
    cursor: initial,
    from: alias,
    fromSession: `muse:${alias}`,
    fromMachine: "muse",
    profile: "muse",
    fetchImpl,
    timeoutMs,
  });
  let currentCursor = initial;
  const persistState = () => {
    if (!persist) return null;
    const next = { alias, cursor: currentCursor };
    try {
      writeMuseState(alias, next, { explicitHome, statePath });
    } catch {
      // 狀態落盤失敗不阻斷輪詢（下輪仍以記憶體 cursor 運作）
    }
    return next;
  };
  const setCursor = (next) => {
    currentCursor = String(next ?? "");
    client.setCursor(currentCursor);
    persistState();
    return currentCursor;
  };

  const bridge = {
    alias,
    hub,
    url,
    client,
    get cursor() {
      return currentCursor;
    },
    setCursor,
    async check({ limit = 50 } = {}) {
      const peek = await peekMuseInbox({ client, alias, cursor: currentCursor, limit });
      return peek;
    },
    async pull({ limit = 50, ack = true } = {}) {
      const pulled = await pullMuseInbox({ client, alias, cursor: currentCursor, limit, ack });
      if (pulled.count > 0) setCursor(pulled.cursor);
      else if (pulled.cursor && pulled.cursor !== currentCursor) setCursor(pulled.cursor);
      return pulled;
    },
    /**
     * 一輪外層輪詢。`onWake(messages, meta)` 只在有新訊息且未超限流時呼叫。
     * store 提供時以 SQLite 滑動窗限流（bucket `muse:<alias>`）；超限不取件、不推進 cursor。
     */
    async pollOnce({
      limit = 50,
      ack = true,
      store = null,
      onWake = null,
      maxWakes = DEFAULT_MUSE_MAX_WAKES,
      windowMs = DEFAULT_MUSE_WAKE_WINDOW_MS,
      now = () => Date.now(),
      rateBucket = null,
    } = {}) {
      const peek = await bridge.check({ limit });
      if (!peek.has_new) {
        return {
          has_new: false,
          count: 0,
          woke: false,
          rate_limited: false,
          cursor: currentCursor,
        };
      }
      if (store?.db) {
        const slot = consumeWebhookCallbackSlot(store.db, rateBucket || `muse:${alias}`, {
          now: now(),
          windowMs,
          maxRequests: maxWakes,
        });
        if (!slot.allowed) {
          return {
            has_new: true,
            count: peek.count,
            woke: false,
            rate_limited: true,
            retry_after_ms: slot.retryAfterMs,
            cursor: currentCursor,
          };
        }
      }
      const pulled = await bridge.pull({ limit, ack });
      if (typeof onWake === "function") {
        await onWake(pulled.messages, { alias, hub, cursor: pulled.cursor, count: pulled.count });
      }
      return {
        has_new: true,
        count: pulled.count,
        woke: true,
        rate_limited: false,
        cursor: pulled.cursor,
        messages: pulled.messages,
      };
    },
    async reply(message, text, { expectsReply = false, hopCount = null, maxHops = null, room = null } = {}) {
      return client.send({
        to: message?.from_name || null,
        text,
        expects_reply: expectsReply,
        reply_to_id: message?.message_id ?? null,
        ask_id: message?.ask_id ?? null,
        hop_count: hopCount,
        max_hops: maxHops,
        room: room || message?.room || "global",
        from: alias,
        fromSession: `muse:${alias}`,
        fromMachine: "muse",
      });
    },
  };
  return bridge;
}

/**
 * 把 Muse 取回的 Hub 訊息寫入本地 store 並喚醒本地目標（Pointer Envelope + DIFC taint + 冪等 messageId）。
 * 供「Muse ↔ 本機 Agent」閉環與本機側測試使用。
 */
export async function bridgeMuseMessagesToLocal({
  store,
  registry,
  hub = "hail-hub",
  alias = "muse-bot",
  messages = [],
  senderClearance = [],
  to,
  room = "global",
  maxHops = 5,
} = {}) {
  if (!to) throw new Error("bridgeMuseMessagesToLocal requires target 'to'");
  const results = [];
  for (const msg of messages) {
    if (!msg?.message_id) continue;
    const exists = getMessage(store.db, msg.message_id);
    if (exists) {
      results.push({ ok: true, duplicate: true, message_id: msg.message_id, woke: false });
      continue;
    }
    const fromName = msg.from_name?.includes("/") ? msg.from_name : `${hub}/${msg.from_name || alias}`;
    const sender = {
      session_id: msg.from_session || fromName,
      name: fromName,
      harness: "remote",
      cwd: String(hub),
      capabilities: ["remote"],
      ...(senderClearance.length ? { sensitivity_labels: senderClearance } : {}),
      taint_labels: [`external:mcp:${hub}`],
    };
    const res = await dispatchMessage(store, registry, sender, {
      to,
      text: msg.text ?? "",
      expectsReply: Boolean(msg.expects_reply),
      askId: msg.ask_id ?? null,
      replyToId: msg.reply_to_id ?? null,
      hopCount: Number(msg.hop_count) > 0 ? Number(msg.hop_count) : 1,
      maxHops: Number(msg.max_hops) > 0 ? Number(msg.max_hops) : maxHops,
      room: msg.room || room,
      messageId: msg.message_id,
      deliveryMode: "pointer",
      allowIfcOverride: true,
      queuedAtRelay: msg.queued_at_relay ?? null,
      relayedAt: msg.relayed_at ?? null,
    });
    results.push({ ...res, message_id: msg.message_id, woke: Boolean(res?.ok && !res?.duplicate) });
  }
  return results;
}

/**
 * Webhook 模式橋接：把 Muse 註冊為既有 webhook Harness Adapter 節點（alias + endpoint + HMAC/header auth）。
 * 憑證一律以 env 變數名稱儲存（不落明文）。
 */
export function registerMuseWebhook({
  alias = "muse-bot",
  endpointUrl,
  callbackUrl = "",
  room = "global",
  expectsReply = true,
  timeoutMs,
  hmacSecretEnv = "",
  tokenEnv = "",
  headerName = "",
  headerPrefix = "",
  noAuth = false,
  explicitHome,
} = {}) {
  const auth = buildWebhookAuth({ hmacSecretEnv, tokenEnv, headerName, headerPrefix, noAuth });
  const node = addWebhook({
    alias,
    endpointUrl,
    callbackUrl,
    room,
    expectsReply,
    timeoutMs,
    auth,
    explicitHome,
  });
  const store = openStore(explicitHome);
  let session;
  try {
    session = registerWebhookNode(store, node.alias, node);
  } finally {
    store.close();
  }
  return {
    mode: "webhook",
    alias: node.alias,
    session_id: session.session_id,
    webhook: publicWebhookView(node),
  };
}
