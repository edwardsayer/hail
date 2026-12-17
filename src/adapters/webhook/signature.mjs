import crypto from "node:crypto";

/**
 * Webhook 簽章契約（出站 `webhook` Harness Adapter 與入站 callback 驗簽共用單一實作）。
 *
 * Headers（皆為小寫，Node fetch / http 標頭不分大小寫）：
 *   x-hail-webhook    : webhook 節點別名（入站時用來選定驗簽密鑰）
 *   x-hail-timestamp  : 簽章時間（Unix 毫秒）
 *   x-hail-signature  : `sha256=<hex>`，其中 hex = HMAC-SHA256(secret, `${timestamp}.${rawBody}`)
 *   x-hail-message-id : 送出端 message_id（僅供追蹤，不作為驗簽輸入）
 *   x-hail-ask-id     : 送出端 ask_id（送出 ask 時存在）
 *
 * 簽章輸入採 `${timestamp}.${rawBody}`（Stripe 風格），時間戳納入簽章可防止重放；
 * 驗簽端以 toleranceMs 限制可接受的時間偏移（預設 5 分鐘）。
 */

export const WEBHOOK_ALIAS_HEADER = "x-hail-webhook";
export const WEBHOOK_TIMESTAMP_HEADER = "x-hail-timestamp";
export const WEBHOOK_SIGNATURE_HEADER = "x-hail-signature";
export const WEBHOOK_MESSAGE_ID_HEADER = "x-hail-message-id";
export const WEBHOOK_ASK_ID_HEADER = "x-hail-ask-id";

export const DEFAULT_SIGNATURE_TOLERANCE_MS = 5 * 60 * 1000;

export function computeWebhookSignature(secret, timestamp, body) {
  const normalizedBody = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ""), "utf8");
  return crypto
    .createHmac("sha256", String(secret))
    .update(`${timestamp}.`)
    .update(normalizedBody)
    .digest("hex");
}

export function formatWebhookSignature(hex) {
  return `sha256=${hex}`;
}

export function verifyWebhookSignature({
  secret,
  timestamp,
  body,
  signature,
  now = Date.now(),
  toleranceMs = DEFAULT_SIGNATURE_TOLERANCE_MS,
} = {}) {
  if (!secret) return { ok: false, reason: "missing_secret" };
  if (!signature) return { ok: false, reason: "missing_signature" };
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || ts <= 0) return { ok: false, reason: "missing_timestamp" };
  if (Math.abs(now - ts) > toleranceMs) return { ok: false, reason: "timestamp_out_of_tolerance" };
  const provided = String(signature).trim().replace(/^sha256=/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(provided)) return { ok: false, reason: "malformed_signature" };
  const expected = computeWebhookSignature(secret, timestamp, body);
  const a = Buffer.from(provided, "hex");
  const b = Buffer.from(expected, "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: "signature_mismatch" };
  }
  return { ok: true, reason: "ok" };
}

export function buildOutboundWebhookHeaders({
  alias,
  messageId,
  askId = null,
  secret = "",
  body,
  timestamp = Date.now(),
} = {}) {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "user-agent": "hail-webhook/1",
    [WEBHOOK_ALIAS_HEADER]: String(alias || ""),
    [WEBHOOK_TIMESTAMP_HEADER]: String(timestamp),
  };
  if (messageId) headers[WEBHOOK_MESSAGE_ID_HEADER] = String(messageId);
  if (askId) headers[WEBHOOK_ASK_ID_HEADER] = String(askId);
  if (secret) {
    headers[WEBHOOK_SIGNATURE_HEADER] = formatWebhookSignature(
      computeWebhookSignature(secret, timestamp, body)
    );
  }
  return headers;
}

/**
 * 遮罩任何可能誤入錯誤訊息／log 的密鑰字面值與 URL query（query 常被濫用來塞 token）。
 */
export function redactWebhookText(text, secrets = []) {
  let out = String(text ?? "");
  for (const secret of secrets) {
    if (secret && String(secret).length >= 3) {
      out = out.split(String(secret)).join("***");
    }
  }
  // 移除 query string（保留 origin + pathname）
  out = out.replace(/(https?:\/\/[^\s?#"']+)\?[^\s"'<>]*/gi, "$1?***");
  return out;
}
