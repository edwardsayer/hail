import http from "node:http";
import path from "node:path";
import { resolveHomeDir } from "../store.mjs";
import { createJsonRpcHandler, readJsonBody, sendJson } from "./http.mjs";
import { createHubProtocol, MCP_PROTOCOL_VERSION } from "./protocol.mjs";
import {
  DEFAULT_HUB_TTL_MS,
  ackHubMessage,
  hubStats,
  insertHubMessage,
  openHubStore,
  pollHubMessages,
  pruneHub,
} from "./store.mjs";

/**
 * Route 3A Always-on 雲端中繼郵局 — `hail-hub` HTTP server（純 Node.js 24，無外部依賴）。
 *
 * 端點：
 *   - `POST /mcp`（亦接受 `/`）：MCP `2026-07-28` stateless JSON-RPC 2.0
 *       · `initialize` / `ping` / `tools/list` / `tools/call`
 *       · `io.modelcontextprotocol/events/{list,poll,subscribe,unsubscribe,heartbeat,members}`
 *       · `io.modelcontextprotocol/events/stream` → 長連線 NDJSON 串流
 *       · `io.modelcontextprotocol/tasks/{get,update,list,wait}`
 *       · 若設定 `mcpToken`（或環境變數 `HAIL_HUB_MCP_TOKEN`）需帶 `Authorization: Bearer` 或 `x-hail-token`
 *         （雲端代理如 OpenAI Dot 的認證邊界；`/health` 不受限）
 *   - `POST /webhooks/<target>`（或 `/webhooks/ingress?to=<target>`）：HTTP Webhook Ingress Router
 *       （若設定 `HAIL_HUB_WEBHOOK_TOKEN` 需帶 `x-hail-token` 或 `Authorization: Bearer`）
 *   - `GET /health`：健康與計數
 */

export function createHubServer({
  explicitHome,
  dbPath,
  ttlMs = DEFAULT_HUB_TTL_MS,
  hubName = "hail-hub",
  hubVersion = "0.1.0",
  webhookToken = process.env.HAIL_HUB_WEBHOOK_TOKEN || "",
  mcpToken = process.env.HAIL_HUB_MCP_TOKEN || "",
  streamPollMs = 60,
  now = () => Date.now(),
} = {}) {
  const resolvedDbPath = dbPath
    ? path.resolve(dbPath)
    : path.join(resolveHomeDir(explicitHome), "hub.db");
  const hubStore = openHubStore(resolvedDbPath);
  const db = hubStore.db;
  const protocol = createHubProtocol({ db, ttlMs, hubName, hubVersion, now });
  const startedAt = now();
  let bound = { host: null, port: null, url: null };

  function streamEvents(req, res, params) {
    pruneHub(db, { now: now() });
    res.writeHead(200, {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    let cursor = String(params.cursor ?? "");
    const to = params.to || "";
    let closed = false;
    const writeLine = (obj) => {
      if (closed) return;
      try {
        res.write(JSON.stringify(obj) + "\n");
      } catch {
        closed = true;
      }
    };
    writeLine({ event: "stream_ready", cursor: cursor || null, to: to || null });
    const step = () => {
      if (closed) return;
      try {
        const page = pollHubMessages(db, { cursor, to, limit: 100, now: now() });
        for (const evt of page.events) writeLine(evt);
        cursor = page.cursor || cursor;
      } catch (error) {
        writeLine({ event: "error", error: error?.message || String(error) });
      }
    };
    step();
    const timer = setInterval(step, streamPollMs);
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      try {
        res.end();
      } catch {
        // ignore
      }
    };
    res.on("close", cleanup);
    res.on("error", cleanup);
    req.on("aborted", cleanup);
  }

  const handleRpcPayload = createJsonRpcHandler({
    dispatch: (method, params) => protocol.dispatch(method, params),
    onStream: async (params) => ({ stream: true, params }),
  });

  function requestToken(req) {
    return (
      req.headers["x-hail-token"] ||
      String(req.headers.authorization || "").replace(/^Bearer\s+/i, "")
    );
  }

  async function handleMcp(req, res) {
    if (mcpToken && String(requestToken(req) || "") !== mcpToken) {
      sendJson(res, 401, { jsonrpc: "2.0", id: null, error: { code: -32001, message: "invalid mcp token" } });
      return;
    }
    let body;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      sendJson(res, error.statusCode || 400, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: error?.message || "parse error" },
      });
      return;
    }
    const handled = await handleRpcPayload(body);
    if (handled.stream) {
      streamEvents(req, res, handled.params || {});
      return;
    }
    if (handled.body === null) {
      res.writeHead(handled.statusCode).end();
      return;
    }
    sendJson(res, handled.statusCode, handled.body);
  }

  async function handleWebhook(req, res, target) {
    if (webhookToken) {
      const header = requestToken(req);
      if (String(header || "") !== webhookToken) {
        sendJson(res, 401, { ok: false, error: "invalid webhook token" });
        return;
      }
    }
    let body;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      sendJson(res, error.statusCode || 400, { ok: false, error: error?.message || "invalid JSON body" });
      return;
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      sendJson(res, 400, { ok: false, error: "invalid JSON body" });
      return;
    }
    const kind = String(body.kind || "message");
    pruneHub(db, { now: now() });
    if (kind === "ack") {
      const id = body.message_id || body.messageId;
      if (!id) {
        sendJson(res, 400, { ok: false, error: "kind=ack requires message_id" });
        return;
      }
      const record = ackHubMessage(db, id, { now: now() });
      if (!record) {
        sendJson(res, 404, { ok: false, error: `message_not_found: ${id}` });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        message_id: record.message_id,
        room_ack_at: record.room_ack_at,
        delivery_status: record.delivery_status,
      });
      return;
    }
    const to = target || body.to;
    if (!to) {
      sendJson(res, 400, { ok: false, error: "target is required (POST /webhooks/<target> or body.to)" });
      return;
    }
    const record = insertHubMessage(
      db,
      {
        message_id: body.message_id || body.messageId,
        to,
        text: body.text ?? "",
        from_name: body.from ?? body.from_name ?? "webhook",
        from_session: body.from_session ?? body.fromSession ?? "",
        from_machine: body.from_machine ?? body.fromMachine ?? "webhook",
        expects_reply: Boolean(body.expects_reply ?? body.expectsReply),
        ask_id: body.ask_id ?? body.askId ?? null,
        reply_to_id: body.reply_to_id ?? body.replyToId ?? null,
        room: body.room || "global",
        attachments: body.attachments || [],
        sensitivity_labels: body.sensitivity_labels || ["external:webhook"],
        hop_count: body.hop_count ?? body.hopCount ?? null,
        max_hops: body.max_hops ?? body.maxHops ?? null,
      },
      { ttlMs, now: now() }
    );
    sendJson(res, 202, {
      ok: true,
      duplicate: Boolean(record.duplicate),
      message_id: record.message_id,
      cursor: record.cursor,
      delivery: "queued_at_relay",
      queued_at_relay: record.queued_at_relay,
      ask_id: record.ask_id,
      expects_reply: record.expects_reply,
      hop_count: record.hop_count,
      max_hops: record.max_hops,
      loop_guard_capped: record.loop_guard_capped,
    });
  }

  const server = http.createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url || "/", "http://localhost");
    } catch {
      sendJson(res, 400, { ok: false, error: "invalid request URL" });
      return;
    }
    if (req.method === "GET" && url.pathname === "/health") {
      sendJson(res, 200, {
        ok: true,
        service: "hail-hub",
        hub: hubName,
        protocol: MCP_PROTOCOL_VERSION,
        mcp_auth: mcpToken ? "bearer" : "none",
        webhook_auth: webhookToken ? "token" : "none",
        uptime_ms: now() - startedAt,
        db_path: resolvedDbPath,
        ...hubStats(db),
      });
      return;
    }
    if (req.method === "POST" && (url.pathname === "/mcp" || url.pathname === "/")) {
      handleMcp(req, res).catch((error) => {
        if (!res.headersSent) {
          sendJson(res, 500, { jsonrpc: "2.0", id: null, error: { code: -32603, message: error?.message || "internal error" } });
        }
      });
      return;
    }
    if (req.method === "POST" && url.pathname.startsWith("/webhooks/")) {
      const rawTarget = url.pathname.slice("/webhooks/".length);
      let target = "";
      if (rawTarget === "ingress" || rawTarget === "") {
        target = url.searchParams.get("to") || "";
      } else {
        try {
          target = decodeURIComponent(rawTarget);
        } catch {
          target = rawTarget;
        }
      }
      handleWebhook(req, res, target).catch((error) => {
        if (!res.headersSent) sendJson(res, 500, { ok: false, error: error?.message || "internal error" });
      });
      return;
    }
    sendJson(res, 404, { ok: false, error: "not found" });
  });

  async function listen(port = 8787, host = "127.0.0.1") {
    await new Promise((resolve, reject) => {
      const onError = (err) => reject(err);
      server.once("error", onError);
      server.listen(port, host, () => {
        server.removeListener("error", onError);
        resolve();
      });
    });
    const addr = server.address();
    const actualPort = addr && typeof addr === "object" ? addr.port : port;
    const displayHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
    bound = { host, port: actualPort, url: `http://${displayHost}:${actualPort}` };
    return bound;
  }

  async function close() {
    await new Promise((resolve) => {
      try {
        server.close(() => resolve());
      } catch {
        resolve();
      }
      // 強制關閉 keep-alive / streaming 連線，避免 close 卡住
      try {
        server.closeAllConnections?.();
      } catch {
        // ignore
      }
    });
    hubStore.close();
  }

  return {
    server,
    db,
    dbPath: resolvedDbPath,
    protocol,
    ttlMs,
    webhookToken,
    mcpToken,
    get url() {
      return bound.url;
    },
    get port() {
      return bound.port;
    },
    get host() {
      return bound.host;
    },
    listen,
    close,
  };
}

export async function startHubServer({ host = "127.0.0.1", port = 8787, ...options } = {}) {
  const hub = createHubServer(options);
  await hub.listen(port, host);
  return hub;
}
