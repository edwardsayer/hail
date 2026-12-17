import crypto from "node:crypto";
import http from "node:http";
import { getMessage, markMessageRead, openStore } from "../store.mjs";
import { dispatchMessage } from "../router.mjs";
import { createHarnessRegistry } from "../adapters/harness/registry.mjs";
import { createWorkspaceRegistry } from "../adapters/workspace/registry.mjs";
import { RpcError, createJsonRpcHandler, readJsonBody, sendJson } from "./http.mjs";

/**
 * 選配 `cli2mcp` 薄型邊緣 MCP Server：讓僅支援 MCP 的客戶端薄型對接本機 `hail` 生態。
 *
 * 對外（MCP `2026-07-28` stateless JSON-RPC over HTTP `POST /mcp`）：
 *   - Tools：`room_send`（→ 本地 `dispatchMessage`）、`room_fetch`（→ `getMessage`）、
 *     `room_ack`（→ `markMessageRead({asAgentFetch:true})` 推進 `fetched_by_agent`）
 *   - `io.modelcontextprotocol/events`：`list` / `poll` / `stream` / `subscribe` / `unsubscribe`
 *     （cursor 為本地 messages rowid 的 `c<n>`；不含 `stream` 的 NDJSON 長連線）
 * 對內：直接呼叫本地 SQLite WAL store 與 Router，不起額外 Daemon。
 */

export const CLI2MCP_PROTOCOL_VERSION = "2026-07-28";

export const CLI2MCP_TOOLS = [
  {
    name: "room_send",
    description: "Send a message into the local hail store via dispatchMessage.",
    inputSchema: {
      type: "object",
      required: ["to", "text"],
      properties: {
        to: { type: "string" },
        text: { type: "string" },
        from: { type: "string", description: "Sender alias (defaults to cli2mcp)" },
        expects_reply: { type: "boolean", default: false },
        ask_id: { type: "string" },
        reply_to_id: { type: "string" },
        room: { type: "string", default: "global" },
      },
    },
  },
  {
    name: "room_fetch",
    description: "Fetch a message from the local hail store by message_id or unique prefix.",
    inputSchema: {
      type: "object",
      required: ["message_id"],
      properties: { message_id: { type: "string" } },
    },
  },
  {
    name: "room_ack",
    description: "Mark a local message as fetched_by_agent (agent fetch).",
    inputSchema: {
      type: "object",
      required: ["message_id"],
      properties: { message_id: { type: "string" } },
    },
  },
];

function toolResult(payload) {
  return { content: [{ type: "text", text: JSON.stringify(payload) }], structuredContent: payload, isError: false };
}

function safeJsonParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function parseLocalCursor(cursor) {
  const m = /^c(\d+)$/i.exec(String(cursor ?? ""));
  if (m) return Number(m[1]);
  const n = Number(cursor);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function localRowToWire(row) {
  return {
    seq: Number(row.seq),
    cursor: `c${Number(row.seq)}`,
    message_id: row.message_id,
    ask_id: row.ask_id ?? null,
    reply_to_id: row.reply_to_id ?? null,
    room: row.room || "global",
    from_name: row.from_name || "",
    from_session: row.from_session || "",
    to_name: row.to_name,
    text: row.text,
    attachments: safeJsonParse(row.attachments_json, []),
    expects_reply: Boolean(row.expects_reply),
    hop_count: row.hop_count ?? 1,
    max_hops: row.max_hops ?? 5,
    envelope_mode: row.envelope_mode || "inline",
    sensitivity_labels: safeJsonParse(row.sensitivity_labels_json, []),
    delivery_status: row.delivery_status || "sent",
    queued_at_relay: row.queued_at_relay ?? null,
    relayed_at: row.relayed_at ?? null,
    fetched_at: row.fetched_at ?? null,
    created_at: row.created_at ?? null,
  };
}

export function createCli2McpServer({
  explicitHome,
  home,
  host = "127.0.0.1",
  port = 8788,
  streamPollMs = 80,
} = {}) {
  const store = openStore(explicitHome ?? home);
  const registry = createHarnessRegistry();
  registry._workspaceRegistry = createWorkspaceRegistry();
  const subscriptions = new Map();
  let bound = { host: null, port: null, url: null };

  function pollLocal({ cursor = "", to = "", limit = 50 } = {}) {
    const fromSeq = parseLocalCursor(cursor);
    const lim = Math.max(1, Math.min(500, Number(limit) || 50));
    const filters = ["rowid > ?"];
    const params = [fromSeq];
    if (to) {
      filters.push("(to_name = ? OR to_name LIKE ?)");
      params.push(String(to), `${String(to)}/%`);
    }
    const rows = store.db
      .prepare(`SELECT rowid AS seq, * FROM messages WHERE ${filters.join(" AND ")} ORDER BY rowid ASC LIMIT ?`)
      .all(...params, lim + 1);
    const hasMore = rows.length > lim;
    const page = rows.slice(0, lim);
    const events = page.map((row) => {
      const wire = localRowToWire(row);
      return { event: "message", cursor: wire.cursor, message: wire };
    });
    const nextCursor = page.length > 0 ? `c${Number(page[page.length - 1].seq)}` : String(cursor || "");
    return { cursor: nextCursor, hasMore, events };
  }

  function listLocal({ cursor = "", to = "", limit = 50 } = {}) {
    const res = pollLocal({ cursor, to, limit });
    const items = res.events.map((evt) => {
      const m = evt.message;
      return {
        cursor: m.cursor,
        message_id: m.message_id,
        ask_id: m.ask_id,
        reply_to_id: m.reply_to_id,
        to_name: m.to_name,
        from_name: m.from_name,
        room: m.room,
        delivery_status: m.delivery_status,
        expects_reply: m.expects_reply,
        created_at: m.created_at,
      };
    });
    return { cursor: res.cursor, hasMore: res.hasMore, items };
  }

  async function dispatchRpc(method, params = {}) {
    switch (method) {
      case "initialize":
        return {
          protocolVersion: CLI2MCP_PROTOCOL_VERSION,
          serverInfo: { name: "hail-cli2mcp", version: "0.1.0" },
          capabilities: { tools: {}, "io.modelcontextprotocol/events": {} },
        };
      case "ping":
        return { ok: true, pong: true, ts: Date.now() };
      case "tools/list":
        return { tools: CLI2MCP_TOOLS };
      case "tools/call": {
        const name = params.name || params.tool;
        const args = params.arguments && typeof params.arguments === "object" ? params.arguments : {};
        if (name === "room_send") {
          if (!args.to) throw new RpcError(-32602, "room_send requires 'to'");
          if (args.text === undefined || args.text === null) throw new RpcError(-32602, "room_send requires 'text'");
          const from = String(args.from || "cli2mcp");
          const sender = {
            session_id: `cli2mcp:${from}`,
            name: `cli2mcp-${from}`,
            harness: "remote",
            cwd: "cli2mcp",
            capabilities: ["remote"],
          };
          const res = await dispatchMessage(store, registry, sender, {
            to: args.to,
            text: String(args.text),
            expectsReply: Boolean(args.expects_reply ?? args.expectsReply),
            askId: args.ask_id ?? args.askId ?? null,
            replyToId: args.reply_to_id ?? args.replyToId ?? null,
            room: args.room || "global",
          });
          return toolResult({ ok: res.ok !== false, ...res });
        }
        if (name === "room_fetch") {
          const id = args.message_id || args.id;
          if (!id) throw new RpcError(-32602, "room_fetch requires 'message_id'");
          const msg = getMessage(store.db, id);
          if (!msg) throw new RpcError(-32004, `message_not_found: ${id}`, { code: "message_not_found" });
          return toolResult({ ok: true, message: msg });
        }
        if (name === "room_ack") {
          const id = args.message_id || args.id;
          if (!id) throw new RpcError(-32602, "room_ack requires 'message_id'");
          const msg = getMessage(store.db, id);
          if (!msg) throw new RpcError(-32004, `message_not_found: ${id}`, { code: "message_not_found" });
          const marked = markMessageRead(store.db, msg.message_id, { asAgentFetch: true });
          const fresh = getMessage(store.db, msg.message_id) || msg;
          return toolResult({
            ok: true,
            message_id: fresh.message_id,
            marked,
            delivery_status: fresh.delivery_status,
            fetched_at: fresh.fetched_at ?? null,
          });
        }
        throw new RpcError(-32601, `unknown tool: ${name}`);
      }
      case "io.modelcontextprotocol/events/list":
        return listLocal({ cursor: params.cursor, to: params.to, limit: params.limit });
      case "io.modelcontextprotocol/events/poll": {
        let to = params.to;
        let cursor = params.cursor;
        if (params.subscription_id) {
          const sub = subscriptions.get(params.subscription_id);
          if (!sub) throw new RpcError(-32004, `subscription_not_found: ${params.subscription_id}`);
          to = to || sub.to;
          cursor = cursor || sub.cursor;
        }
        return pollLocal({ cursor, to, limit: params.limit });
      }
      case "io.modelcontextprotocol/events/subscribe": {
        const id = `sub-${crypto.randomUUID()}`;
        const sub = { subscription_id: id, to: params.to || "", cursor: params.cursor || "", created_at: Date.now() };
        subscriptions.set(id, sub);
        return { ok: true, ...sub };
      }
      case "io.modelcontextprotocol/events/unsubscribe": {
        const removed = subscriptions.delete(params.subscription_id);
        return { ok: true, subscription_id: params.subscription_id, removed };
      }
      default:
        throw new RpcError(-32601, `method not found: ${method}`);
    }
  }

  function streamEvents(req, res, params) {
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
        const page = pollLocal({ cursor, to, limit: 100 });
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
    dispatch: (method, params) => dispatchRpc(method, params),
    onStream: async (params) => ({ stream: true, params }),
  });

  const server = http.createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url || "/", "http://localhost");
    } catch {
      sendJson(res, 400, { ok: false, error: "invalid request URL" });
      return;
    }
    if (req.method === "GET" && url.pathname === "/health") {
      sendJson(res, 200, { ok: true, service: "hail-cli2mcp", protocol: CLI2MCP_PROTOCOL_VERSION, home: store.homeDir });
      return;
    }
    if (req.method === "POST" && (url.pathname === "/mcp" || url.pathname === "/")) {
      readJsonBody(req)
        .then(async (body) => {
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
        })
        .catch((error) => {
          if (!res.headersSent) {
            sendJson(res, error.statusCode || 400, {
              jsonrpc: "2.0",
              id: null,
              error: { code: -32700, message: error?.message || "parse error" },
            });
          }
        });
      return;
    }
    sendJson(res, 404, { ok: false, error: "not found" });
  });

  async function listen(listenPort = port, listenHost = host) {
    await new Promise((resolve, reject) => {
      const onError = (err) => reject(err);
      server.once("error", onError);
      server.listen(listenPort, listenHost, () => {
        server.removeListener("error", onError);
        resolve();
      });
    });
    const addr = server.address();
    const actualPort = addr && typeof addr === "object" ? addr.port : listenPort;
    const displayHost = listenHost === "0.0.0.0" || listenHost === "::" ? "127.0.0.1" : listenHost;
    bound = { host: listenHost, port: actualPort, url: `http://${displayHost}:${actualPort}` };
    return bound;
  }

  async function close() {
    await new Promise((resolve) => {
      try {
        server.close(() => resolve());
      } catch {
        resolve();
      }
      try {
        server.closeAllConnections?.();
      } catch {
        // ignore
      }
    });
    try {
      store.close();
    } catch {
      // ignore
    }
  }

  return {
    server,
    store,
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

export async function startCli2McpServer({ host = "127.0.0.1", port = 8788, ...options } = {}) {
  const server = createCli2McpServer(options);
  await server.listen(port, host);
  return server;
}
