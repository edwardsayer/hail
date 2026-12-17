import http from "node:http";
import { HailError } from "../../errors.mjs";
import { openStore, getMessage, getSession, normalizeLabels } from "../../store.mjs";
import { dispatchMessage } from "../../router.mjs";
import { createHarnessRegistry } from "../harness/registry.mjs";
import { createWorkspaceRegistry } from "../workspace/registry.mjs";
import { webhookSessionId } from "../harness/webhook.mjs";
import { getMachine, parseRemoteTarget } from "../../remote/machines.mjs";
import { getWebhook, resolveWebhookAuth, WEBHOOK_CALLBACK_PATH } from "./config.mjs";
import {
  DEFAULT_SIGNATURE_TOLERANCE_MS,
  WEBHOOK_ALIAS_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
  WEBHOOK_TIMESTAMP_HEADER,
  redactWebhookText,
  verifyWebhookSignature,
} from "./signature.mjs";

/**
 * 入站 Webhook callback 接收端點（可嵌入選配 Local Gateway／loopback HTTP 服務的模組）。
 *
 * Hybrid Local Gateway 模型：本機內部協作不依賴常駐 Daemon；本模組只是可被
 * `hail webhook serve` 或未來的單一 Local Gateway 掛載的 HTTP handler／server，
 * 收到外部 Bot 回呼後一律：
 *   1. 依 `x-hail-webhook`（或路徑尾段別名）選定節點，僅接受 `auth.type = hmac` 節點。
 *   2. 驗 `x-hail-signature` = `sha256=HMAC-SHA256(secret, `${x-hail-timestamp}.${rawBody}`)`，
 *      加上時間戳容忍窗（預設 5 分鐘）防重放。
 *   3. 以 `ask_id` 對帳本地原始訊息：必須存在且確實是發往該 webhook 節點的訊息。
 *   4. 強制 Pointer Envelope（不可信外部來源不回傳原文當門鈴）與 `hop_count` Loop Guard：
 *      hop 由 parent.hop_count + 1 推導（外部聲稱更低一律不採信），max_hops 沿用 parent，
 *      達 max_hops 時 Router 會把 `expects_reply` 強制降為 false。
 *   5. 以 `dispatchMessage()` 寫入本地 SQLite 並喚醒原發訊本機 Agent（走原 Harness 喚醒路徑）。
 */

export const MAX_CALLBACK_BODY_BYTES = 256 * 1024;
export const MAX_CALLBACK_TEXT_LENGTH = 64 * 1024;
export const DEFAULT_CALLBACK_WAKE_WINDOW_MS = 60 * 1000;
export const DEFAULT_CALLBACK_MAX_WAKES = 5;

function callbackError(message, code, details) {
  return new HailError(message, { code, retryable: false, details });
}

export async function ingestWebhookCallback({
  store,
  registry,
  alias,
  payload,
  now = Date.now(),
  wakeWindowMs = DEFAULT_CALLBACK_WAKE_WINDOW_MS,
  maxWakes = DEFAULT_CALLBACK_MAX_WAKES,
} = {}) {
  const name = String(alias || "").trim();
  if (!name) throw callbackError("webhook alias is required.", "invalid_callback");
  const botSessionId = webhookSessionId(name);
  const botSession = getSession(store.db, botSessionId);
  if (!botSession) throw callbackError(`unknown webhook node: ${name}`, "webhook_not_registered");
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw callbackError("callback payload must be a JSON object.", "invalid_callback");
  }
  const text = typeof payload.text === "string" ? payload.text : "";
  if (!text.trim()) throw callbackError("callback payload.text is required.", "invalid_callback");
  if (text.length > MAX_CALLBACK_TEXT_LENGTH) {
    throw callbackError(`callback payload.text exceeds ${MAX_CALLBACK_TEXT_LENGTH} characters.`, "invalid_callback");
  }

  const askRef = String(payload.ask_id || payload.reply_to_id || "").trim();
  if (!askRef) throw callbackError("callback payload requires ask_id (or reply_to_id).", "invalid_callback");
  const parent = getMessage(store.db, askRef);
  if (!parent) throw callbackError(`unknown ask_id: ${askRef}`, "unknown_ask");
  if (parent.to_session !== botSessionId && parent.to_name !== name) {
    throw callbackError(`ask_id ${askRef} is not addressed to webhook node ${name}.`, "ask_target_mismatch");
  }
  const remoteAsker = parseRemoteTarget(parent.from_session);
  if (remoteAsker) {
    const askerSession = getSession(store.db, parent.from_session);
    const isConfiguredRemote = Boolean(getMachine(remoteAsker.machine, store.homeDir));
    const isRemoteSession = askerSession?.harness === "remote" || askerSession?.capabilities?.includes("remote");
    if (isConfiguredRemote || isRemoteSession) {
      throw callbackError(
        "webhook callbacks for remote askers are not supported; callback replies must target a local Hail session.",
        "remote_asker_unsupported"
      );
    }
  }
  if (!parent.expects_reply) {
    throw callbackError(`ask_id ${askRef} does not accept a reply.`, "ask_not_replyable");
  }
  if (parent.replied_at) {
    throw callbackError(`ask_id ${askRef} has already received a callback reply.`, "ask_already_replied");
  }

  // 外部不可信：hop_count 只能往上加，不能低報；max_hops 沿用原始訊息，不允許外部放寬。
  const derivedHop = (parent.hop_count || 1) + 1;
  const claimedHop = Number(payload.hop_count);
  const hopCount = Number.isFinite(claimedHop) && claimedHop > derivedHop ? Math.floor(claimedHop) : derivedHop;
  const maxHops = Number(parent.max_hops) > 0 ? Number(parent.max_hops) : 5;
  const expectsReply = Boolean(payload.expects_reply);

  const externalTaintLabel = `external:webhook:${name}`;
  const botIdentity = {
    session_id: botSessionId,
    name: botSession.name || name,
    name_base: name,
    name_is_default: 1,
    harness: "webhook",
    cwd: "webhook",
    room: parent.room || "global",
    status: "idle",
    capabilities: ["http-webhook", "queue-while-busy"],
    sensitivity_labels: normalizeLabels([...(botSession.sensitivity_labels || []), externalTaintLabel]),
    taint_labels: normalizeLabels([...(botSession.taint_labels || []), externalTaintLabel]),
    id_source: "config:webhooks.json",
  };

  const result = await dispatchMessage(store, registry, botIdentity, {
    to: parent.from_session,
    text,
    expectsReply,
    askId: parent.ask_id || parent.message_id,
    replyToId: parent.message_id,
    hopCount,
    maxHops,
    room: parent.room || "global",
    allowIfcOverride: true,
    atomicReplyToId: parent.message_id,
    callbackRateLimit: {
      targetSession: parent.from_session,
      now,
      windowMs: wakeWindowMs,
      maxRequests: maxWakes,
    },
    // 不可信外部來源一律走 Pointer Envelope 門鈴（原文先落本地 SQLite，由 Agent 自行 hail read）。
    deliveryMode: "pointer",
  });

  return {
    ok: result.ok !== false,
    message_id: result.message_id,
    ask_id: result.ask_id ?? null,
    reply_to_id: parent.message_id,
    to: result.to,
    delivery: result.delivery,
    delivery_detail: result.delivery_detail,
    hop_count: result.hop_count,
    max_hops: result.max_hops,
    expects_reply: result.expects_reply,
    loop_guard_capped: Boolean(result.loop_guard_capped),
    filtered: Boolean(result.filtered),
    reason: result.reason || null,
  };
}

function readRequestBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (!tooLarge) chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) reject(callbackError(`callback body exceeds ${maxBytes} bytes.`, "payload_too_large"));
      else resolve(Buffer.concat(chunks));
    });
    req.on("error", (error) => reject(error));
  });
}

const ERROR_STATUS = {
  invalid_callback: 400,
  invalid_json: 400,
  payload_too_large: 413,
  missing_webhook_alias: 400,
  unknown_webhook: 404,
  webhook_not_registered: 404,
  unknown_ask: 404,
  invalid_signature: 401,
  webhook_callback_requires_hmac_auth: 401,
  webhook_secret_unavailable: 401,
  ask_target_mismatch: 403,
  ask_not_replyable: 409,
  ask_already_replied: 409,
  remote_asker_unsupported: 409,
  callback_filtered: 409,
  wake_rate_limited: 429,
};

function mapErrorStatus(error) {
  const code = error?.code || "";
  return ERROR_STATUS[code] || 500;
}

/**
 * 建立可嵌入的 Node HTTP handler（`(req, res) => Promise<void>`）。
 * 不持有 store 生命週期：呼叫端（`startWebhookCallbackServer` 或 Local Gateway）提供。
 */
export function createWebhookCallbackHandler({
  store,
  registry,
  homeDir,
  env = process.env,
  now = () => Date.now(),
  toleranceMs = DEFAULT_SIGNATURE_TOLERANCE_MS,
  maxBodyBytes = MAX_CALLBACK_BODY_BYTES,
  maxWakes = DEFAULT_CALLBACK_MAX_WAKES,
  wakeWindowMs = DEFAULT_CALLBACK_WAKE_WINDOW_MS,
  callbackPath = WEBHOOK_CALLBACK_PATH,
} = {}) {
  if (!store?.db) throw new Error("createWebhookCallbackHandler requires a store.");
  if (!registry) throw new Error("createWebhookCallbackHandler requires a harness registry.");

  return async function handleWebhookCallback(req, res) {
    const send = (status, body) => {
      if (res.writableEnded) return;
      const text = JSON.stringify(body);
      res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "content-length": Buffer.byteLength(text),
      });
      res.end(text);
    };

    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const routeMatch = url.pathname === callbackPath || url.pathname.startsWith(`${callbackPath}/`);
      if (!routeMatch) return send(404, { ok: false, code: "not_found", error: "not_found" });
      if (req.method !== "POST") {
        res.setHeader("allow", "POST");
        return send(405, { ok: false, code: "method_not_allowed", error: "method_not_allowed" });
      }

      let alias = String(req.headers[WEBHOOK_ALIAS_HEADER] || "").trim();
      if (!alias && url.pathname.startsWith(`${callbackPath}/`)) {
        try {
          alias = decodeURIComponent(url.pathname.slice(callbackPath.length + 1)).trim();
        } catch {
          alias = "";
        }
      }
      const rawBody = await readRequestBody(req, maxBodyBytes);
      if (!alias) {
        return send(400, { ok: false, code: "missing_webhook_alias", error: "missing x-hail-webhook alias" });
      }

      const node = getWebhook(alias, homeDir);
      if (!node) return send(404, { ok: false, code: "unknown_webhook", error: `unknown webhook node: ${alias}` });
      if ((node.auth?.type || "none") !== "hmac") {
        return send(401, {
          ok: false,
          code: "webhook_callback_requires_hmac_auth",
          error: "callback verification requires a webhook node configured with hmac auth",
        });
      }
      const auth = resolveWebhookAuth(node, env);
      if (!auth.ok || !auth.secret) {
        return send(401, {
          ok: false,
          code: "webhook_secret_unavailable",
          error: auth.reason || "webhook hmac secret unavailable",
        });
      }

      const currentNow = now();
      const verdict = verifyWebhookSignature({
        secret: auth.secret,
        timestamp: req.headers[WEBHOOK_TIMESTAMP_HEADER],
        body: rawBody,
        signature: req.headers[WEBHOOK_SIGNATURE_HEADER],
        now: currentNow,
        toleranceMs,
      });
      if (!verdict.ok) {
        return send(401, { ok: false, code: "invalid_signature", reason: verdict.reason });
      }

      let payload;
      try {
        payload = JSON.parse(rawBody.toString("utf8") || "{}");
      } catch {
        return send(400, { ok: false, code: "invalid_json", error: "callback body is not valid JSON" });
      }

      const result = await ingestWebhookCallback({
        store,
        registry,
        alias,
        payload,
        now: currentNow,
        wakeWindowMs,
        maxWakes,
      });
      if (result.filtered || !result.message_id) {
        return send(409, {
          ok: false,
          code: "callback_filtered",
          callback_persisted: false,
          reason: result.reason || "callback_not_persisted",
          error: "callback reply was filtered by local policy and was not persisted",
        });
      }
      const { delivery_detail: _internalDeliveryDetail, ...publicResult } = result;
      return send(200, {
        ...publicResult,
        // HTTP 200 + ok=true means the authenticated callback was persisted; wake_ok reports
        // the separate downstream local Harness delivery result.
        ok: true,
        callback_persisted: true,
        wake_ok: result.ok !== false,
      });
    } catch (error) {
      const code = error?.code || "callback_failed";
      const message = redactWebhookText(error?.message || "callback failed", []).slice(0, 240);
      if (code === "wake_rate_limited" && Number(error?.details?.retry_after_ms) > 0) {
        res.setHeader("retry-after", String(Math.max(1, Math.ceil(error.details.retry_after_ms / 1000))));
      }
      return send(mapErrorStatus(error), {
        ok: false,
        code,
        error: message,
        ...(error?.details ? { details: error.details } : {}),
      });
    }
  };
}

/**
 * 啟動 loopback HTTP callback 服務（預設僅綁 127.0.0.1，零第三方依賴）。
 * 回傳 `{ server, host, port, path, url, close }`；`port: 0` 由 OS 配發（測試用）。
 */
export async function startWebhookCallbackServer({
  home,
  registry,
  host = "127.0.0.1",
  port = 8787,
  callbackPath = WEBHOOK_CALLBACK_PATH,
  env = process.env,
  now,
  toleranceMs,
  maxBodyBytes,
  maxWakes = DEFAULT_CALLBACK_MAX_WAKES,
  wakeWindowMs = DEFAULT_CALLBACK_WAKE_WINDOW_MS,
  store: injectedStore,
} = {}) {
  const store = injectedStore || openStore(home);
  const ownsStore = !injectedStore;
  let effectiveRegistry = registry;
  if (!effectiveRegistry) {
    effectiveRegistry = createHarnessRegistry();
    effectiveRegistry._workspaceRegistry = createWorkspaceRegistry();
  }
  const handler = createWebhookCallbackHandler({
    store,
    registry: effectiveRegistry,
    homeDir: store.homeDir,
    env,
    now,
    toleranceMs,
    maxBodyBytes,
    maxWakes,
    wakeWindowMs,
    callbackPath,
  });
  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch(() => {
      if (!res.writableEnded) {
        res.writeHead(500, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, code: "callback_failed" }));
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  const normalizedPath = callbackPath.startsWith("/") ? callbackPath : `/${callbackPath}`;

  return {
    server,
    host,
    port: actualPort,
    path: normalizedPath,
    url: `http://${host}:${actualPort}${normalizedPath}`,
    handler,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          if (ownsStore) store.close();
          resolve();
        });
        server.closeAllConnections?.();
      }),
  };
}
