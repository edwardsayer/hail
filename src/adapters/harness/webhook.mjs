import { HailError } from "../../errors.mjs";
import { getSession, unregisterSession, upsertSession } from "../../store.mjs";
import {
  DEFAULT_WEBHOOK_TIMEOUT_MS,
  getWebhook,
  resolveWebhookAuth,
} from "../webhook/config.mjs";
import { buildOutboundWebhookHeaders, redactWebhookText } from "../webhook/signature.mjs";

/**
 * 出站 `webhook` Harness Adapter。
 *
 * Webhook Bot 是「靜態／半靜態雲端節點」：設定存於 `~/.hail/webhooks.json`，
 * 於本機 SQLite 以 `session_id = webhook:<alias>`、`harness = webhook` 註冊成一列
 * 可定址 session（`hail webhook add` 同步寫入），因此 `hail send <alias>` /
 * `hail ask <alias>` 走與其他 Harness 完全相同的 Router 路徑。
 *
 * `deliver()` 語意（與 Hybrid Local Gateway 模型對齊，本機不需常駐 Daemon）：
 *   - HTTP 2xx            → `accepted_by_transport`（僅代表傳輸層已收件，不是 agent 已讀）
 *   - 非 2xx／網路錯誤／逾時 → `failed`（receipt_detail 保留 `[http_500] ... (retryable=true)` 等重試資訊）
 *   - 缺設定／缺密鑰 env    → `failed`（訊息只提 env 變數名稱，永不輸出密鑰值）
 */

export const WEBHOOK_HARNESS_ID = "webhook";
export const WEBHOOK_SESSION_PREFIX = "webhook:";

export function webhookSessionId(alias) {
  return `${WEBHOOK_SESSION_PREFIX}${alias}`;
}

export function webhookAliasFromSession(targetSession) {
  const sessionId = String(targetSession?.session_id || "");
  if (sessionId.startsWith(WEBHOOK_SESSION_PREFIX)) return sessionId.slice(WEBHOOK_SESSION_PREFIX.length);
  return String(targetSession?.name || sessionId);
}

/** 只保留 origin + pathname，避免把 endpoint query（可能夾帶 token）寫進 detail／log。 */
export function safeEndpointLabel(endpointUrl) {
  try {
    const url = new URL(String(endpointUrl));
    return `${url.origin}${url.pathname}`;
  } catch {
    return "(invalid-url)";
  }
}

export function buildWebhookPayload(msg, { alias, node, envelope } = {}) {
  return {
    hail_version: 1,
    webhook: alias,
    message_id: msg.message_id,
    ask_id: msg.ask_id || null,
    reply_to_id: msg.reply_to_id || null,
    from: { name: msg.from_name || "", session_id: msg.from_session || "" },
    to: alias,
    room: msg.room || "global",
    text: msg.text,
    attachments: Array.isArray(msg.attachments) ? msg.attachments : [],
    expects_reply: Boolean(msg.expects_reply),
    hop_count: msg.hop_count ?? 1,
    max_hops: msg.max_hops ?? 5,
    envelope_mode: msg.envelope_mode || "inline",
    envelope: envelope || "",
    callback_url: node?.callback_url || null,
    created_at: msg.created_at ?? Date.now(),
  };
}

export async function deliverWebhookMessage(
  targetSession,
  envelope,
  msg,
  { homeDir, env = process.env, fetchImpl = globalThis.fetch, timeoutMs } = {}
) {
  const alias = webhookAliasFromSession(targetSession);
  const node = getWebhook(alias, homeDir);
  if (!node) {
    return {
      status: "failed",
      detail: `[webhook_not_configured] webhook node ${alias} has no webhooks.json entry (retryable=false)`,
    };
  }
  const auth = resolveWebhookAuth(node, env);
  if (!auth.ok) {
    return {
      status: "failed",
      detail: `[secret_missing] ${auth.reason} (retryable=true once the env var is set)`,
    };
  }

  const payload = buildWebhookPayload(msg, { alias, node, envelope });
  const body = JSON.stringify(payload);
  const timestamp = Date.now();
  const effectiveTimeoutMs =
    Number(timeoutMs) > 0 ? Number(timeoutMs) : Number(node.timeout_ms) || DEFAULT_WEBHOOK_TIMEOUT_MS;
  const headers = buildOutboundWebhookHeaders({
    alias,
    messageId: msg.message_id,
    askId: msg.ask_id || null,
    secret: auth.type === "hmac" ? auth.secret : "",
    body,
    timestamp,
  });
  if (auth.type === "header") headers[auth.headerName] = auth.headerValue;

  const endpoint = safeEndpointLabel(node.endpoint_url);
  const secrets = [];
  if (auth.type === "hmac") secrets.push(auth.secret);
  if (auth.type === "header") secrets.push(auth.headerValue);

  let res;
  try {
    res = await fetchImpl(node.endpoint_url, {
      method: "POST",
      headers,
      body,
      // 不跟隨轉址：避免簽章標頭被帶往未設定的主機。
      redirect: "manual",
      signal: AbortSignal.timeout(effectiveTimeoutMs),
    });
  } catch (error) {
    const name = String(error?.name || "");
    const code = name === "TimeoutError" || name === "AbortError" ? "timeout" : "network_error";
    const message = redactWebhookText(String(error?.message || name || "fetch failed"), secrets).slice(0, 200);
    return {
      status: "failed",
      detail: `[${code}] webhook POST to ${endpoint} failed after ${effectiveTimeoutMs}ms: ${message} (retryable=true)`,
    };
  }
  // 釋放回應 body 讓 socket 可回收。
  try {
    await res.arrayBuffer();
  } catch {
    // ignore body read failure; status is what matters
  }

  if (res.ok) {
    return {
      status: "accepted_by_transport",
      detail: `webhook POST ${res.status} accepted by ${endpoint}`,
    };
  }
  const retryable = res.status === 429 || res.status >= 500;
  return {
    status: "failed",
    detail: `[http_${res.status}] webhook POST to ${endpoint} returned ${res.status} (retryable=${retryable})`,
  };
}

/**
 * 將 webhook 節點註冊為可定址 session（`webhook:<alias>`）。
 * 若 alias 已被其他（非 webhook）session 佔用則拒絕，避免 `hail send <alias>` 誤投。
 */
export function registerWebhookNode(store, alias, node) {
  const sessionId = webhookSessionId(alias);
  const existing = getSession(store.db, alias);
  if (existing && existing.session_id !== sessionId) {
    throw new HailError(
      `Alias "${alias}" is already used by session ${existing.session_id}; choose a different webhook alias.`,
      { code: "alias_conflict", retryable: false }
    );
  }
  return upsertSession(store.db, {
    session_id: sessionId,
    name: alias,
    name_base: alias,
    harness: WEBHOOK_HARNESS_ID,
    cwd: WEBHOOK_HARNESS_ID,
    room: node.room || "global",
    status: "idle",
    detail: `webhook ${safeEndpointLabel(node.endpoint_url)}`,
    pid: 0,
    capabilities: ["http-webhook", "queue-while-busy"],
    id_source: "config:webhooks.json",
    name_is_default: 1,
  });
}

export function unregisterWebhookNode(store, alias) {
  return unregisterSession(store.db, webhookSessionId(alias));
}

export const webhookAdapter = {
  id: WEBHOOK_HARNESS_ID,
  capabilities: ["http-webhook", "queue-while-busy"],
  detect() {
    // Webhook Bot 是設定檔註冊的外部節點，不是本機執行的 Harness；不參與環境 marker 偵測。
    return { matched: false };
  },
  async deliver(targetSession, envelope, msg, options = {}) {
    return deliverWebhookMessage(targetSession, envelope, msg, options);
  },
};
