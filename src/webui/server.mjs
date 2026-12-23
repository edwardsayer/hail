// Hail 唯讀 WebUI HTTP server（Node 24 node:http；不開庫、不執行寫入路徑）。
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HailError, isSqliteBusyError } from "../errors.mjs";
import { createHarnessRegistry } from "../adapters/harness/registry.mjs";
import { createWorkspaceRegistry } from "../adapters/workspace/registry.mjs";
import {
  DEFAULT_INTERVAL_MS,
  MAX_INTERVAL_MS,
  MAX_STREAMS,
  API_VERSION,
  WebUiError,
  apiEnvelope,
  createWebUiTelemetry,
} from "./telemetry.mjs";

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "public");
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

function importMapHash() {
  const html = fs.readFileSync(path.join(PUBLIC_DIR, "index.html"), "utf8");
  const match = html.match(/<script type="importmap">([\s\S]*?)<\/script>/i);
  if (!match) throw new Error("WebUI index.html is missing its import map");
  // HTML 解析器會先把 CRLF 與 CR 正規化為 LF，再驗證 CSP。
  const source = match[1].replace(/\r\n?/g, "\n");
  JSON.parse(source);
  return `sha256-${crypto.createHash("sha256").update(source, "utf8").digest("base64")}`;
}

const CSP = [
  "default-src 'self'",
  `script-src 'self' '${importMapHash()}'`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

function securityHeaders({ cache = "no-store" } = {}) {
  return {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": CSP,
    "Cross-Origin-Resource-Policy": "same-origin",
    "Cache-Control": cache,
  };
}

function normalizeHostHeader(value) {
  return String(value || "").trim().toLowerCase();
}

function loopbackHost(hostHeader, expectedPort = null) {
  const host = normalizeHostHeader(hostHeader);
  const match = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?$/.exec(host);
  if (!match) return false;
  if (match[1] !== undefined) {
    const port = Number(match[1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
    if (expectedPort && port !== expectedPort) return false;
  }
  return true;
}

function originAllowed(origin, hostHeader) {
  if (!origin) return true;
  try {
    const url = new URL(origin);
    return url.protocol === "http:" && normalizeHostHeader(url.host) === normalizeHostHeader(hostHeader);
  } catch {
    return false;
  }
}

function sendJson(req, res, status, body, headers = {}) {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    ...securityHeaders(),
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(json),
    ...headers,
  });
  res.end(req.method === "HEAD" ? undefined : json);
}

function errorResponse(error) {
  if (error instanceof WebUiError || error instanceof HailError) {
    const code = error.code === "message_not_found" ? "not_found" : error.code;
    const status = code === "invalid_args" ? 400
      : code === "not_found" ? 404
        : code === "ambiguous_id" ? 409
          : code === "forbidden_origin" ? 403
            : code === "misdirected_request" ? 421
              : code === "sqlite_busy" ? 503
                : code === "stream_limit_reached" ? 503
                  : 500;
    const payload = {
      ok: false,
      api_version: API_VERSION,
      read_only: true,
      generated_at: Date.now(),
      code,
      message: error.message,
      retryable: Boolean(error.retryable),
    };
    if (error.details !== undefined) payload.details = error.details;
    return { status, payload };
  }
  if (isSqliteBusyError(error)) {
    return {
      status: 503,
      payload: {
        ok: false,
        api_version: API_VERSION,
        read_only: true,
        generated_at: Date.now(),
        code: "sqlite_busy",
        message: "SQLite is busy; retry shortly.",
        retryable: true,
      },
    };
  }
  return {
    status: 500,
    payload: {
      ok: false,
      api_version: API_VERSION,
      read_only: true,
      generated_at: Date.now(),
      code: "internal_error",
      message: "The read-only dashboard could not complete this request.",
      retryable: false,
    },
  };
}

function sendError(req, res, error) {
  const result = errorResponse(error);
  sendJson(req, res, result.status, result.payload);
}

function sendPlain(req, res, status, text, extra = {}) {
  res.writeHead(status, {
    ...securityHeaders(),
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    ...extra,
  });
  res.end(req.method === "HEAD" ? undefined : text);
}

function semanticPayload(payload) {
  const copy = { ...payload };
  delete copy.generated_at;
  // 時變衍生欄位（age_ms）不參與差異指紋：relay 狀態存在時不應每 tick 重送 topology。
  return JSON.stringify(copy, (key, value) => (key === "age_ms" ? undefined : value));
}

function streamEvent(client, eventName, payload) {
  if (client.closed || client.res.destroyed || client.res.writableEnded) return;
  client.sequence += 1;
  client.res.write(`id: ${client.sequence}\nevent: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
}

function makeSnapshot(telemetry) {
  const data = telemetry.snapshot();
  return {
    deployment: data.deployment,
    topology: data.topology,
    messages: data.messages,
    loop_guard: data.loop_guard,
  };
}

function serveStatic(req, res, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    sendPlain(req, res, 400, "Bad Request");
    return;
  }
  const relative = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  if (!relative || relative.includes("\\") || relative.includes("\0")) {
    sendPlain(req, res, 404, "Not Found");
    return;
  }
  const filePath = path.resolve(PUBLIC_DIR, relative);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
    sendPlain(req, res, 403, "Forbidden");
    return;
  }
  fsp.stat(filePath).then(async (stat) => {
    if (!stat.isFile()) {
      sendPlain(req, res, 404, "Not Found");
      return;
    }
    const body = await fsp.readFile(filePath);
    res.writeHead(200, {
      ...securityHeaders(),
      "Content-Type": MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream",
      "Content-Length": body.length,
    });
    res.end(req.method === "HEAD" ? undefined : body);
  }).catch((error) => {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") sendPlain(req, res, 404, "Not Found");
    else sendPlain(req, res, 500, "Internal Server Error");
  });
}

function pushSnapshot(client, snapshot) {
  if (client.closed) return;
  for (const eventName of ["deployment", "topology", "messages", "loop_guard"]) {
    const payload = snapshot[eventName];
    const semantic = semanticPayload(payload);
    if (!client.last.has(eventName) || client.last.get(eventName) !== semantic) {
      client.last.set(eventName, semantic);
      streamEvent(client, eventName, payload);
    }
  }
}

function startSse(req, res, telemetry, hub) {
  const { clients } = hub;
  if (clients.size >= MAX_STREAMS) {
    throw new WebUiError("Maximum number of SSE clients reached.", "stream_limit_reached", true);
  }
  const client = { res, sequence: 0, closed: false, last: new Map() };
  clients.add(client);
  const close = () => {
    if (client.closed) return;
    client.closed = true;
    clients.delete(client);
    hub.stopTimersIfIdle();
  };
  req.on("aborted", close);
  res.on("close", close);
  res.on("error", close);
  res.writeHead(200, {
    ...securityHeaders({ cache: "no-cache" }),
    "Content-Type": "text/event-stream; charset=utf-8",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders?.();
  res.write("retry: 3000\n\n");
  streamEvent(client, "hello", apiEnvelope());
  try {
    pushSnapshot(client, makeSnapshot(telemetry));
  } catch (error) {
    close();
    res.end();
    throw error;
  }
  hub.ensureTimers();
}

export function createWebUiServer({
  explicitHome,
  env = process.env,
  workspaceRegistry = createWorkspaceRegistry(),
  harnessRegistry = createHarnessRegistry(),
  host = "127.0.0.1",
  port = DEFAULT_PORT,
  intervalMs = DEFAULT_INTERVAL_MS,
  pingIntervalMs = 15000,
} = {}) {
  if (!new Set(["127.0.0.1", "localhost", "::1"]).has(host)) {
    throw new WebUiError("WebUI can only bind to loopback addresses (127.0.0.1, localhost, ::1).", "invalid_args", false);
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new WebUiError("--port must be an integer from 0 to 65535.", "invalid_args", false);
  }
  if (!Number.isInteger(intervalMs) || intervalMs < 500 || intervalMs > MAX_INTERVAL_MS) {
    throw new WebUiError(`--interval must be an integer from 500 to ${MAX_INTERVAL_MS} ms.`, "invalid_args", false);
  }

  const telemetry = createWebUiTelemetry({ explicitHome, env, workspaceRegistry, harnessRegistry });
  const clients = new Set();
  let pollTimer = null;
  let pingTimer = null;
  const hub = {
    clients,
    ensureTimers() {
      if (!pollTimer) {
        pollTimer = setInterval(() => {
          if (clients.size === 0) return;
          let snapshot;
          try {
            snapshot = makeSnapshot(telemetry);
          } catch {
            for (const client of clients) {
              streamEvent(client, "error", {
                ok: false,
                api_version: API_VERSION,
                read_only: true,
                generated_at: Date.now(),
                code: "internal_error",
                message: "Telemetry refresh failed; the stream will retry.",
                retryable: true,
              });
            }
            return;
          }
          for (const client of clients) {
            try {
              pushSnapshot(client, snapshot);
            } catch {
              client.closed = true;
            }
          }
        }, intervalMs);
        pollTimer.unref?.();
      }
      if (!pingTimer) {
        pingTimer = setInterval(() => {
          for (const client of clients) streamEvent(client, "ping", apiEnvelope());
        }, pingIntervalMs);
        pingTimer.unref?.();
      }
    },
    stopTimersIfIdle() {
      if (clients.size > 0) return;
      if (pollTimer) clearInterval(pollTimer);
      if (pingTimer) clearInterval(pingTimer);
      pollTimer = null;
      pingTimer = null;
    },
  };
  const server = http.createServer((req, res) => {
    const hostHeader = req.headers.host;
    let isApi = false;
    try {
      isApi = new URL(req.url, "http://127.0.0.1").pathname.startsWith("/api/");
    } catch {
      isApi = false;
    }
    if (!loopbackHost(hostHeader, server.address()?.port ?? null)) {
      if (isApi) {
        sendJson(req, res, 421, {
          ok: false,
          api_version: API_VERSION,
          read_only: true,
          generated_at: Date.now(),
          code: "misdirected_request",
          message: "Host must be a loopback address on this dashboard.",
          retryable: false,
        });
      } else {
        sendPlain(req, res, 421, "Misdirected Request");
      }
      return;
    }
    if (!originAllowed(req.headers.origin, hostHeader)) {
      sendJson(req, res, 403, {
        ok: false,
        api_version: API_VERSION,
        read_only: true,
        generated_at: Date.now(),
        code: "forbidden_origin",
        message: "Origin must match the local dashboard origin.",
        retryable: false,
      });
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      if (isApi) {
        sendJson(req, res, 405, {
          ok: false,
          api_version: API_VERSION,
          read_only: true,
          generated_at: Date.now(),
          code: "method_not_allowed",
          message: "Only read-only GET and HEAD requests are supported.",
          retryable: false,
        }, { Allow: "GET, HEAD" });
      } else {
        sendPlain(req, res, 405, "Method Not Allowed", { Allow: "GET, HEAD" });
      }
      return;
    }

    let url;
    try {
      url = new URL(req.url, `http://${hostHeader}`);
    } catch {
      sendPlain(req, res, 400, "Bad Request");
      return;
    }
    const { pathname, searchParams } = url;
    try {
      if (pathname === "/api/v1/stream") {
        startSse(req, res, telemetry, hub);
        return;
      }
      if (pathname === "/api/v1/health") return sendJson(req, res, 200, apiEnvelope({ ...telemetry.health(), sse_clients: clients.size }));
      if (pathname === "/api/v1/deployment") return sendJson(req, res, 200, telemetry.deployment());
      if (pathname === "/api/v1/topology") return sendJson(req, res, 200, telemetry.topology());
      if (pathname === "/api/v1/messages") return sendJson(req, res, 200, telemetry.messages({ searchParams }));
      if (pathname === "/api/v1/loop-guard") return sendJson(req, res, 200, telemetry.loopGuard());
      if (pathname === "/api/v1/schedules") return sendJson(req, res, 200, telemetry.schedules());
      if (pathname === "/api/v1/relays") return sendJson(req, res, 200, telemetry.relays());
      if (pathname.startsWith("/api/v1/messages/")) {
        const rawId = pathname.slice("/api/v1/messages/".length);
        let id;
        try { id = decodeURIComponent(rawId); } catch { throw new WebUiError("Invalid message identifier.", "invalid_args", false); }
        const includeBody = searchParams.get("include") === "body";
        if (searchParams.has("include") && !new Set(["summary", "body"]).has(searchParams.get("include"))) {
          throw new WebUiError("include must be summary or body", "invalid_args", false);
        }
        return sendJson(req, res, 200, telemetry.messageDetail(id, { includeBody }));
      }
      if (pathname.startsWith("/api/v1/")) {
        sendJson(req, res, 404, {
          ok: false,
          api_version: API_VERSION,
          read_only: true,
          generated_at: Date.now(),
          code: "not_found",
          message: "API endpoint not found.",
          retryable: false,
        });
        return;
      }
      serveStatic(req, res, pathname);
    } catch (error) {
      if (!res.headersSent) sendError(req, res, error);
      else if (!res.writableEnded) res.end();
    }
  });

  server.on("clientError", (_error, socket) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
  });

  return {
    server,
    telemetry,
    clients,
    host,
    port,
    intervalMs,
    listen() {
      return new Promise((resolve, reject) => {
        const onError = (error) => {
          server.off("listening", onListen);
          reject(error);
        };
        const onListen = () => {
          server.off("error", onError);
          const address = server.address();
          const actualHost = address.address.includes(":") ? `[${address.address}]` : address.address;
          resolve({ host: address.address, port: address.port, url: `http://${actualHost}:${address.port}/` });
        };
        server.once("error", onError);
        server.once("listening", onListen);
        server.listen(port, host);
      });
    },
    close() {
      for (const client of clients) {
        client.closed = true;
        client.res.end();
      }
      clients.clear();
      if (pollTimer) clearInterval(pollTimer);
      if (pingTimer) clearInterval(pingTimer);
      pollTimer = null;
      pingTimer = null;
      if (!server.listening) return Promise.resolve();
      return new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    },
  };
}
