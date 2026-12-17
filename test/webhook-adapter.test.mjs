import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { DatabaseSync } from "node:sqlite";
import { openStore, getMessage, getSession, insertMessage, upsertSession, consumeWebhookCallbackSlot } from "../src/store.mjs";
import { createHarnessRegistry } from "../src/adapters/harness/registry.mjs";
import { dispatchMessage, drainInbox, getTail, readMessageById } from "../src/router.mjs";
import { addMachine } from "../src/remote/machines.mjs";
import {
  addWebhook,
  buildWebhookAuth,
  getWebhook,
  listWebhooks,
  publicWebhookView,
  removeWebhook,
  resolveWebhookAuth,
} from "../src/adapters/webhook/config.mjs";
import {
  WEBHOOK_ALIAS_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
  WEBHOOK_TIMESTAMP_HEADER,
  buildOutboundWebhookHeaders,
  computeWebhookSignature,
  formatWebhookSignature,
  redactWebhookText,
  verifyWebhookSignature,
} from "../src/adapters/webhook/signature.mjs";
import { startWebhookCallbackServer } from "../src/adapters/webhook/callback-server.mjs";
import {
  deliverWebhookMessage,
  registerWebhookNode,
  unregisterWebhookNode,
  webhookSessionId,
} from "../src/adapters/harness/webhook.mjs";

const CLI_PATH = path.resolve(import.meta.dirname, "../bin/hail.mjs");
const execFileAsync = promisify(execFile);

const SECRET_ENV = "HAIL_TEST_WEBHOOK_SECRET";
const SECRET = "s3cr3t-hmac-key-for-tests";

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupDirs(dirs) {
  for (const dir of dirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // ignore temp cleanup lock on Windows
    }
  }
}

function makeIsolatedEnv(overrides = {}) {
  const env = { ...process.env };
  for (const key of [
    "HC_TERMINAL_ID",
    "HC_TERMINAL_NAME",
    "HERDR_ENV",
    "HERDR_PANE_ID",
    "ORCA_TAB_ID",
    "ORCA_TAB_NAME",
    "ORCA_TERMINAL_HANDLE",
    "ORCA_AGENT_SESSION_ID",
    "HAIL_SESSION_ID",
    "HAIL_HARNESS",
    "HAIL_AGENT_NAME",
    "PI_CODING_AGENT_DIR",
    "PI_CODING_AGENT",
    "PI_SESSION_FILE",
    "PI_SESSION_ID",
    "JCODE_SESSION",
    "JCODE_SESSION_ID",
    "ANTIGRAVITY_AGENTAPI_EXE",
    "ANTIGRAVITY_CONVERSATION_ID",
    "CODEX_THREAD_ID",
    "CODEX_SESSION_ID",
    "CLAUDECODE",
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_PID",
  ]) {
    delete env[key];
  }
  return { ...env, ...overrides };
}

async function withSecretEnv(fn, secret = SECRET, name = SECRET_ENV) {
  const prev = process.env[name];
  process.env[name] = secret;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env[name];
    else process.env[name] = prev;
  }
}

/** 模擬 HTTP Webhook Bot：記錄請求、驗簽，預設回 202。 */
function startMockBotServer({ secret = "", handler } = {}) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks);
    const record = {
      method: req.method,
      url: req.url,
      headers: req.headers,
      rawBody,
      text: rawBody.toString("utf8"),
      body: null,
      signature_ok: null,
    };
    try {
      record.body = JSON.parse(record.text);
    } catch {
      record.body = null;
    }
    if (secret) {
      record.signature_ok = verifyWebhookSignature({
        secret,
        timestamp: req.headers[WEBHOOK_TIMESTAMP_HEADER],
        body: rawBody,
        signature: req.headers[WEBHOOK_SIGNATURE_HEADER],
      }).ok;
    }
    requests.push(record);
    const outcome = handler ? await handler(record) : null;
    const status = outcome?.status ?? 202;
    const bodyText = JSON.stringify(outcome?.body ?? { ok: true });
    res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(bodyText) });
    res.end(bodyText);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        port,
        url: `http://127.0.0.1:${port}/webhook`,
        requests,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
            server.closeAllConnections?.();
          }),
      });
    });
  });
}

async function postCallback(url, { alias, secret, payload, timestamp = Date.now(), headers = {}, rawBody } = {}) {
  const body = rawBody !== undefined ? rawBody : JSON.stringify(payload);
  const requestHeaders = { "content-type": "application/json", ...headers };
  if (alias !== undefined) requestHeaders[WEBHOOK_ALIAS_HEADER] = alias;
  if (timestamp !== undefined) requestHeaders[WEBHOOK_TIMESTAMP_HEADER] = String(timestamp);
  if (secret) {
    requestHeaders[WEBHOOK_SIGNATURE_HEADER] = formatWebhookSignature(
      computeWebhookSignature(secret, timestamp, body)
    );
  }
  const res = await fetch(url, { method: "POST", headers: requestHeaders, body });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, json };
}

function createFakeAskerAdapter(id = "poc-agent") {
  const wakes = [];
  return {
    wakes,
    adapter: {
      id,
      capabilities: ["idle-wake"],
      detect: () => ({ matched: false }),
      async deliver(targetSession, envelope, msg, options) {
        wakes.push({ targetSession, envelope, msg, options });
        return { status: "woken", detail: "fake agent wake (test)" };
      },
    },
  };
}

test("webhook callback limiter enforces a sliding window and deterministic expiration", () => {
  const home = makeTempDir("hail-webhook-window-");
  try {
    const store = openStore(home);
    try {
      const config = { windowMs: 1000, maxRequests: 2 };
      assert.equal(consumeWebhookCallbackSlot(store.db, "window-agent", { ...config, now: 0 }).allowed, true);
      assert.equal(consumeWebhookCallbackSlot(store.db, "window-agent", { ...config, now: 900 }).allowed, true);

      // Fixed bucket implementation would reset just after t=1000; rolling window must still count t=900.
      const boundary = consumeWebhookCallbackSlot(store.db, "window-agent", { ...config, now: 1001 });
      assert.equal(boundary.allowed, true);
      const capped = consumeWebhookCallbackSlot(store.db, "window-agent", { ...config, now: 1002 });
      assert.equal(capped.allowed, false);
      assert.equal(capped.retryAfterMs, 898);

      // The t=900 hit expires at t=1900; oldest active hit then advances and a new slot is available.
      const expired = consumeWebhookCallbackSlot(store.db, "window-agent", { ...config, now: 1900 });
      assert.equal(expired.allowed, true);
      assert.equal(expired.remaining, 0);
    } finally {
      store.close();
    }
  } finally {
    cleanupDirs([home]);
  }
});

test("webhook callback rate limiter migrates legacy fixed-window rows conservatively", () => {
  const home = makeTempDir("hail-webhook-window-migration-");
  try {
    fs.mkdirSync(home, { recursive: true });
    const db = new DatabaseSync(path.join(home, "hail.db"));
    db.exec(`CREATE TABLE webhook_callback_limits (
      target_session TEXT PRIMARY KEY,
      window_started_at INTEGER NOT NULL,
      hit_count INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`);
    db.prepare(`INSERT INTO webhook_callback_limits
      (target_session, window_started_at, hit_count, updated_at) VALUES (?, ?, ?, ?)`)
      .run("legacy-agent", 1000, 2, 5000);
    db.close();

    const store = openStore(home);
    try {
      const columns = store.db.prepare("PRAGMA table_info(webhook_callback_limits)").all().map((column) => column.name);
      assert.ok(columns.includes("hit_times_json"));
      const migrated = consumeWebhookCallbackSlot(store.db, "legacy-agent", {
        now: 5100,
        windowMs: 60_000,
        maxRequests: 5,
      });
      assert.equal(migrated.allowed, true);
      assert.equal(migrated.remaining, 2, "legacy hits are conservatively counted from their last update time");
      const row = store.db.prepare("SELECT hit_count, hit_times_json FROM webhook_callback_limits WHERE target_session = ?")
        .get("legacy-agent");
      assert.equal(row.hit_count, 3);
      assert.equal(JSON.parse(row.hit_times_json).length, 3);
    } finally {
      store.close();
    }
  } finally {
    cleanupDirs([home]);
  }
});

test("webhook HMAC signature signs timestamp+body and rejects tamper/replay", () => {
  const timestamp = 1_700_000_000_000;
  const body = JSON.stringify({ ask_id: "ask-1", text: "hi" });
  const hex = computeWebhookSignature(SECRET, timestamp, body);
  assert.match(hex, /^[0-9a-f]{64}$/);
  assert.equal(computeWebhookSignature(SECRET, timestamp, body), hex);

  const signature = formatWebhookSignature(hex);
  assert.equal(verifyWebhookSignature({ secret: SECRET, timestamp, body, signature, now: timestamp }).ok, true);

  // 竄改 body / 密鑰 / 時間戳 / 格式
  assert.equal(
    verifyWebhookSignature({ secret: SECRET, timestamp, body: body + " ", signature, now: timestamp }).reason,
    "signature_mismatch"
  );
  assert.equal(
    verifyWebhookSignature({ secret: "other", timestamp, body, signature, now: timestamp }).reason,
    "signature_mismatch"
  );
  assert.equal(
    verifyWebhookSignature({ secret: SECRET, timestamp, body, signature, now: timestamp + 10 * 60 * 1000 }).reason,
    "timestamp_out_of_tolerance"
  );
  assert.equal(
    verifyWebhookSignature({ secret: SECRET, timestamp, body, signature: "sha256=zz", now: timestamp }).reason,
    "malformed_signature"
  );
  assert.equal(
    verifyWebhookSignature({ secret: SECRET, timestamp, body, signature: "", now: timestamp }).reason,
    "missing_signature"
  );
  // 時間戳也納入簽章輸入：換時間戳不能沿用舊簽章
  assert.equal(
    verifyWebhookSignature({ secret: SECRET, timestamp: timestamp + 1, body, signature, now: timestamp }).ok,
    false
  );

  const headers = buildOutboundWebhookHeaders({
    alias: "grok-bot",
    messageId: "msg-1",
    askId: "ask-1",
    secret: SECRET,
    body,
    timestamp,
  });
  assert.equal(headers[WEBHOOK_ALIAS_HEADER], "grok-bot");
  assert.equal(headers[WEBHOOK_TIMESTAMP_HEADER], String(timestamp));
  assert.equal(
    verifyWebhookSignature({
      secret: SECRET,
      timestamp: headers[WEBHOOK_TIMESTAMP_HEADER],
      body,
      signature: headers[WEBHOOK_SIGNATURE_HEADER],
      now: timestamp,
    }).ok,
    true
  );

  // 遮罩：密鑰字面值與 URL query 不得外洩
  const redacted = redactWebhookText(`POST https://bot.example/hook?token=${SECRET} failed ${SECRET}`, [SECRET]);
  assert.equal(redacted.includes(SECRET), false);
  assert.match(redacted, /https:\/\/bot\.example\/hook\?\*\*\*/);
});

test("webhook config stores env var names only and resolves auth from env", () => {
  const home = makeTempDir("hail-webhook-config-");
  try {
    const node = addWebhook({
      alias: "grok-bot",
      endpointUrl: "https://bot.example/hail?token=should-not-leak-outbound",
      callbackUrl: "http://127.0.0.1:8787/hail/webhook/callback",
      auth: buildWebhookAuth({ hmacSecretEnv: SECRET_ENV }),
      timeoutMs: 4500,
      explicitHome: home,
    });
    assert.equal(node.alias, "grok-bot");
    assert.equal(node.auth.type, "hmac");
    assert.equal(node.auth.secret_env, SECRET_ENV);
    assert.equal(node.timeout_ms, 4500);

    const rawFile = fs.readFileSync(path.join(home, "webhooks.json"), "utf8");
    assert.match(rawFile, /secret_env/);
    assert.equal(rawFile.includes(SECRET), false);

    // public view 只露 env 變數名
    const view = publicWebhookView(getWebhook("grok-bot", home));
    assert.equal(JSON.stringify(view).includes(SECRET), false);
    assert.equal(view.auth.secret_env, SECRET_ENV);

    // 缺密鑰 → 明確指出 env 名稱
    const missing = resolveWebhookAuth(node, {});
    assert.equal(missing.ok, false);
    assert.equal(missing.missing_env, SECRET_ENV);
    const resolved = resolveWebhookAuth(node, { [SECRET_ENV]: SECRET });
    assert.equal(resolved.ok, true);
    assert.equal(resolved.secret, SECRET);

    // header token 型
    const headerAuth = buildWebhookAuth({ tokenEnv: "HAIL_TEST_TOKEN", headerName: "X-Api-Key", headerPrefix: "" });
    assert.equal(headerAuth.type, "header");
    const headerNode = addWebhook({
      alias: "token-bot",
      endpointUrl: "http://127.0.0.1:9/hook",
      auth: headerAuth,
      explicitHome: home,
    });
    const headerResolved = resolveWebhookAuth(headerNode, { HAIL_TEST_TOKEN: "tok-123" });
    assert.equal(headerResolved.headerName, "X-Api-Key");
    assert.equal(headerResolved.headerValue, "tok-123");
    assert.equal(listWebhooks(home).length, 2);

    // 驗證失敗情境
    assert.throws(() => addWebhook({ alias: "bad", endpointUrl: "ftp://x", auth: buildWebhookAuth({ noAuth: true }), explicitHome: home }), /http/);
    assert.throws(
      () => addWebhook({ alias: "bad", endpointUrl: "http://x", explicitHome: home }),
      /auth is required/
    );
    assert.throws(() => buildWebhookAuth({}), /--hmac-secret-env/);
    assert.throws(() => buildWebhookAuth({ hmacSecretEnv: "not-valid-name" }), /environment variable name/);
    assert.throws(() => addWebhook({ alias: "has space", endpointUrl: "http://x", auth: buildWebhookAuth({ noAuth: true }), explicitHome: home }), /alias/);
    assert.equal(removeWebhook("grok-bot", home), true);
    assert.equal(getWebhook("grok-bot", home), null);
    assert.equal(removeWebhook("grok-bot", home), false);
  } finally {
    cleanupDirs([home]);
  }
});

test("deliverWebhookMessage maps HTTP responses to accepted_by_transport or failed without leaking secrets", async () => {
  const home = makeTempDir("hail-webhook-deliver-");
  let bot;
  try {
    let mode = "accept";
    bot = await startMockBotServer({
      secret: SECRET,
      handler: () => {
        if (mode === "accept") return { status: 202, body: { ok: true } };
        if (mode === "server_error") return { status: 500, body: { ok: false } };
        if (mode === "bad_request") return { status: 400, body: { ok: false } };
        if (mode === "redirect") return { status: 302, body: {} };
        return { status: 200, body: {} };
      },
    });
    const node = addWebhook({
      alias: "poc-bot",
      endpointUrl: bot.url,
      callbackUrl: "http://127.0.0.1:1/hail/webhook/callback",
      auth: buildWebhookAuth({ hmacSecretEnv: SECRET_ENV }),
      explicitHome: home,
    });
    const targetSession = { session_id: webhookSessionId("poc-bot"), name: "poc-bot", harness: "webhook" };
    const msg = {
      message_id: "msg-deliver-1",
      ask_id: "ask-deliver-1",
      from_session: "sess-asker",
      from_name: "asker",
      text: "hello bot",
      expects_reply: true,
      hop_count: 1,
      max_hops: 4,
      envelope_mode: "inline",
      room: "global",
      created_at: Date.now(),
    };

    await withSecretEnv(async () => {
      const accepted = await deliverWebhookMessage(targetSession, "<hail>hello</hail>", msg, { homeDir: home });
      assert.equal(accepted.status, "accepted_by_transport");
      assert.match(accepted.detail, /webhook POST 202 accepted by http:\/\/127\.0\.0\.1:\d+\/webhook/);
      const request = bot.requests.at(-1);
      assert.equal(request.method, "POST");
      assert.equal(request.signature_ok, true);
      assert.equal(request.headers[WEBHOOK_ALIAS_HEADER], "poc-bot");
      assert.equal(request.body.message_id, "msg-deliver-1");
      assert.equal(request.body.ask_id, "ask-deliver-1");
      assert.equal(request.body.text, "hello bot");
      assert.equal(request.body.expects_reply, true);
      assert.equal(request.body.hop_count, 1);
      assert.equal(request.body.max_hops, 4);
      assert.equal(request.body.callback_url, "http://127.0.0.1:1/hail/webhook/callback");
      assert.equal(request.body.envelope, "<hail>hello</hail>");

      mode = "server_error";
      const serverError = await deliverWebhookMessage(targetSession, "env", msg, { homeDir: home });
      assert.equal(serverError.status, "failed");
      assert.match(serverError.detail, /\[http_500\]/);
      assert.match(serverError.detail, /retryable=true/);

      mode = "bad_request";
      const badRequest = await deliverWebhookMessage(targetSession, "env", msg, { homeDir: home });
      assert.equal(badRequest.status, "failed");
      assert.match(badRequest.detail, /\[http_400\]/);
      assert.match(badRequest.detail, /retryable=false/);

      mode = "redirect";
      const redirect = await deliverWebhookMessage(targetSession, "env", msg, { homeDir: home });
      assert.equal(redirect.status, "failed");
      assert.match(redirect.detail, /\[http_302\]/);

      // 缺密鑰：不送請求，不洩漏密鑰，只提 env 名稱
      const prev = process.env[SECRET_ENV];
      delete process.env[SECRET_ENV];
      try {
        const countBefore = bot.requests.length;
        const missingSecret = await deliverWebhookMessage(targetSession, "env", msg, { homeDir: home });
        assert.equal(missingSecret.status, "failed");
        assert.match(missingSecret.detail, /\[secret_missing\]/);
        assert.equal(missingSecret.detail.includes(SECRET), false);
        assert.equal(bot.requests.length, countBefore);
      } finally {
        if (prev !== undefined) process.env[SECRET_ENV] = prev;
      }

      // 節點不存在
      const unknown = await deliverWebhookMessage(
        { session_id: webhookSessionId("ghost-bot"), name: "ghost-bot", harness: "webhook" },
        "env",
        msg,
        { homeDir: home }
      );
      assert.equal(unknown.status, "failed");
      assert.match(unknown.detail, /\[webhook_not_configured\]/);

      // 網路錯誤（連線被拒）：failed + retryable=true，且錯誤訊息不得含密鑰
      await bot.close();
      bot = null;
      const unreachable = await deliverWebhookMessage(targetSession, "env", msg, { homeDir: home });
      assert.equal(unreachable.status, "failed");
      assert.match(unreachable.detail, /\[network_error\]/);
      assert.match(unreachable.detail, /retryable=true/);
      assert.equal(unreachable.detail.includes(SECRET), false);
    });
    assert.ok(node);
  } finally {
    if (bot) await bot.close().catch(() => {});
    cleanupDirs([home]);
  }
});

test("dispatchMessage marks webhook HTTP success as accepted_by_transport and HTTP failure as failed", async () => {
  const home = makeTempDir("hail-webhook-dispatch-");
  let bot;
  const store = openStore(home);
  try {
    let failNext = false;
    bot = await startMockBotServer({
      secret: SECRET,
      handler: () => (failNext ? { status: 503, body: { ok: false } } : { status: 202, body: { ok: true } }),
    });
    const node = addWebhook({
      alias: "dispatch-bot",
      endpointUrl: bot.url,
      auth: buildWebhookAuth({ hmacSecretEnv: SECRET_ENV }),
      explicitHome: home,
    });
    registerWebhookNode(store, node.alias, node);

    const asker = {
      session_id: "asker-1",
      name: "asker",
      harness: "pi",
      cwd: "asker-cwd",
      capabilities: [],
    };

    await withSecretEnv(async () => {
      const okRes = await dispatchMessage(store, createHarnessRegistry(), asker, {
        to: "dispatch-bot",
        text: "hello from router",
        expectsReply: true,
        maxHops: 4,
      });
      assert.equal(okRes.ok, true);
      assert.equal(okRes.delivery, "accepted_by_transport");
      assert.equal(typeof okRes.accepted_at, "number");
      assert.ok(okRes.ask_id);
      const row = getMessage(store.db, okRes.message_id);
      assert.equal(row.delivery_status, "accepted_by_transport");
      assert.equal(typeof row.accepted_at, "number");
      assert.equal(row.hop_count, 1);
      assert.equal(row.max_hops, 4);
      assert.equal(row.to_session, webhookSessionId("dispatch-bot"));
      const request = bot.requests.at(-1);
      assert.equal(request.signature_ok, true);
      assert.equal(request.body.ask_id, okRes.ask_id);

      failNext = true;
      const failedRes = await dispatchMessage(store, createHarnessRegistry(), asker, {
        to: "dispatch-bot",
        text: "this one fails",
        expectsReply: false,
      });
      assert.equal(failedRes.ok, false);
      assert.equal(failedRes.delivery, "failed");
      assert.match(failedRes.delivery_detail, /\[http_503\]/);
      assert.equal(failedRes.accepted_at ?? null, null);
      const failedRow = getMessage(store.db, failedRes.message_id);
      assert.equal(failedRow.delivery_status, "failed");
      assert.equal(failedRow.accepted_at, null);
      assert.match(failedRow.receipt_detail, /\[http_503\].*retryable=true/);
      assert.equal(failedRow.receipt_detail.includes(SECRET), false);
    });

    // alias 已被其他 session 佔用時拒絕註冊
    store.db
      .prepare(
        `INSERT INTO sessions (session_id, name, name_base, name_key, harness, cwd, room, status, detail, pid, capabilities_json, last_seen_at, created_at)
         VALUES ('pi-999', 'taken-alias', 'taken-alias', 'taken-alias', 'pi', 'x', 'global', 'idle', '', 0, '[]', ?, ?)`
      )
      .run(Date.now(), Date.now());
    assert.throws(
      () => registerWebhookNode(store, "taken-alias", { alias: "taken-alias", endpoint_url: "http://x", room: "global" }),
      /already used/
    );
    assert.equal(unregisterWebhookNode(store, "dispatch-bot"), true);
    assert.equal(getSession(store.db, webhookSessionId("dispatch-bot")).status, "offline");
  } finally {
    if (bot) await bot.close().catch(() => {});
    store.close();
    cleanupDirs([home]);
  }
});

test("atomic webhook callback reply claim prevents duplicate dispatch across SQLite connections", async () => {
  const home = makeTempDir("hail-webhook-atomic-claim-");
  const storeA = openStore(home);
  const storeB = openStore(home);
  let releaseDelivery;
  let markDeliveryStarted;
  const deliveryStarted = new Promise((resolve) => {
    markDeliveryStarted = resolve;
  });
  const deliveryGate = new Promise((resolve) => {
    releaseDelivery = resolve;
  });
  const wakes = [];
  const adapter = {
    id: "atomic-agent",
    capabilities: ["idle-wake"],
    detect: () => ({ matched: false }),
    async deliver(targetSession, envelope, msg) {
      wakes.push({ targetSession, envelope, msg });
      markDeliveryStarted();
      await deliveryGate;
      return { status: "woken", detail: "test wake" };
    },
  };
  const registry = createHarnessRegistry([adapter]);
  try {
    upsertSession(storeA.db, {
      session_id: "atomic-asker",
      name: "atomic-asker",
      harness: "atomic-agent",
      cwd: "test",
      pid: 0,
      capabilities: ["idle-wake"],
      name_is_default: 1,
    });
    upsertSession(storeA.db, {
      session_id: "webhook:atomic-bot",
      name: "atomic-bot",
      harness: "webhook",
      cwd: "webhook",
      pid: 0,
      capabilities: ["http-webhook", "queue-while-busy"],
      name_is_default: 1,
    });
    insertMessage(storeA.db, {
      message_id: "atomic-parent-message",
      ask_id: "atomic-parent-ask",
      from_session: "atomic-asker",
      from_name: "atomic-asker",
      to_session: "webhook:atomic-bot",
      to_name: "atomic-bot",
      text: "original ask",
      expects_reply: true,
      hop_count: 1,
      max_hops: 4,
      delivery_status: "accepted_by_transport",
    });

    const botIdentity = {
      session_id: "webhook:atomic-bot",
      name: "atomic-bot",
      harness: "webhook",
      cwd: "webhook",
      capabilities: ["http-webhook", "queue-while-busy"],
    };
    const callbackOptions = {
      to: "atomic-asker",
      text: "one callback reply",
      expectsReply: false,
      askId: "atomic-parent-ask",
      replyToId: "atomic-parent-message",
      hopCount: 2,
      maxHops: 4,
      deliveryMode: "pointer",
      atomicReplyToId: "atomic-parent-message",
      callbackRateLimit: {
        targetSession: "atomic-asker",
        now: 10_000,
        windowMs: 60_000,
        maxRequests: 2,
      },
    };

    const firstDispatch = dispatchMessage(storeA, registry, botIdentity, callbackOptions);
    await deliveryStarted;
    await assert.rejects(
      () => dispatchMessage(storeB, registry, botIdentity, callbackOptions),
      (error) => error.code === "ask_already_replied"
    );
    assert.equal(wakes.length, 1);
    assert.equal(
      storeA.db.prepare("SELECT COUNT(*) AS count FROM messages WHERE reply_to_id = 'atomic-parent-message'").get().count,
      1
    );
    assert.equal(
      storeA.db.prepare("SELECT hit_count FROM webhook_callback_limits WHERE target_session = 'atomic-asker'").get().hit_count,
      1,
      "a duplicate callback claim must not consume a second rate slot"
    );

    releaseDelivery();
    const firstResult = await firstDispatch;
    assert.equal(firstResult.delivery, "accepted_by_transport");
  } finally {
    releaseDelivery?.();
    storeB.close();
    storeA.close();
    cleanupDirs([home]);
  }
});

test("PoC-1: hail ask -> signed HTTP webhook POST -> signed callback -> local asker woken with pointer envelope", async () => {
  const home = makeTempDir("hail-webhook-poc1-");
  const cwdDir = makeTempDir("hail-webhook-poc1-cwd-");
  const fake = createFakeAskerAdapter("poc-agent");
  const registry = createHarnessRegistry([fake.adapter]);
  const store = openStore(home);
  let bot;
  let callbackServer;
  try {
    bot = await startMockBotServer({ secret: SECRET });
    await withSecretEnv(async () => {
      const node = addWebhook({
        alias: "poc-bot",
        endpointUrl: bot.url,
        auth: buildWebhookAuth({ hmacSecretEnv: SECRET_ENV }),
        explicitHome: home,
      });
      callbackServer = await startWebhookCallbackServer({
        home,
        store,
        registry,
        port: 0,
        env: { ...process.env, [SECRET_ENV]: SECRET },
      });
      // callback_url 先開 server 才知道 port：直接回填設定檔（模擬使用者先 serve 再 add）
      node.callback_url = callbackServer.url;
      addWebhook({
        alias: "poc-bot",
        endpointUrl: bot.url,
        callbackUrl: callbackServer.url,
        auth: buildWebhookAuth({ hmacSecretEnv: SECRET_ENV }),
        explicitHome: home,
      });
      registerWebhookNode(store, "poc-bot", getWebhook("poc-bot", home));

      const asker = {
        session_id: "poc-agent-1",
        name: "poc-asker",
        harness: "poc-agent",
        cwd: cwdDir,
        capabilities: ["idle-wake"],
      };

      // 1) 本機 hail ask <bot-alias> → 出站 HTTP POST（HMAC 簽章）
      const askRes = await dispatchMessage(store, registry, asker, {
        to: "poc-bot",
        text: "ping from local agent",
        expectsReply: true,
        maxHops: 4,
      });
      assert.equal(askRes.ok, true);
      assert.equal(askRes.delivery, "accepted_by_transport");
      assert.ok(askRes.ask_id);
      assert.equal(bot.requests.length, 1);
      const outbound = bot.requests[0];
      assert.equal(outbound.signature_ok, true);
      assert.equal(outbound.headers[WEBHOOK_ALIAS_HEADER], "poc-bot");
      assert.equal(outbound.body.message_id, askRes.message_id);
      assert.equal(outbound.body.ask_id, askRes.ask_id);
      assert.equal(outbound.body.text, "ping from local agent");
      assert.equal(outbound.body.expects_reply, true);
      assert.equal(outbound.body.hop_count, 1);
      assert.equal(outbound.body.max_hops, 4);
      assert.equal(outbound.body.callback_url, callbackServer.url);
      assert.equal(outbound.body.from.name, "poc-asker");

      // 2) 模擬 Bot 回呼（簽章 + ask_id）
      const callbackRes = await postCallback(callbackServer.url, {
        alias: "poc-bot",
        secret: SECRET,
        payload: { ask_id: askRes.ask_id, text: "pong from bot", expects_reply: false },
      });
      assert.equal(callbackRes.status, 200);
      assert.equal(callbackRes.json.ok, true);
      assert.equal(callbackRes.json.hop_count, 2);
      assert.equal(callbackRes.json.max_hops, 4);
      assert.equal(callbackRes.json.expects_reply, false);
      assert.equal(callbackRes.json.reply_to_id, askRes.message_id);
      assert.equal(callbackRes.json.delivery, "accepted_by_transport");
      assert.equal(callbackRes.json.loop_guard_capped, false);

      // 3) 原發訊本機 Agent 被喚醒（走原 Harness adapter，且為 Pointer Envelope 門鈴）
      assert.equal(fake.wakes.length, 1);
      const wake = fake.wakes[0];
      assert.equal(wake.targetSession.session_id, "poc-agent-1");
      assert.equal(wake.options.envelopeMode, "pointer");
      assert.match(wake.envelope, /^\[hail\] from=poc-bot id=/);
      assert.match(wake.envelope, /run: hail read /);
      assert.equal(wake.envelope.includes("pong from bot"), false);

      // 4) SQLite 內回覆訊息：reply_to_id / ask_id / hop 遞增 / pointer / accepted_by_transport
      const replyId = callbackRes.json.message_id;
      const replyRow = getMessage(store.db, replyId);
      assert.equal(replyRow.from_session, webhookSessionId("poc-bot"));
      assert.equal(replyRow.from_name, "poc-bot");
      assert.equal(replyRow.to_session, "poc-agent-1");
      assert.equal(replyRow.text, "pong from bot");
      assert.equal(replyRow.reply_to_id, askRes.message_id);
      assert.equal(replyRow.ask_id, askRes.ask_id);
      assert.equal(replyRow.hop_count, 2);
      assert.equal(replyRow.max_hops, 4);
      assert.equal(replyRow.expects_reply, false);
      assert.equal(replyRow.envelope_mode, "pointer");
      assert.equal(replyRow.delivery_status, "accepted_by_transport");
      assert.equal(typeof replyRow.accepted_at, "number");
      assert.deepEqual(replyRow.sensitivity_labels, ["external:webhook:poc-bot"]);
      const askRow = getMessage(store.db, askRes.message_id);
      assert.equal(askRow.delivery_status, "replied");
      assert.equal(typeof askRow.replied_at, "number");

      // Inspecting the callback body through hail tail must also taint the reader session.
      assert.deepEqual(getSession(store.db, asker.session_id).taint_labels, []);
      const tailed = getTail(store, {
        limit: 20,
        callerSession: getSession(store.db, asker.session_id),
      });
      assert.ok(tailed.some((message) => message.message_id === replyId));
      assert.deepEqual(getSession(store.db, asker.session_id).taint_labels, ["external:webhook:poc-bot"]);

      // 5) Pointer doorbell → hail read also advances the message receipt.
      const inbox = drainInbox(store, asker);
      assert.equal(inbox.length, 1);
      assert.equal(inbox[0].message_id, replyId);
      const read = await readMessageById(store, asker, replyId);
      assert.equal(read.delivery_status, "fetched_by_agent");
      assert.equal(typeof read.fetched_at, "number");
      assert.equal(read.marked_read, true);
      assert.deepEqual(getSession(store.db, asker.session_id).taint_labels, ["external:webhook:poc-bot"]);
      upsertSession(store.db, {
        session_id: "clean-peer-1",
        name: "clean-peer",
        harness: "clean-peer",
        cwd: cwdDir,
        pid: 0,
        capabilities: [],
        room: "global",
        name_is_default: 1,
      });
      const exfilAttempt = await dispatchMessage(store, registry, asker, {
        to: "clean-peer-1",
        text: "forward untrusted external content",
      });
      assert.equal(exfilAttempt.filtered, true);
      assert.equal(exfilAttempt.reason, "ifc_flow_blocked");

      const allowedReturnToSource = await dispatchMessage(store, registry, asker, {
        to: "poc-bot",
        text: "follow-up to the source Bot",
        expectsReply: false,
      });
      assert.equal(allowedReturnToSource.delivery, "accepted_by_transport");
      assert.equal(bot.requests.length, 2);
      assert.equal(bot.requests[1].body.text, "follow-up to the source Bot");
      assert.deepEqual(getSession(store.db, webhookSessionId("poc-bot")).sensitivity_labels, ["external:webhook:poc-bot"]);
    });
  } finally {
    if (callbackServer) await callbackServer.close().catch(() => {});
    if (bot) await bot.close().catch(() => {});
    store.close();
    cleanupDirs([home, cwdDir]);
  }
});

test("callback endpoint rejects bad signature, stale timestamp, unknown ask and enforces Loop Guard", async () => {
  const home = makeTempDir("hail-webhook-callback-guard-");
  const fake = createFakeAskerAdapter("guard-agent");
  const registry = createHarnessRegistry([fake.adapter]);
  let store = openStore(home);
  let bot;
  let callbackServer;
  try {
    bot = await startMockBotServer({ secret: SECRET });
    await withSecretEnv(async () => {
      const hmacNode = addWebhook({
        alias: "guard-bot",
        endpointUrl: bot.url,
        auth: buildWebhookAuth({ hmacSecretEnv: SECRET_ENV }),
        explicitHome: home,
      });
      const noAuthNode = addWebhook({
        alias: "open-bot",
        endpointUrl: bot.url,
        auth: buildWebhookAuth({ noAuth: true }),
        explicitHome: home,
      });
      registerWebhookNode(store, hmacNode.alias, hmacNode);
      registerWebhookNode(store, noAuthNode.alias, noAuthNode);
      callbackServer = await startWebhookCallbackServer({
        home,
        store,
        registry,
        port: 0,
        env: { ...process.env, [SECRET_ENV]: SECRET },
        maxBodyBytes: 4096,
        maxWakes: 2,
      });

      const asker = {
        session_id: "guard-agent-1",
        name: "guard-asker",
        harness: "guard-agent",
        cwd: home,
        capabilities: ["idle-wake"],
      };
      const ask = await dispatchMessage(store, registry, asker, {
        to: "guard-bot",
        text: "question for loop guard",
        expectsReply: true,
        maxHops: 2,
      });
      assert.equal(ask.ok, true);
      const messageCountBefore = store.db.prepare("SELECT COUNT(*) AS c FROM messages").get().c;

      // 壞簽章
      const badSig = await postCallback(callbackServer.url, {
        alias: "guard-bot",
        secret: "wrong-secret",
        payload: { ask_id: ask.ask_id, text: "evil" },
      });
      assert.equal(badSig.status, 401);
      assert.equal(badSig.json.code, "invalid_signature");
      assert.equal(badSig.json.reason, "signature_mismatch");

      // 過期時間戳（重放）
      const stale = await postCallback(callbackServer.url, {
        alias: "guard-bot",
        secret: SECRET,
        timestamp: Date.now() - 30 * 60 * 1000,
        payload: { ask_id: ask.ask_id, text: "replayed" },
      });
      assert.equal(stale.status, 401);
      assert.equal(stale.json.reason, "timestamp_out_of_tolerance");

      // 簽章只對原始 bytes 有效：以原 body 簽章，送出時卻換成 tampered body
      const tamperTimestamp = Date.now();
      const originalBody = JSON.stringify({ ask_id: ask.ask_id, text: "original" });
      const tampered = await postCallback(callbackServer.url, {
        alias: "guard-bot",
        timestamp: tamperTimestamp,
        rawBody: JSON.stringify({ ask_id: ask.ask_id, text: "tampered" }),
        headers: {
          [WEBHOOK_SIGNATURE_HEADER]: formatWebhookSignature(
            computeWebhookSignature(SECRET, tamperTimestamp, originalBody)
          ),
        },
      });
      assert.equal(tampered.status, 401);
      assert.equal(tampered.json.reason, "signature_mismatch");

      // 未知 ask_id
      const unknownAsk = await postCallback(callbackServer.url, {
        alias: "guard-bot",
        secret: SECRET,
        payload: { ask_id: "ask-does-not-exist", text: "hello" },
      });
      assert.equal(unknownAsk.status, 404);
      assert.equal(unknownAsk.json.code, "unknown_ask");

      // ask_id 不是發給這個 webhook 節點 → 拒絕（防跨節點偽造）
      const mismatch = await postCallback(callbackServer.url, {
        alias: "open-bot",
        secret: SECRET,
        payload: { ask_id: ask.ask_id, text: "cross-node spoof" },
      });
      // open-bot 是 no-auth 節點：先被 hmac 要求擋下
      assert.equal(mismatch.status, 401);
      assert.equal(mismatch.json.code, "webhook_callback_requires_hmac_auth");

      // 缺別名、非 POST、超大 body、錯路徑
      const noAlias = await postCallback(callbackServer.url, {
        secret: SECRET,
        payload: { ask_id: ask.ask_id, text: "no alias" },
      });
      assert.equal(noAlias.status, 400);
      assert.equal(noAlias.json.code, "missing_webhook_alias");

      const getRes = await fetch(callbackServer.url, { method: "GET" });
      assert.equal(getRes.status, 405);

      const wrongPath = await postCallback(callbackServer.url.replace("/hail/webhook/callback", "/nope"), {
        alias: "guard-bot",
        secret: SECRET,
        payload: { ask_id: ask.ask_id, text: "x" },
      });
      assert.equal(wrongPath.status, 404);

      const tooLarge = await postCallback(callbackServer.url, {
        alias: "guard-bot",
        secret: SECRET,
        payload: { ask_id: ask.ask_id, text: "x".repeat(5000) },
      });
      assert.equal(tooLarge.status, 413);
      assert.equal(tooLarge.json.code, "payload_too_large");

      // 以上全部不得寫入任何新訊息、也不得喚醒
      assert.equal(store.db.prepare("SELECT COUNT(*) AS c FROM messages").get().c, messageCountBefore);
      assert.equal(fake.wakes.length, 0);

      // 正確簽章 + 嘗試低報 hop_count 並要求 reply → 仍被推導 hop=2 且 Loop Guard 收斂 expects_reply=false
      const capped = await postCallback(callbackServer.url, {
        alias: "guard-bot",
        secret: SECRET,
        payload: {
          ask_id: ask.ask_id,
          text: "capped reply",
          expects_reply: true,
          hop_count: 1,
          max_hops: 99,
        },
      });
      assert.equal(capped.status, 200);
      assert.equal(capped.json.ok, true);
      assert.equal(capped.json.hop_count, 2);
      assert.equal(capped.json.max_hops, 2);
      assert.equal(capped.json.expects_reply, false);
      assert.equal(capped.json.loop_guard_capped, true);
      const cappedRow = getMessage(store.db, capped.json.message_id);
      assert.equal(cappedRow.hop_count, 2);
      assert.equal(cappedRow.max_hops, 2);
      assert.equal(cappedRow.expects_reply, false);
      assert.equal(cappedRow.envelope_mode, "pointer");
      assert.equal(fake.wakes.length, 1);
      assert.equal(fake.wakes[0].options.envelopeMode, "pointer");

      // 同一 ask_id 重複 callback 不可再次建立回覆或喚醒。
      const duplicate = await postCallback(callbackServer.url, {
        alias: "guard-bot",
        secret: SECRET,
        payload: { ask_id: ask.ask_id, text: "duplicate callback" },
      });
      assert.equal(duplicate.status, 409);
      assert.equal(duplicate.json.code, "ask_already_replied");
      assert.equal(fake.wakes.length, 1);

      // 每個原發訊 session 每分鐘最多 2 次 webhook callback 喚醒（SQLite 持久化限流）。
      const secondAsk = await dispatchMessage(store, registry, asker, {
        to: "guard-bot",
        text: "second question",
        expectsReply: true,
        maxHops: 3,
      });
      assert.equal(secondAsk.ok, true);
      const byPath = await postCallback(
        `${callbackServer.url}/guard-bot`,
        { secret: SECRET, payload: { ask_id: secondAsk.ask_id, text: "reply by path" } }
      );
      assert.equal(byPath.status, 200);
      assert.equal(byPath.json.ok, true);
      assert.equal(byPath.json.reply_to_id, secondAsk.message_id);
      assert.equal(fake.wakes.length, 2);

      // 重啟 callback server 與重新開啟 SQLite 後，限流計數仍保留。
      await callbackServer.close();
      store.close();
      store = openStore(home);
      callbackServer = await startWebhookCallbackServer({
        home,
        store,
        registry,
        port: 0,
        env: { ...process.env, [SECRET_ENV]: SECRET },
        maxBodyBytes: 4096,
        maxWakes: 2,
      });

      const thirdAsk = await dispatchMessage(store, registry, asker, {
        to: "guard-bot",
        text: "third question",
        expectsReply: true,
        maxHops: 3,
      });
      assert.equal(thirdAsk.ok, true);
      const limited = await postCallback(callbackServer.url, {
        alias: "guard-bot",
        secret: SECRET,
        payload: { ask_id: thirdAsk.ask_id, text: "rate limited reply" },
      });
      assert.equal(limited.status, 429);
      assert.equal(limited.json.code, "wake_rate_limited");
      assert.ok(limited.json.details.retry_after_ms > 0);
      assert.equal(Number(limited.headers.get("retry-after")), Math.ceil(limited.json.details.retry_after_ms / 1000));
      assert.equal(fake.wakes.length, 2);
      assert.equal(getMessage(store.db, thirdAsk.message_id).replied_at, null);

      // 同一 session 的並行 callback 也只能有一個取得最後的 slot。
      await callbackServer.close();
      callbackServer = await startWebhookCallbackServer({
        home,
        store,
        registry,
        port: 0,
        env: { ...process.env, [SECRET_ENV]: SECRET },
        maxBodyBytes: 4096,
        maxWakes: 1,
      });
      const parallelAsker = {
        session_id: "parallel-agent-1",
        name: "parallel-asker",
        harness: "guard-agent",
        cwd: home,
        capabilities: ["idle-wake"],
      };
      const parallelAsk1 = await dispatchMessage(store, registry, parallelAsker, {
        to: "guard-bot",
        text: "parallel question one",
        expectsReply: true,
      });
      const parallelAsk2 = await dispatchMessage(store, registry, parallelAsker, {
        to: "guard-bot",
        text: "parallel question two",
        expectsReply: true,
      });
      const parallelResults = await Promise.all([
        postCallback(callbackServer.url, {
          alias: "guard-bot",
          secret: SECRET,
          payload: { ask_id: parallelAsk1.ask_id, text: "parallel reply one" },
        }),
        postCallback(callbackServer.url, {
          alias: "guard-bot",
          secret: SECRET,
          payload: { ask_id: parallelAsk2.ask_id, text: "parallel reply two" },
        }),
      ]);
      assert.equal(parallelResults.filter((result) => result.status === 200).length, 1);
      assert.equal(parallelResults.filter((result) => result.status === 429).length, 1);
      assert.equal(fake.wakes.length, 3);
    });
  } finally {
    if (callbackServer) await callbackServer.close().catch(() => {});
    if (bot) await bot.close().catch(() => {});
    store.close();
    cleanupDirs([home]);
  }
});

test("webhook callback rejects configured remote askers before bypassing local rate limits", async () => {
  const home = makeTempDir("hail-webhook-remote-asker-");
  const store = openStore(home);
  let server;
  try {
    const node = addWebhook({
      alias: "remote-bot",
      endpointUrl: "http://127.0.0.1:9/hook",
      auth: buildWebhookAuth({ hmacSecretEnv: SECRET_ENV }),
      explicitHome: home,
    });
    registerWebhookNode(store, node.alias, node);
    addMachine({ name: "remote-host", relay: true, explicitHome: home });
    insertMessage(store.db, {
      message_id: "remote-parent-message",
      ask_id: "remote-parent-ask",
      from_session: "remote-host/remote-session",
      from_name: "remote-host/remote-agent",
      to_session: webhookSessionId("remote-bot"),
      to_name: "remote-bot",
      text: "remote ask",
      expects_reply: true,
      hop_count: 1,
      max_hops: 4,
      delivery_status: "accepted_by_transport",
    });
    server = await startWebhookCallbackServer({
      home,
      store,
      registry: createHarnessRegistry(),
      port: 0,
      env: { ...process.env, [SECRET_ENV]: SECRET },
    });

    const response = await postCallback(server.url, {
      alias: "remote-bot",
      secret: SECRET,
      payload: { ask_id: "remote-parent-ask", text: "remote reply" },
    });
    assert.equal(response.status, 409);
    assert.equal(response.json.code, "remote_asker_unsupported");
    assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM messages WHERE reply_to_id = 'remote-parent-message'").get().count, 0);
    assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM webhook_callback_limits").get().count, 0);
    assert.equal(getMessage(store.db, "remote-parent-message").replied_at, null);

    // connect-server sessions are remote even when the corresponding machine is not configured locally.
    upsertSession(store.db, {
      session_id: "unconfigured-host/remote-session",
      name: "remote-agent",
      harness: "pi",
      cwd: "unconfigured-host",
      pid: 0,
      capabilities: ["remote"],
      room: "global",
      name_is_default: 1,
    });
    insertMessage(store.db, {
      message_id: "unconfigured-parent-message",
      ask_id: "unconfigured-parent-ask",
      from_session: "unconfigured-host/remote-session",
      from_name: "remote-agent",
      to_session: webhookSessionId("remote-bot"),
      to_name: "remote-bot",
      text: "unconfigured remote ask",
      expects_reply: true,
      hop_count: 1,
      max_hops: 4,
      delivery_status: "accepted_by_transport",
    });
    const unconfiguredResponse = await postCallback(server.url, {
      alias: "remote-bot",
      secret: SECRET,
      payload: { ask_id: "unconfigured-parent-ask", text: "unconfigured remote reply" },
    });
    assert.equal(unconfiguredResponse.status, 409);
    assert.equal(unconfiguredResponse.json.code, "remote_asker_unsupported");
    assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM webhook_callback_limits").get().count, 0);
    assert.equal(getMessage(store.db, "unconfigured-parent-message").replied_at, null);

    upsertSession(store.db, {
      session_id: "legacy-remote/remote-session",
      name: "legacy-remote-agent",
      harness: "remote",
      cwd: "legacy-remote",
      pid: 0,
      capabilities: [],
      room: "global",
      name_is_default: 1,
    });
    insertMessage(store.db, {
      message_id: "legacy-remote-parent-message",
      ask_id: "legacy-remote-parent-ask",
      from_session: "legacy-remote/remote-session",
      from_name: "legacy-remote-agent",
      to_session: webhookSessionId("remote-bot"),
      to_name: "remote-bot",
      text: "legacy remote ask",
      expects_reply: true,
      hop_count: 1,
      max_hops: 4,
      delivery_status: "accepted_by_transport",
    });
    const legacyResponse = await postCallback(server.url, {
      alias: "remote-bot",
      secret: SECRET,
      payload: { ask_id: "legacy-remote-parent-ask", text: "legacy remote reply" },
    });
    assert.equal(legacyResponse.status, 409);
    assert.equal(legacyResponse.json.code, "remote_asker_unsupported");
    assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM webhook_callback_limits").get().count, 0);
    assert.equal(getMessage(store.db, "legacy-remote-parent-message").replied_at, null);
    assert.equal(
      store.db.prepare("SELECT COUNT(*) AS count FROM messages WHERE reply_to_id = 'legacy-remote-parent-message'").get().count,
      0
    );
    assert.equal(
      store.db.prepare("SELECT COUNT(*) AS count FROM messages WHERE reply_to_id = 'legacy-remote-parent-message'").get().count,
      0
    );

  } finally {
    if (server) await server.close();
    store.close();
    cleanupDirs([home]);
  }
});

test("filtered callback does not claim or rate-limit an unpersisted reply", async () => {
  const home = makeTempDir("hail-webhook-callback-filtered-");
  const store = openStore(home);
  let server;
  try {
    const node = addWebhook({
      alias: "room-bot",
      endpointUrl: "http://127.0.0.1:9/hook",
      room: "global",
      auth: buildWebhookAuth({ hmacSecretEnv: SECRET_ENV }),
      explicitHome: home,
    });
    registerWebhookNode(store, node.alias, node);
    upsertSession(store.db, {
      session_id: "room-asker",
      name: "room-asker",
      harness: "room-agent",
      cwd: "test",
      pid: 0,
      capabilities: [],
      room: "lab",
      name_is_default: 1,
    });
    const registry = createHarnessRegistry([
      {
        id: "webhook",
        capabilities: ["http-webhook", "queue-while-busy"],
        detect: () => ({ matched: false }),
        async deliver() { return { status: "accepted_by_transport" }; },
      },
      {
        id: "room-agent",
        capabilities: [],
        detect: () => ({ matched: false }),
        async deliver() { return { status: "woken" }; },
      },
    ]);
    const parent = await dispatchMessage(store, registry, {
      session_id: "room-asker",
      name: "room-asker",
      harness: "room-agent",
      cwd: "test",
      capabilities: [],
      room: "lab",
    }, {
      to: "room-bot",
      text: "ask from a private room",
      expectsReply: true,
      room: "global",
      crossRoom: true,
    });
    assert.equal(parent.ok, true);
    assert.equal(parent.delivery, "accepted_by_transport");
    assert.equal(getMessage(store.db, parent.message_id).room, "global");

    server = await startWebhookCallbackServer({
      home,
      store,
      registry,
      port: 0,
      env: { ...process.env, [SECRET_ENV]: SECRET },
    });
    const response = await postCallback(server.url, {
      alias: "room-bot",
      secret: SECRET,
      payload: { ask_id: parent.ask_id, text: "answer from external bot" },
    });
    assert.equal(response.status, 409);
    assert.equal(response.json.ok, false);
    assert.equal(response.json.code, "callback_filtered");
    assert.equal(response.json.callback_persisted, false);
    assert.equal(response.json.reason, "policy_filtered");
    assert.equal(JSON.stringify(response.json).includes("room_isolation_blocked"), false);
    assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM messages WHERE reply_to_id = ?").get(parent.message_id).count, 0);
    assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM webhook_callback_limits").get().count, 0);
    assert.equal(getMessage(store.db, parent.message_id).replied_at, null);
  } finally {
    if (server) await server.close();
    store.close();
    cleanupDirs([home]);
  }
});

test("callback acknowledgement reports persisted reply separately from failed local wake", async () => {
  const home = makeTempDir("hail-webhook-wake-failed-");
  const store = openStore(home);
  let server;
  try {
    const node = addWebhook({
      alias: "wake-fail-bot",
      endpointUrl: "http://127.0.0.1:9/hook",
      auth: buildWebhookAuth({ hmacSecretEnv: SECRET_ENV }),
      explicitHome: home,
    });
    registerWebhookNode(store, node.alias, node);
    upsertSession(store.db, {
      session_id: "wake-fail-asker",
      name: "wake-fail-asker",
      harness: "wake-fail-agent",
      cwd: "test",
      pid: 0,
      capabilities: [],
      name_is_default: 1,
    });
    insertMessage(store.db, {
      message_id: "wake-fail-parent-message",
      ask_id: "wake-fail-parent-ask",
      from_session: "wake-fail-asker",
      from_name: "wake-fail-asker",
      to_session: webhookSessionId("wake-fail-bot"),
      to_name: "wake-fail-bot",
      text: "wake fail ask",
      expects_reply: true,
      hop_count: 1,
      max_hops: 4,
      delivery_status: "accepted_by_transport",
    });
    const failingAdapter = {
      id: "wake-fail-agent",
      capabilities: [],
      detect: () => ({ matched: false }),
      async deliver() {
        return { status: "failed", detail: "private internal wake detail" };
      },
    };
    server = await startWebhookCallbackServer({
      home,
      store,
      registry: createHarnessRegistry([failingAdapter]),
      port: 0,
      env: { ...process.env, [SECRET_ENV]: SECRET },
    });

    const response = await postCallback(server.url, {
      alias: "wake-fail-bot",
      secret: SECRET,
      payload: { ask_id: "wake-fail-parent-ask", text: "persisted reply" },
    });
    assert.equal(response.status, 200);
    assert.equal(response.json.ok, true);
    assert.equal(response.json.callback_persisted, true);
    assert.equal(response.json.wake_ok, false);
    assert.equal(response.json.delivery, "failed");
    assert.equal(response.json.delivery_detail, undefined);
    assert.equal(JSON.stringify(response.json).includes("private internal wake detail"), false);
    assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM messages WHERE reply_to_id = 'wake-fail-parent-message'").get().count, 1);
    assert.equal(store.db.prepare("SELECT hit_count FROM webhook_callback_limits WHERE target_session = 'wake-fail-asker'").get().hit_count, 1);
    assert.ok(getMessage(store.db, "wake-fail-parent-message").replied_at);
  } finally {
    if (server) await server.close();
    store.close();
    cleanupDirs([home]);
  }
});

test("startWebhookCallbackServer default wiring serves loopback and closes cleanly", async () => {
  const home = makeTempDir("hail-webhook-serve-");
  let server;
  try {
    server = await startWebhookCallbackServer({ home, port: 0 });
    assert.equal(server.host, "127.0.0.1");
    assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+\/hail\/webhook\/callback$/);
    const res = await postCallback(server.url, {
      alias: "missing-bot",
      secret: "x",
      payload: { ask_id: "ask-x", text: "hello" },
    });
    assert.equal(res.status, 404);
    assert.equal(res.json.code, "unknown_webhook");
  } finally {
    if (server) await server.close();
    cleanupDirs([home]);
  }
});

test("CLI: hail webhook add/ls/rm registers a webhook session and hail ask posts a signed request", async () => {
  const home = makeTempDir("hail-webhook-cli-");
  let bot;
  try {
    bot = await startMockBotServer({ secret: SECRET });
    const env = makeIsolatedEnv({ [SECRET_ENV]: SECRET });
    const run = (args) => execFileAsync(process.execPath, [CLI_PATH, ...args, "--home", home], { env, encoding: "utf8", windowsHide: true });

    const added = await run([
      "webhook",
      "add",
      "cli-bot",
      "--url",
      bot.url,
      "--hmac-secret-env",
      SECRET_ENV,
      "--callback-url",
      "http://127.0.0.1:8787/hail/webhook/callback",
      "--json",
    ]);
    const addedJson = JSON.parse(added.stdout);
    assert.equal(addedJson.alias, "cli-bot");
    assert.equal(addedJson.auth.type, "hmac");
    assert.equal(addedJson.auth.secret_env, SECRET_ENV);
    assert.equal(addedJson.session_id, "webhook:cli-bot");
    assert.equal(added.stdout.includes(SECRET), false);

    // webhooks.json 不落明文 secret
    const rawFile = fs.readFileSync(path.join(home, "webhooks.json"), "utf8");
    assert.equal(rawFile.includes(SECRET), false);

    const listed = await run(["webhook", "ls", "--json"]);
    const listedJson = JSON.parse(listed.stdout);
    assert.equal(listedJson.length, 1);
    assert.equal(listedJson[0].alias, "cli-bot");
    assert.equal(listed.stdout.includes(SECRET), false);

    // webhook 節點已註冊為可定址 session
    const who = await run(["who", "--json"]);
    const whoJson = JSON.parse(who.stdout);
    const botSession = whoJson.find((s) => s.session_id === "webhook:cli-bot");
    assert.ok(botSession, "webhook session should be visible in hail who");
    assert.equal(botSession.harness, "webhook");
    assert.equal(botSession.name, "cli-bot");

    // hail ask <bot-alias> → 真正送出簽章 HTTP POST
    const asked = await run([
      "ask",
      "cli-bot",
      "hello from the CLI",
      "--session",
      "cli-asker-1",
      "--name",
      "cli-asker",
      "--harness",
      "pi",
      "--json",
    ]);
    const askedJson = JSON.parse(asked.stdout);
    assert.equal(askedJson.ok, true);
    assert.equal(askedJson.delivery, "accepted_by_transport");
    assert.equal(typeof askedJson.accepted_at, "number");
    assert.ok(askedJson.ask_id);
    assert.equal(bot.requests.length, 1);
    assert.equal(bot.requests[0].signature_ok, true);
    assert.equal(bot.requests[0].body.ask_id, askedJson.ask_id);
    assert.equal(bot.requests[0].body.text, "hello from the CLI");

    const receipt = await run(["msg", askedJson.message_id, "--json"]);
    const receiptJson = JSON.parse(receipt.stdout);
    assert.equal(receiptJson.receipt.delivery_status, "accepted_by_transport");
    assert.equal(typeof receiptJson.receipt.accepted_at, "number");
    assert.equal(receipt.stdout.includes(SECRET), false);

    // rm：移除設定並把 session 標離線
    const removed = await run(["webhook", "rm", "cli-bot", "--json"]);
    const removedJson = JSON.parse(removed.stdout);
    assert.equal(removedJson.removed, true);
    assert.equal(removedJson.unregistered, true);
    const whoAfter = JSON.parse((await run(["who", "--json", "--all"])).stdout);
    const offlineBot = whoAfter.find((s) => s.session_id === "webhook:cli-bot");
    assert.equal(offlineBot.status, "offline");

    // 缺 auth 參數 → 非零退出
    await assert.rejects(
      () => run(["webhook", "add", "no-auth-bot", "--url", bot.url, "--json"]),
      (error) => error.code === 1 && /--hmac-secret-env/.test(error.stderr)
    );
  } finally {
    if (bot) await bot.close().catch(() => {});
    cleanupDirs([home]);
  }
});
